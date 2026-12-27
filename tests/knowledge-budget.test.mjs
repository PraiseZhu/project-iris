import test from 'node:test';
import assert from 'node:assert/strict';
import { fit } from '../scripts/lib/knowledge/rank.mjs';
import { search, read } from '../scripts/knowledge.mjs';
import { execFileSync } from 'node:child_process';

test('UTF-8 按完整响应计费，保留全部限制并支持恰好放下的边界', () => {
  const items = Array(12).fill({ title: '风🌊', limits: ['不得移除'] });
  const result = fit('g', items);
  assert.equal(result.items.length, 3);
  assert.equal(fit('g', items, { compare: true, limit: 90 }).items.length, 10);
  const size = Buffer.byteLength(JSON.stringify(result)) + 1;
  assert.deepEqual(fit('g', items, { budget: size }), result);
  assert.equal(fit('g', items, { budget: size - 1 }).items.length, 2);
  assert.equal(fit('g', [{ limits: ['雨'.repeat(3000)] }]).status, 'budget_exceeded');
  assert.equal(fit('g', items, {}, true).items.length, 2);
});

test('真实 CLI 摘要和正文无媒体，拒绝跨代、改版和额外路径', () => {
  const query = { query: '转场', type: 'keyframe' };
  const raw = execFileSync(process.execPath, ['scripts/knowledge.mjs', 'search', '--stdin', '--json'],
    { input: JSON.stringify(query) });
  assert.ok(raw.length <= 2048);
  const result = JSON.parse(raw);
  assert.deepEqual(Object.keys(result), ['schema', 'generation', 'status', 'total', 'truncated', 'items']);
  assert.equal(result.items.length, 3);
  const refs = result.items.map(x => x.ref);
  const body = read({ refs: refs.slice(0, 2) });
  assert.equal(body.status, 'ok');
  assert.ok(body.items.length && Buffer.byteLength(JSON.stringify(body)) + 1 <= 8192);
  assert.ok(!JSON.stringify(body).includes('"preview"'));
  assert.equal(read({ refs }).status, 'unavailable');
  for (const patch of [{ generation: 'past' }, { revision: 0 }]) {
    assert.equal(read({ refs: [{ ...refs[0], ...patch }] }).status, 'stale_ref');
  }
  assert.equal(read({ refs: [{ ...refs[0], path: 'extra' }] }).status, 'unavailable');
  assert.equal(search({ ...query, budget: 1 }).status, 'budget_exceeded');
});

test('CLI 兼容预览、收录状态和普通卡混查，参数错误仍返回完整信封', () => {
  const run = (...args) => JSON.parse(execFileSync(process.execPath, ['scripts/knowledge.mjs', 'search', '--json', ...args]));
  const preview = run('--type', 'sref', '--has-preview', '冷色');
  assert.ok(preview.total > 0 && preview.total < run('--type', 'sref', '冷色').total);
  assert.deepEqual(run('--type', 'ai_prompt', '--status', 'accepted'), run('--type', 'ai_prompt'));
  const mixed = run('--version', 'v9', '写实');
  assert.ok(mixed.items.length);
  assert.equal(read({ refs: [mixed.items[0].ref] }).status, 'ok');
  assert.throws(() => run('--unknown'), err => {
    const result = JSON.parse(err.stdout);
    assert.deepEqual(Object.keys(result), Object.keys(mixed));
    return err.status === 1 && result.status === 'unavailable';
  });
});
