import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { queryResources } from '../scripts/query.mjs';
import { build } from '../scripts/knowledge.mjs';
import { lookup } from '../scripts/lib/knowledge/read.mjs';
import { hash } from '../scripts/lib/knowledge/sources.mjs';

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
  for (const input of cases) {
    const old = queryResources(input.query, { ...input, limit: Infinity, rootDir });
    const now = lookup(input, options);
    assert.equal(now.results.length, old.total_matched);
    assert.equal(signature(now.results), signature(old.results));
    if (built.generation === '70bb34e4501c78f3c99f37b9802574ae9c48d940d8e2ec1e70130f797082e2c1') {
      assert.equal(old.total_matched, input.total);
      assert.equal(signature(old.results), input.order);
    }
  }
  mkdirSync(join(rootDir, 'data/mine'));
  writeFileSync(join(rootDir, 'data/mine/example.jsonl'), JSON.stringify({ id: 'mine-test-only', type: 'prompt' }));
  assert.equal(queryResources('mine-test-only', { rootDir }).total_matched, 1);
  assert.deepEqual(lookup({ type: 'prompt', query: 'mine-test-only' }, options).results, []);
});
