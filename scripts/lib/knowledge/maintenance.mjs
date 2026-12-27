import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { verify } from './build.mjs';

const steps = {
  writer_ready: '保全差异，核对写入副本和分支',
  official_docs: '按原周期核对官方快照，差异交审核',
  confirmed_inbox: '保留原件，核对摘要与收件回执，评价和公开另审',
  upstream_batch: '保留旧代，等下个维护周期整批核对',
  gallery: '核对画廊队列和文件摘要',
  push_readback: '核对默认分支实际提交，不强推',
  public_index: '保留上次完整索引，核实来源后单独构建并验证',
  private_health: '由获准项目独立核对积压和失败数',
};
const success = status => status === 'ok' || status === 'unchanged';
const sha = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);

// 只接收维护入口给出的计数，不转发异常、文件名或作品字段。
function privateStatus(counts) {
  if (counts == null) return 'unavailable';
  if (Object.keys(counts).length !== 2 ||
      ![counts.pending, counts.failed].every(n => Number.isSafeInteger(n) && n >= 0)) return 'failed';
  return counts.failed ? 'failed' : counts.pending ? 'pending' : 'ok';
}

export function summarize({ observations = {}, privateCounts, previous = {}, now = new Date().toISOString() }) {
  const items = {};
  for (const [key, next] of Object.entries(steps)) {
    let status = key === 'private_health' ? privateStatus(privateCounts) : observations?.[key];
    if (!['ok', 'unchanged', 'pending', 'failed', 'unavailable'].includes(status)) status = 'unavailable';
    const prior = previous?.[key]?.last_success_at;
    const last = typeof prior === 'string' && Number.isFinite(Date.parse(prior))
      ? new Date(prior).toISOString() : null;
    items[key] = {
      status, last_success_at: success(status) ? now : last,
      reason: { ok: '核验一致', unchanged: '核验无变化', pending: '有待处理事项',
        failed: '核验失败', unavailable: '缺少可核实的结果' }[status],
      next: success(status) ? '按原周期检查' : next,
    };
  }
  return { items, failed: Object.values(items).some(x => x.status === 'failed'),
    pending: Object.values(items).some(x => x.status === 'pending') };
}

function git(cwd, ...args) {
  const result = spawnSync('git', ['--no-optional-locks', ...args], { cwd, encoding: 'utf8', timeout: 15000 });
  if (result.status !== 0) throw new Error('副本不可核实');
  return result.stdout.trim();
}

// 每棵树只读本地 Git 元数据。远端提交来自原周期回读，离线时不能用跟踪分支冒充。
export function inspectCopy(root, remote) {
  try {
    if (realpathSync(git(root, 'rev-parse', '--show-toplevel')) !== realpathSync(root)) return { status: 'failed' };
    const branch = git(root, 'rev-parse', '--abbrev-ref', 'HEAD');
    const head = git(root, 'rev-parse', 'HEAD');
    const dirty = !!git(root, 'status', '--porcelain', '--untracked-files=normal');
    const info = { head, dirty, main: branch === 'main' };
    if (dirty || !info.main) return { ...info, status: 'pending' };
    if (!sha(remote)) return { ...info, status: 'unavailable' };
    let base;
    try {
      base = git(root, 'merge-base', head, remote);
    } catch {
      // 独立副本可能尚未拉取远端提交，仍保留已核实的本地状态。
      return { ...info, status: 'unavailable' };
    }
    const relation = head === remote ? 'equal' : base === head ? 'behind' : base === remote ? 'ahead' : 'diverged';
    return { ...info, relation, status: relation === 'equal' ? 'ok' : 'pending' };
  } catch {
    return { status: 'unavailable' };
  }
}

// knowledge maintenance --stdin --json：copies 为角色到本地根目录的映射。
// cycle 只消费预检的脱敏观测，不以调度退出码或推送命令成功代替回读。
export function maintenance(input) {
  const { copies, privateCounts, previous, cache } = input ?? {};
  const cycle = input?.cycle ?? {};
  const roles = ['writer', 'query', 'review'];
  const checked = {};
  const roots = new Set();
  for (const role of roles) {
    try {
      const root = realpathSync(copies?.[role]);
      checked[role] = inspectCopy(root, cycle.remote);
      // 只有通过 Git 顶层校验的副本才会返回提交号，子目录不能充当独立副本。
      if (checked[role].head && checked[role].status !== 'failed') roots.add(root);
    } catch {
      checked[role] = { status: 'unavailable' };
    }
  }
  const writer = checked.writer;
  const bound = sha(cycle.commit) && cycle.commit === writer.head;
  const observations = { ...cycle.observations };
  if (!bound) {
    observations.upstream_batch = 'unavailable';
    observations.gallery = 'unavailable';
  }
  observations.writer_ready = roots.size === roles.length ? writer.status : 'failed';
  if (!bound || !sha(cycle.remote)) {
    if (observations.push_readback !== 'failed') observations.push_readback = 'unavailable';
  }
  else if (cycle.remote !== cycle.commit) observations.push_readback = 'failed';
  const complete = ['writer_ready', 'upstream_batch', 'gallery', 'push_readback']
    .every(key => success(observations[key]));
  let generation = null;
  observations.public_index = 'pending';
  if (complete && checked.query.status === 'ok') {
    const index = verify({ root: copies.query, cache });
    observations.public_index = index.status;
    if (index.status === 'ok') {
      const current = inspectCopy(copies.query, cycle.remote);
      if (current.status === 'ok' && current.head === checked.query.head) generation = index.generation;
      else observations.public_index = 'failed';
    }
  }
  return { ...summarize({ observations, privateCounts, previous }), copies: checked, generation,
    retain_previous: !generation };
}
