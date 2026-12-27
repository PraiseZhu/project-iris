import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { build, search, read } from '../scripts/knowledge.mjs';
import { candidates, grams, rank } from '../scripts/lib/knowledge/rank.mjs';

test('十二组适用、禁项和能力待核，正文按引用展开', t => {
  mkdirSync('_tmp', { recursive: true });
  const cache = mkdtempSync(resolve('_tmp/queries-'));
  t.after(() => rmSync(cache, { recursive: true, force: true }));
  assert.equal(build({ cache }).status, 'ok');
  const methods = JSON.parse(readFileSync('tests/fixtures/knowledge/methods.json'));
  assert.equal(methods.length, 12);
  for (const { id, positive, negative, action, check } of methods) {
    const query = input => search({ type: 'method', ...input }, { cache });
    const yes = query(positive);
    assert.equal(yes.status, 'ok', id);
    const hit = yes.items.find(r => r.ref.id === id);
    assert.ok(hit, id);
    const { body } = read({ refs: [hit.ref] }, { cache }).items[0];
    assert.ok(body.action.includes(action) && body.check.includes(check));
    const no = query(negative);
    assert.equal(no.status, 'ok');
    assert.ok(!no.items.some(r => r.ref.id === id));
    assert.equal(query({ ...positive, facts: [] }).status, 'pending');
  }
});

test('单字、半词、全角、标点、多字节、空白、同名与零命中复核', () => {
  const rows = ['b', 'a'].map(id => ({ id, type: 'prompt', title: '风！蓝ＡＢ，rainfall🌊' }));
  for (const query of ['风', 'fall', '蓝Ａ', '！', '，', '🌊', '  ', '风 nothing', 'zzzzz']) {
    const opts = { query, type: 'prompt' };
    const keys = grams(rows[0].title);
    const ids = candidates(opts, key => keys.has(key) ? [0, 1] : []);
    const result = rank(rows.filter((_, i) => !ids || ids.has(i)), opts).results;
    assert.deepEqual(result.map(x => x.id), query === 'zzzzz' ? [] : ['a', 'b']);
  }
  const ai = ['accepted', 'accepted', 'rejected'].map((status, i) =>
    ({ title: 'rain blue', status, id: String(i), benchmark: { delta: i } }));
  assert.deepEqual(rank(ai, { type: 'ai_prompt', query: 'rain blue' }).results.map(x => x.id), ['1', '0']);
  assert.equal(rank(ai, { type: 'ai_prompt', query: 'rain missing' }).results.length, 0);
});
