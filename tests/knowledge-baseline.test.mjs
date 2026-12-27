import test from 'node:test';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { queryResources } from '../scripts/query.mjs';
import { build, verify } from '../scripts/knowledge.mjs';
import { regressed } from '../scripts/lib/knowledge/rank.mjs';
import { lookup, useLegacy } from '../scripts/lib/knowledge/read.mjs';
import { hash, inspect, location } from '../scripts/lib/knowledge/sources.mjs';

const cases = JSON.parse(readFileSync('tests/fixtures/knowledge/queries.json'));
const signature = rows => hash(JSON.stringify(rows.map(row => [row.id, row.compat])));

test('隔离公开源逐项比较五组输入及六类通道，个人卡只在旧入口可见', t => {
  mkdirSync('_tmp', { recursive: true });
  const rootDir = mkdtempSync(resolve('_tmp/baseline-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  for (const dir of ['cards', 'lexicon', 'ai-prompts']) cpSync('data/' + dir, join(rootDir, 'data', dir), { recursive: true });
  cpSync('data/methods/v1', join(rootDir, 'data/methods/v1'), { recursive: true });
  cpSync('docs/spec/00-overview.md', join(rootDir, 'docs/spec/00-overview.md'));
  const git = (...args) => execFileSync('git', args, { cwd: rootDir });
  git('init', '-q');
  git('add', 'data', 'docs');
  git('-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false',
    'commit', '-qm', 'public baseline');
  const options = { root: rootDir, cache: join(rootDir, 'cache') };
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
  mkdirSync(join(rootDir, 'data/mine'));
  writeFileSync(join(rootDir, 'data/mine/example.jsonl'), JSON.stringify({ id: 'mine-test-only', type: 'prompt' }));
  assert.equal(queryResources('mine-test-only', { rootDir }).total_matched, 1);
  assert.equal(build(options).status, 'ok');
  for (const scan of [true, false]) {
    assert.deepEqual(lookup({ type: 'prompt', query: 'mine-test-only' }, { ...options, scan }).results, []);
  }
});

function timing(cold, warm) {
  return { coldMs: { p95: cold }, processMs: { p95: warm } };
}

test('冷启动和进程内分别应用严格双阈值，显式构建才更新同代策略', t => {
  mkdirSync('_tmp', { recursive: true });
  const cache = mkdtempSync(resolve('_tmp/policy-'));
  t.after(() => rmSync(cache, { recursive: true, force: true }));
  const { generation } = build({ cache });
  const groups = cases.slice(0, 5).map(({ type, query }) => ({
    type, query, old: timing(200, 50), brief: timing(220, 60), recall: 'legacy', regression: true,
  }));
  assert.ok(groups.every(g => !regressed(g)));
  groups[1].brief = timing(221, 60);
  groups[4].brief = timing(200, 61);
  const benchmark = { status: 'ok', generation, warmup: 3, runs: 30, groups };
  assert.equal(build({ cache, benchmark: { ...benchmark, generation: 'other' } }).status, 'unavailable');
  const altered = structuredClone(benchmark);
  altered.groups[0].query = 'unlisted';
  assert.equal(build({ cache, benchmark: altered }).status, 'unavailable');
  assert.deepEqual(verify({ cache }).manifest.fallback, []);
  const applied = build({ cache, benchmark });
  assert.equal(applied.status, 'ok');
  const { fallback } = verify({ cache }).manifest;
  assert.deepEqual(groups.map(g => useLegacy(g, fallback)), [false, true, false, false, true]);
  for (const g of fallback) {
    const normal = lookup(g, { cache });
    assert.equal(signature(normal.results), signature(lookup(g, { cache, probeIndex: true }).results));
  }
  for (const g of groups) g.brief = timing(200, 50);
  assert.deepEqual(build({ cache, benchmark }).fallback, []);
});
