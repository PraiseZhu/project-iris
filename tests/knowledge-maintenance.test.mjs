import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { build, verify } from '../scripts/knowledge.mjs';
import { maintenance, summarize } from '../scripts/lib/knowledge/maintenance.mjs';
import { location } from '../scripts/lib/knowledge/sources.mjs';
import { runPrecheck, collectInboxes } from '../scripts/precheck.mjs';
import { buildGallery } from '../scripts/build-gallery.mjs';

const counts = { pending: 0, failed: 0 };
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const put = (root, name, value) => {
  const file = join(root, name);
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
};
function temp(t) {
  mkdirSync('_tmp', { recursive: true });
  const dir = mkdtempSync(resolve('_tmp/daily-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function fixture(t) {
  const dir = temp(t);
  const writer = join(dir, 'writer');
  const copies = { writer, query: join(dir, 'query'), review: join(dir, 'review') };
  git(dir, 'init', '-q', '-b', 'main', writer);
  for (const path of ['cards/shanyu-keyframe', 'lexicon/rockbenben-lexicon-p01', 'ai-prompts/x-ai-prompts']) {
    const file = 'data/' + path + '.jsonl';
    put(writer, file, readFileSync(file, 'utf8').split('\n')[0] + '\n');
  }
  for (const file of ['docs/spec/00-overview.md', 'data/methods/v1/visual.jsonl']) cpSync(file, join(writer, file));
  const sources = JSON.parse(readFileSync('upstream/manifest.json')).sources.filter(s => s.sync === 'daily').slice(0, 2);
  const sha = 'a'.repeat(40);
  put(writer, '.gitignore', '_tmp/\ninbox/\n');
  put(writer, 'upstream/manifest.json', { sources });
  put(writer, 'upstream/state.json', { sources: Object.fromEntries(sources.map(s => [s.id, { sha }])) });
  put(writer, 'docs/official/snapshot.json', { fetched_at: new Date().toISOString(), articles: [] });
  await buildGallery({ rootDir: writer });
  git(writer, 'add', '.');
  git(writer, '-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'seed');
  const head = git(writer, 'rev-parse', 'HEAD');
  git(dir, 'clone', '-q', '--bare', writer, 'origin.git');
  git(writer, 'remote', 'add', 'origin', join(dir, 'origin.git'));
  git(writer, 'fetch', '-q', 'origin');
  for (const role of ['query', 'review']) git(dir, 'clone', '-q', join(dir, 'origin.git'), copies[role]);
  const run = (extra = {}) => runPrecheck({ rootDir: writer, skipRemoteInbox: true, localInboxDir: null,
    tokenProvider: () => 'fixture', apiFetcher: () => ({ object: { sha } }), privateCounts: counts,
    docsFetcher: () => '{"articles":[]}', testRunner: () => ({ status: 0 }), ...extra });
  return { dir, copies, head, run, cache: join(dir, 'cache'), sources };
}

test('八项状态不泄漏私有内容，区分积压、失败、恢复和未知时间', () => {
  const first = summarize({ privateCounts: counts });
  assert.deepEqual(Object.keys(first.items), ['writer_ready', 'official_docs', 'confirmed_inbox', 'upstream_batch',
    'gallery', 'push_readback', 'public_index', 'private_health']);
  assert.equal(first.items.upstream_batch.last_success_at, null);
  const pending = summarize({ privateCounts: { pending: 2, failed: 0 }, previous: first.items });
  assert.equal(pending.items.private_health.last_success_at, first.items.private_health.last_success_at);
  assert.equal(pending.failed, false);
  assert.equal(pending.pending, true);
  for (const input of [{ pending: 1, failed: 1 }, { ...counts, text: 'private-data' }, { ...counts, failed: -1 }]) {
    const result = summarize({ privateCounts: input });
    assert.equal(result.failed, true);
    assert.ok(!JSON.stringify(result).includes('private-data'));
  }
});

test('503 与另一源变更同轮：不启动半批，收件独立，恢复后只读核验旧指针与三副本', async t => {
  const { copies, cache, run, head } = await fixture(t);
  const options = { root: copies.query, cache };
  const first = build(options);
  assert.equal(first.status, 'ok');
  const pointer = join(location(options).cache, 'current.json');
  const before = readFileSync(pointer);
  let requests = 0, syncs = 0;
  const local = join(copies.writer, '_tmp/local');
  put(local, 'one/entry.json', { schema_version: 1, raw_prompt: 'fixture' });
  const failed = await run({ localInboxDir: local, apiFetcher() {
    if (++requests === 1) throw new Error('503');
    return { object: { sha: 'b'.repeat(40) } };
  }, syncBatch() { syncs++; } });
  assert.equal(syncs, 0);
  assert.equal(requests, 3);
  assert.equal(failed.report.maintenance.items.upstream_batch.status, 'failed');
  assert.equal(failed.report.maintenance.items.confirmed_inbox.status, 'pending');
  assert.equal(failed.report.inbox_collected.length, 1);
  assert.equal(failed.report.push.pushed, false);
  assert.equal(maintenance({ copies, cache, cycle: failed.report.cycle }).retain_previous, true);
  assert.deepEqual(readFileSync(pointer), before);
  const replay = await run({ localInboxDir: local });
  assert.equal(replay.report.inbox_collected.length, 0);
  assert.equal(replay.report.inbox_pending.length, 1);
  assert.equal(replay.report.maintenance.items.upstream_batch.status, 'unchanged');
  assert.equal(git(copies.writer, 'rev-parse', 'HEAD'), head);
  // 模拟已获准的独立整理结束，移走测试件，不触碰真实收件。
  rmSync(join(copies.writer, 'inbox/one'), { recursive: true });
  const restored = await run();
  const health = maintenance({ copies, cache, cycle: restored.report.cycle });
  for (const role of ['writer', 'query', 'review']) assert.equal(health.copies[role].relation, 'equal');
  assert.equal(health.generation, first.generation);
  assert.deepEqual(readFileSync(pointer), before);
});

test('实际预检到 CLI 回读，远端缺失、拒推、画廊失败和索引中断均不晋级', async t => {
  const { copies, cache, run, head } = await fixture(t);
  const options = { root: copies.query, cache };
  const first = build(options);
  const { report, exitCode } = await run();
  assert.equal(exitCode, 2, report.wake_reasons.join(','));
  const { cycle } = report;
  assert.equal(cycle.remote, head);
  const input = { copies, cache, cycle, privateCounts: counts };
  const check = () => JSON.parse(execFileSync(process.execPath, ['scripts/knowledge.mjs', 'maintenance', '--stdin', '--json'],
    { input: JSON.stringify(input), encoding: 'utf8' }));
  assert.equal(check().generation, first.generation);
  assert.equal(check().retain_previous, false);
  for (const key of ['upstream_batch', 'gallery', 'push_readback']) {
    const broken = { ...cycle, observations: { ...cycle.observations, [key]: 'failed' } };
    assert.equal(maintenance({ ...input, cycle: broken }).retain_previous, true);
  }
  const lost = await run({ readRemote: () => null });
  assert.equal(lost.report.maintenance.items.push_readback.status, 'unavailable');
  assert.equal(lost.exitCode, 0);
  assert.equal((await run({ readRemote: () => 'b'.repeat(40) })).report.maintenance.items.push_readback.status, 'failed');
  assert.equal(build({ ...options, beforeSwitch() { throw new Error('interrupted'); } }).status, 'unavailable');
  assert.equal(verify(options).generation, first.generation);
  const privateOnly = await run({ privateCounts: { pending: 1, failed: 0 } });
  assert.equal(privateOnly.exitCode, 0);
  assert.equal(privateOnly.report.maintenance.failed, false);
  assert.equal((await run()).exitCode, 2);
  assert.equal(maintenance({ ...input, copies: { ...copies, writer: copies.review } }).retain_previous, true);
  put(copies.writer, 'untracked', 'preserve');
  assert.equal(check().copies.writer.dirty, true);
  assert.equal((await run()).report.maintenance.items.writer_ready.status, 'pending');
  assert.equal(readFileSync(join(copies.writer, 'untracked'), 'utf8'), 'preserve');
});

test('收件缺文件或同名回执错配时保全两端，完全一致只保留一份待核件', t => {
  const rootDir = temp(t);
  const localInboxDir = join(rootDir, 'local');
  const collect = () => collectInboxes({ rootDir, localInboxDir, skipRemote: true });
  const entry = { schema_version: 1, raw_prompt: 'fixture' };
  put(localInboxDir, 'one/entry.json', { ...entry, image: 'missing.png' });
  assert.equal(collect().warnings.length, 1);
  put(localInboxDir, 'one/entry.json', entry);
  put(rootDir, 'inbox/one/entry.json', { ...entry, rating: 3 });
  assert.equal(collect().warnings.length, 1);
  assert.equal(JSON.parse(readFileSync(join(rootDir, 'inbox/one/entry.json'))).rating, 3);
  assert.deepEqual(JSON.parse(readFileSync(join(localInboxDir, 'one/entry.json'))), entry);
  put(rootDir, 'inbox/one/entry.json', entry);
  assert.deepEqual(collect().pending, ['one']);
  assert.equal(collect().collected.length, 0);
});

test('官方差异只唤醒，审核端拒绝执行，副本超前和分支不符均待核', async t => {
  const { copies, run, head } = await fixture(t);
  put(copies.writer, 'docs/official/snapshot.json', { fetched_at: '2020-01-01', articles: [] });
  let fetches = 0;
  const docsFetcher = () => {
    fetches++;
    return JSON.stringify({ articles: [{ id: 1, title: 'fixture', body: 'changed' }] });
  };
  const blocked = await run({ writerRole: 'review', docsFetcher });
  assert.equal(blocked.report.maintenance.items.writer_ready.status, 'pending');
  assert.equal(fetches, 0);
  const result = await run({ skipPull: true, docsFetcher });
  assert.equal(result.report.maintenance.items.official_docs.status, 'pending');
  assert.equal(result.report.maintenance.failed, false);
  assert.equal(result.exitCode, 0);
  assert.equal(fetches, 1);
  git(copies.query, '-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid',
    '-c', 'commit.gpgsign=false', 'commit', '-qm', 'ahead', '--allow-empty');
  git(copies.review, 'branch', '-m', 'review');
  const health = maintenance({ copies, cycle: { remote: head } });
  assert.equal(health.copies.query.relation, 'ahead');
  assert.equal(health.copies.review.main, false);
  assert.equal(health.copies.writer.dirty, true);
});

test('本地裸仓拒推后保留提交，恢复只推进一次，重复运行无新增提交', async t => {
  const { dir, copies, head, run } = await fixture(t);
  const bare = join(dir, 'origin.git');
  git(bare, 'config', 'receive.denyCurrentBranch', 'refuse');
  git(bare, 'config', 'core.bare', 'false');
  put(copies.writer, 'upstream/state.json', readFileSync(join(copies.writer, 'upstream/state.json'), 'utf8') + '\n');
  const rejected = await run({ skipPull: true });
  assert.equal(rejected.report.maintenance.items.push_readback.status, 'failed', rejected.report.wake_reasons.join(','));
  const kept = git(copies.writer, 'rev-parse', 'HEAD');
  assert.notEqual(kept, head);
  assert.equal(git(bare, 'rev-parse', 'HEAD'), head);
  git(bare, 'config', 'core.bare', 'true');
  const recovered = await run();
  assert.equal(recovered.report.cycle.remote, kept, recovered.report.wake_reasons.join(','));
  assert.equal(recovered.report.push.pushed, true);
  const replay = await run();
  assert.equal(replay.report.push.pushed, false);
  assert.equal(replay.report.cycle.remote, kept);
});

test('缺摘要的同步结果不能推进，整批恢复必须匹配探测版本并通过画廊和回读', async t => {
  const { run, copies, sources } = await fixture(t);
  const sha = 'c'.repeat(40);
  const apiFetcher = () => ({ object: { sha } });
  const partial = await run({ apiFetcher, syncBatch: async () => ({ summary: [], errors: [] }) });
  assert.equal(partial.report.maintenance.items.upstream_batch.status, 'failed');
  assert.equal(partial.report.push.pushed, false);
  // 同步包与本地落盘彼此相符，但仍是探测前的旧版。
  const stale = await run({ apiFetcher, syncBatch: async () => ({
    summary: sources.map(({ id }) => ({ id, sha: 'a'.repeat(40), status: 'unchanged' })), errors: [],
  }) });
  assert.equal(stale.report.maintenance.items.upstream_batch.status, 'failed');
  assert.equal(stale.report.push.pushed, false);
  const recovered = await run({ apiFetcher, syncBatch: async () => {
    put(copies.writer, 'upstream/state.json', { sources: Object.fromEntries(sources.map(s => [s.id, { sha }])) });
    return { summary: sources.map(({ id }) => ({ id, sha, status: 'updated' })), errors: [] };
  } });
  assert.equal(recovered.exitCode, 2, recovered.report.wake_reasons.join(','));
  for (const key of ['upstream_batch', 'gallery', 'push_readback']) {
    assert.equal(recovered.report.maintenance.items[key].status, 'ok');
  }
  const replay = await run({ apiFetcher });
  assert.equal(replay.report.maintenance.items.upstream_batch.status, 'unchanged');
  assert.equal(replay.report.cycle.remote, recovered.report.cycle.remote);
});

test('机械文件恢复成功后按最终写端状态回报', async t => {
  const { copies, run } = await fixture(t);
  const path = 'upstream/state.json';
  put(copies.writer, path, readFileSync(join(copies.writer, path), 'utf8') + '\n');
  const { report, exitCode } = await run({ skipPull: true });
  assert.equal(exitCode, 2);
  assert.equal(report.push.pushed, true);
  assert.equal(report.cycle.remote, git(copies.writer, 'rev-parse', 'HEAD'));
  assert.equal(git(copies.writer, 'status', '--porcelain'), '');
  assert.equal(report.maintenance.items.writer_ready.status, 'ok');
});

test('非写端及脏树提前退出仍写指定回执，不领取授权', async t => {
  const { dir, run, copies } = await fixture(t);
  const reportPath = join(dir, 'reports/precheck.json');
  const args = ['scripts/precheck.mjs', '--role=review', '--skip-pull', '--skip-push', '--report', reportPath];
  execFileSync(process.execPath, args);
  const read = () => JSON.parse(readFileSync(reportPath));
  assert.equal(read().maintenance.items.writer_ready.status, 'pending');
  put(copies.writer, 'local', 'preserve');
  let calls = 0;
  const { report } = await run({ reportPath, tokenProvider() { calls++; } });
  assert.equal(calls, 0);
  assert.deepEqual(read(), report);
  assert.equal(readFileSync(join(copies.writer, 'local'), 'utf8'), 'preserve');
});

test('干净写端授权失败时不访问来源，回读期间新增本地差异不能报就绪', async t => {
  const { run, copies, head } = await fixture(t);
  let calls = 0;
  const blocked = await run({
    tokenProvider() { calls++; throw new Error('denied'); },
    apiFetcher() { calls++; },
  });
  assert.equal(calls, 1);
  assert.equal(blocked.report.maintenance.items.writer_ready.status, 'failed');
  const changed = await run({ readRemote() {
    put(copies.writer, 'local', 'preserve');
    return head;
  } });
  assert.equal(changed.exitCode, 0);
  assert.equal(changed.report.maintenance.items.writer_ready.status, 'pending');
  assert.equal(readFileSync(join(copies.writer, 'local'), 'utf8'), 'preserve');
});

test('干净 main 上空格、缺值和重复角色参数不能回退到写端', async t => {
  const { dir, copies: { writer } } = await fixture(t);
  cpSync('scripts', join(writer, 'scripts'), { recursive: true });
  put(writer, 'upstream/manifest.json', { sources: [] });
  git(writer, 'add', 'scripts', 'upstream/manifest.json');
  git(writer, '-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid',
    '-c', 'commit.gpgsign=false', 'commit', '-qm', 'isolated cli');
  const reportPath = join(dir, 'report.json');
  for (const role of [['--role', 'review'], ['--role'], ['--role=writer', '--role=query'], ['--role=other']]) {
    put(dir, 'report.json', { status: 'SILENT_OK' });
    execFileSync(process.execPath, ['scripts/precheck.mjs', '--skip-pull', '--skip-push',
      '--skip-remote-inbox', '--report', reportPath, ...role], { cwd: writer, env: { ...process.env, HOME: dir } });
    const report = JSON.parse(readFileSync(reportPath));
    assert.equal(report.status, 'WAKE');
    assert.equal(report.maintenance.items.writer_ready.status, 'pending');
    assert.equal(report.maintenance.items.official_docs.status, 'unavailable');
  }
});

test('首次自检允许空历史和空周期，保留八项及未知时间', () => {
  for (const input of [{ previous: null }, { cycle: null, copies: null }, null]) {
    const report = JSON.parse(execFileSync(process.execPath, ['scripts/knowledge.mjs', 'maintenance', '--stdin', '--json'],
      { input: JSON.stringify(input), encoding: 'utf8' }));
    assert.equal(Object.keys(report.items).length, 8);
    assert.equal(report.items.upstream_batch.last_success_at, null);
    assert.equal(report.retain_previous, true);
  }
});

test('默认日更在画廊失败后续跑机械改动，混入非机械差异则保全', async t => {
  const { run, copies: { writer }, sources, head } = await fixture(t);
  const sha = 'd'.repeat(40);
  const state = 'upstream/state.json';
  const options = {
    apiFetcher: () => ({ object: { sha } }),
    syncBatch: async () => {
      put(writer, state, { sources: Object.fromEntries(sources.map(s => [s.id, { sha }])) });
      return { summary: sources.map(({ id }) => ({ id, sha, status: 'updated' })), errors: [] };
    },
  };
  const first = await run({ ...options, galleryBuilder: async () => ({
    failed: 1, failures: ['fixture'], failedBySource: { [sources[0].id]: 1 },
    downloaded: 0, totalMediaCount: 0, totalMediaMB: 0,
  }) });
  assert.equal(first.report.maintenance.items.gallery.status, 'failed');
  assert.equal(first.report.push.pushed, false);
  const retained = readFileSync(join(writer, state));
  assert.equal(JSON.parse(retained).sources[sources[0].id].pending_media_failures, 1);
  assert.equal(git(writer, 'status', '--porcelain'), 'M upstream/state.json');
  put(writer, 'local-note', 'preserve');
  assert.equal((await run(options)).report.maintenance.items.writer_ready.status, 'pending');
  assert.deepEqual(readFileSync(join(writer, state)), retained);
  assert.equal(readFileSync(join(writer, 'local-note'), 'utf8'), 'preserve');
  rmSync(join(writer, 'local-note'));
  let calls = 0;
  const second = await run({ ...options, galleryBuilder: opts => {
    calls++;
    return buildGallery(opts);
  } });
  assert.equal(calls, 1);
  assert.equal(second.exitCode, 2, second.report.wake_reasons.join(','));
  assert.ok(second.report.actions.includes('ff-only pull 正常'));
  assert.equal(second.report.push.pushed, true);
  assert.notEqual(second.report.cycle.remote, head);
  assert.equal(second.report.cycle.remote, git(writer, 'rev-parse', 'HEAD'));
  assert.equal(git(writer, 'status', '--porcelain'), '');
});

test('审核副本必须是独立的 Git 顶层目录，子目录和非仓库不能放行新代', async t => {
  const { copies, cache, run, dir } = await fixture(t);
  const { report: { cycle } } = await run();
  const index = build({ root: copies.query, cache });
  assert.equal(index.status, 'ok');
  assert.equal(maintenance({ copies, cache, cycle }).generation, index.generation);
  const plain = join(dir, 'plain');
  mkdirSync(plain);
  for (const review of [join(copies.writer, 'data'), plain]) {
    const result = maintenance({ copies: { ...copies, review }, cache, cycle });
    assert.equal(result.items.writer_ready.status, 'failed');
    assert.notEqual(result.items.public_index.status, 'ok');
    assert.equal(result.generation, null);
    assert.equal(result.retain_previous, true);
  }
});

test('审核副本未拉取新提交不阻塞新代，查询副本未拉齐时仍保留旧代', async t => {
  const { copies, cache, run, head } = await fixture(t);
  const options = { root: copies.query, cache };
  const previous = build(options);
  assert.equal(previous.status, 'ok');
  const path = 'data/lexicon/rockbenben-lexicon-p01.jsonl';
  const row = JSON.parse(readFileSync(join(copies.writer, path), 'utf8'));
  put(copies.writer, path, JSON.stringify({ ...row, id: 'updated-entry' }) + '\n');
  const { report } = await run();
  assert.equal(report.push.pushed, true, report.wake_reasons.join(','));
  const { cycle } = report;
  assert.notEqual(cycle.remote, head);
  const stale = maintenance({ copies, cache, cycle });
  assert.equal(stale.copies.query.status, 'unavailable');
  assert.equal(stale.generation, null);
  assert.equal(stale.retain_previous, true);

  git(copies.query, 'pull', '-q', '--ff-only', 'origin', 'main');
  const current = build(options);
  assert.equal(current.status, 'ok');
  assert.notEqual(current.generation, previous.generation);
  assert.equal(git(copies.review, 'rev-parse', 'HEAD'), head);
  assert.throws(() => git(copies.review, 'cat-file', '-e', cycle.remote));
  const result = maintenance({ copies, cache, cycle });
  assert.equal(result.items.writer_ready.status, 'ok');
  assert.deepEqual(result.copies.review, { head, dirty: false, main: true, status: 'unavailable' });
  assert.equal(result.items.public_index.status, 'ok');
  assert.equal(result.generation, current.generation);
  assert.equal(result.retain_previous, false);
});
