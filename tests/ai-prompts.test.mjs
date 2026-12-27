import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { ROOT_DIR, writeJsonl } from '../scripts/lib/common.mjs';
import { isMechanicalAllowedPath } from '../scripts/precheck.mjs';
import { queryResources } from '../scripts/query.mjs';
import { parseXAiPrompts, syncUpstreams } from '../scripts/sync-upstream.mjs';
import { validateDataDir } from '../scripts/validate-cards.mjs';

const source = { id: 'x-ai-prompts', repo: 'MagicLizi/x-ai-prompts', sync: 'daily', kind: 'ai-prompt' };
const sha = 'a'.repeat(40);
const read = (path) => readFileSync(join(ROOT_DIR, 'tests/fixtures/x-ai-prompts', path), 'utf8');
const parse = (reader = read) => parseXAiPrompts(source, sha, null, {}, { read: reader });

function setup(t, sources = [source]) {
  mkdirSync(join(ROOT_DIR, '_tmp'), { recursive: true });
  const rootDir = mkdtempSync(join(ROOT_DIR, '_tmp/ai-prompts-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  mkdirSync(join(rootDir, 'upstream'));
  writeFileSync(join(rootDir, 'upstream/manifest.json'), JSON.stringify({ sources }));
  return rootDir;
}

test('按 slug 去重，保留原帖，多块顺序拼接，缺报告不借用相邻正文', async (t) => {
  const rootDir = setup(t);
  const opts = { rootDir, shaProvider: () => sha, parsers: { [source.id]: () => parse() } };
  const { summary, errors } = await syncUpstreams(opts);
  assert.deepEqual(errors, []);
  assert.equal(summary[0].text_missing, 1);
  assert.equal(summary[0].ai_prompts, 8);
  assert.equal((await syncUpstreams(opts)).summary[0].status, 'unchanged');
  assert.deepEqual(validateDataDir(rootDir).errors, []);
  const query = (category, status) => queryResources('去 AI 味', { rootDir, type: 'ai_prompt', category, status }).results;
  assert.equal(query('coding')[0].text, 'coding 示例\n\n第二段');
  const rows = query('writing');
  assert.deepEqual(rows.map((r) => r.delta), [7, 6, 3]);
  assert.ok(rows.every((r) => r.status === 'accepted' && r.category === 'writing'));
  assert.equal(rows[1].text, null);
  assert.equal(rows[1].text_missing, true);
  assert.equal(rows[2].report_url, 'https://github.com/MagicLizi/x-ai-prompts/blob/' + sha + '/benchmarks/reports/writing.md');
  assert.deepEqual(query('writing', 'rejected').map((r) => r.source_url), ['https://example.org/post']);
  assert.equal(query('writing', 'watchlist').length, 1);
  writeFileSync(join(rootDir, 'data/ai-prompts/x-ai-prompts.jsonl'), 'bad json');
  assert.equal(queryResources('', { rootDir }).total_matched, 0);
});

test('缺失、无效或空的 seen.json 中止整批且不落盘', async (t) => {
  const rootDir = setup(t, [{ id: 'first' }, source]);
  for (const value of [null, '{', '{"entries":[],"watchlistEntries":[],"rejectedEntries":[]}']) {
    const { summary } = await syncUpstreams({
      rootDir, shaProvider: () => sha,
      parsers: {
        first: () => ({ cards: [{ id: 'sample' }], lexicon: [], mediaQueue: [] }),
        [source.id]: () => parse(() => {
          if (value === null) throw new Error('missing');
          return value;
        }),
      },
    });
    assert.deepEqual(summary.map((s) => s.status), ['aborted_on_batch_error', 'error']);
    assert.equal(existsSync(join(rootDir, 'data')), false);
    assert.equal(existsSync(join(rootDir, 'upstream/state.json')), false);
  }
});

test('分类、结论、正文、重复 id、分差和报告链接错误均阻止校验', async (t) => {
  const rootDir = setup(t);
  const [row] = (await parse()).aiPrompts;
  const file = join(rootDir, 'data/ai-prompts/test.jsonl');
  for (const patch of [{ category: '?' }, { status: '?' }, { text: '' }, { benchmark: { delta: '1' } }, { report_url: 'https://example.org' }, { type: 'prompt' }, null]) {
    writeJsonl(file, patch ? [{ ...row, ...patch }] : [row, row]);
    assert.ok(validateDataDir(rootDir).errors.length);
    assert.equal(spawnSync(process.execPath, [join(ROOT_DIR, 'scripts/validate-cards.mjs'), rootDir]).status, 1);
  }
});

test('机械推送只扩展 AI 提示词目录', () => {
  assert.equal(isMechanicalAllowedPath('data/ai-prompts/x-ai-prompts.jsonl'), true);
  for (const file of ['data/kits/a.json', 'docs/guide/a.md', 'scripts/a.mjs']) assert.equal(isMechanicalAllowedPath(file), false);
});
