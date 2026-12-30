import test, { after, before } from 'node:test';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { queryResources } from '../scripts/query.mjs';
import { build, search, verify } from '../scripts/knowledge.mjs';
import { regressed } from '../scripts/lib/knowledge/rank.mjs';
import { lookup, useLegacy } from '../scripts/lib/knowledge/read.mjs';
import { hash, inspect, location } from '../scripts/lib/knowledge/sources.mjs';
import { createCommittedCopy } from './helpers/committed-copy.mjs';

const cases = JSON.parse(readFileSync('tests/fixtures/knowledge/queries.json'));
const signature = rows => hash(JSON.stringify(rows.map(row => [row.id, row.compat])));

let shared;
before(() => {
  shared = createCommittedCopy(null, { prefix: 'baseline-' });
});
after(() => {
  shared?.cleanup();
});

test('隔离公开源逐项比较五组输入及六类通道，个人卡只在旧入口可见', t => {
  const rootDir = shared.root;
  const cache = mkdtempSync(join(shared.base, 'baseline-cache-'));
  const options = { root: rootDir, cache };
  const built = build(options);
  assert.equal(built.status, 'ok');
  const source = inspect(location(options).root);
  // 日更或规则更新后继续与同版旧入口逐行对照。方法卡修订不影响公开查询基线。
  const dataVersion = hash(JSON.stringify([source.rules, ...source.files
    .filter(f => !f.name.includes('/methods/')).map(f => [f.name, f.blob])]));
  for (const input of cases) {
    const old = queryResources(input.query, { ...input, limit: Infinity, rootDir });
    const now = lookup(input, options);
    assert.equal(now.results.length, old.total_matched);
    const indexed = lookup(input, { ...options, probeIndex: true });
    assert.equal(signature(indexed.results), signature(old.results));
    assert.equal(signature(now.results), signature(old.results));
    if (dataVersion === '06dd0b0fdb91141488374728354e81fa7f07c7b186778761cf9f0f088df45ba0') {
      assert.equal(old.total_matched, input.total);
      assert.equal(signature(old.results), input.order);
    }
  }
  const mineDir = join(rootDir, 'data/mine');
  t.after(() => rmSync(mineDir, { recursive: true, force: true }));
  mkdirSync(mineDir);
  writeFileSync(join(mineDir, 'example.jsonl'), JSON.stringify({ id: 'mine-test-only', type: 'prompt' }));
  assert.equal(queryResources('mine-test-only', { rootDir }).total_matched, 1);
  assert.equal(build(options).status, 'ok');
  for (const scan of [true, false]) {
    assert.deepEqual(lookup({ type: 'prompt', query: 'mine-test-only' }, { ...options, scan }).results, []);
  }
});

function timing(cold, warm) {
  return { coldMs: { p95: cold }, processMs: { p95: warm } };
}

test('冷启动和进程内分别应用严格双阈值，显式构建才更新同代策略', () => {
  const cache = mkdtempSync(join(shared.base, 'policy-cache-'));
  const options = { root: shared.root, cache };
  const built = build(options);
  assert.equal(built.status, 'ok');
  const { generation } = built;
  const groups = cases.slice(0, 5).map(({ type, query }) => ({
    type, query, old: timing(200, 50), brief: timing(220, 60), recall: 'legacy', regression: true,
  }));
  assert.ok(groups.every(g => !regressed(g)));
  groups[1].brief = timing(221, 60);
  groups[4].brief = timing(200, 61);
  const benchmark = { status: 'ok', generation, warmup: 3, runs: 30, groups };
  assert.equal(build({ ...options, benchmark: { ...benchmark, generation: 'other' } }).status, 'unavailable');
  const altered = structuredClone(benchmark);
  altered.groups[0].query = 'unlisted';
  assert.equal(build({ ...options, benchmark: altered }).status, 'unavailable');
  assert.deepEqual(verify(options).manifest.fallback, []);
  const applied = build({ ...options, benchmark });
  assert.equal(applied.status, 'ok');
  const { fallback } = verify(options).manifest;
  assert.deepEqual(groups.map(g => useLegacy(g, fallback)), [false, true, false, false, true]);
  for (const g of fallback) {
    const normal = lookup(g, options);
    assert.equal(signature(normal.results), signature(lookup(g, { ...options, probeIndex: true }).results));
  }
  for (const g of groups) g.brief = timing(200, 50);
  assert.deepEqual(build({ ...options, benchmark }).fallback, []);
});

