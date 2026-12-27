import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { queryResources } from '../scripts/query.mjs';
import { build } from '../scripts/knowledge.mjs';
import { lookup, useLegacy } from '../scripts/lib/knowledge/read.mjs';
import { hash, inspect, location } from '../scripts/lib/knowledge/sources.mjs';

const cases = JSON.parse(readFileSync('tests/fixtures/knowledge/queries.json'));
const signature = rows => hash(JSON.stringify(rows.map(row => [row.id, row.compat])));

test('隔离公开源逐项比较五组输入及六类通道，个人卡只在旧入口可见', t => {
  mkdirSync('_tmp', { recursive: true });
  const rootDir = mkdtempSync(resolve('_tmp/baseline-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  for (const dir of ['cards', 'lexicon', 'ai-prompts']) cpSync('data/' + dir, join(rootDir, 'data', dir), { recursive: true });
  const options = { cache: join(rootDir, 'cache') };
  const built = build(options);
  assert.equal(built.status, 'ok');
  const source = inspect(location().root);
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
  assert.deepEqual(lookup({ type: 'prompt', query: 'mine-test-only' }, options).results, []);
});

test('超过耗时阈值的两类输入保留摘要并使用旧召回', () => {
  assert.deepEqual(cases.slice(0, 5).map(useLegacy), [true, false, false, false, true]);
  assert.equal(useLegacy({ type: 'ai_prompt', query: 'writing' }), false);
});