test('工作区未提交新增合法卡经副本构建可检索，坏行在副本构建时仍失败', t => {
  mkdirSync('_tmp', { recursive: true });
  const base = mkdtempSync(resolve('_tmp/dirty-source-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const dirtyRoot = join(base, 'repo');
  const put = (rel, content) => {
    const file = join(dirtyRoot, rel);
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, content);
  };
  const firstCardLine = readFileSync('data/cards/shanyu-keyframe.jsonl', 'utf8').trim().split('\n')[0];
  const seedCard = JSON.parse(firstCardLine);
  put('data/cards/shanyu-keyframe.jsonl', firstCardLine + '\n');
  for (const rel of ['data/lexicon/rockbenben-lexicon-p01.jsonl', 'data/ai-prompts/x-ai-prompts.jsonl']) {
    put(rel, readFileSync(rel, 'utf8').trim().split('\n')[0] + '\n');
  }
  cpSync('data/methods/v1', join(dirtyRoot, 'data/methods/v1'), { recursive: true });
  cpSync('docs/spec/00-overview.md', join(dirtyRoot, 'docs/spec/00-overview.md'));

  const git = (...args) => execFileSync('git', args, { cwd: dirtyRoot, encoding: 'utf8' }).trim();
  git('init', '-q');
  git('config', 'core.autocrlf', 'false');
  git('add', 'data', 'docs');
  git('-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false',
    'commit', '-qm', 'old head');
  const oldHead = git('rev-parse', 'HEAD');

  const addedCard = {
    ...seedCard,
    id: 'dirty-uncommitted-card-52',
    title: '未提交同步新卡回归检验',
  };
  const validDirtyContent = firstCardLine + '\n' + JSON.stringify(addedCard) + '\n';
  put('data/cards/shanyu-keyframe.jsonl', validDirtyContent);

  // 原仓未提交时，严格公开源校验仍返回 unavailable。
  assert.equal(build({ root: dirtyRoot, cache: join(base, 'direct-cache') }).status, 'unavailable');

  // 复制当前工作区到临时已提交副本后，可构建并检索到未提交的新卡，且不改原仓 HEAD 与状态。
  const copy = createCommittedCopy(t, { sourceRoot: dirtyRoot, prefix: 'dirty-copy-' });
  const built = build({ root: copy.root, cache: copy.cache });
  assert.equal(built.status, 'ok');
  const found = search(
    { type: addedCard.type, query: '未提交同步新卡回归检验' },
    { root: copy.root, cache: copy.cache, probeIndex: true },
  );
  assert.equal(found.status, 'ok');
  assert.ok(found.items.some(item => item.ref.id === addedCard.id));
  assert.equal(git('rev-parse', 'HEAD'), oldHead);
  assert.equal(git('status', '--porcelain'), 'M data/cards/shanyu-keyframe.jsonl');

  // 工作区含 JSON 断行或缺必填字段时，经副本构建仍失败（不会退回旧 HEAD）。
  for (const broken of [
    firstCardLine + '\n{"id":"broken-json"\n',
    firstCardLine + '\n' + JSON.stringify({ id: 'missing-required-fields' }) + '\n',
  ]) {
    put('data/cards/shanyu-keyframe.jsonl', broken);
    const badCopy = createCommittedCopy(t, { sourceRoot: dirtyRoot, prefix: 'dirty-bad-' });
    assert.equal(build({ root: badCopy.root, cache: badCopy.cache }).status, 'unavailable');
  }
});
