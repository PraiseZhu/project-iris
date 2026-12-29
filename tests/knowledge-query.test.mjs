import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, readFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { build, search, read } from '../scripts/knowledge.mjs';
import { candidates, grams, rank } from '../scripts/lib/knowledge/rank.mjs';
import { createCommittedCopy } from './helpers/committed-copy.mjs';

let shared;
before(() => {
  shared = createCommittedCopy(null, { prefix: 'query-copy-' });
});
after(() => {
  shared?.cleanup();
});

test('十五组适用、禁项和能力待核，正文按引用展开', () => {
  const cache = mkdtempSync(join(shared.base, 'queries-'));
  const options = { root: shared.root, cache };
  const built = build(options);
  assert.equal(built.status, 'ok');
  const methods = JSON.parse(readFileSync('tests/fixtures/knowledge/methods.json'));
  assert.equal(methods.length, 15);
  for (const { id, positive, negative, action, check } of methods) {
    const query = input => search({ type: 'method', ...input }, { ...options, probeIndex: true });
    const yes = query(positive);
    assert.equal(yes.status, 'ok', id);
    assert.ok(Buffer.byteLength(JSON.stringify(yes)) + 1 <= 2048, id);
    const hit = yes.items.find(r => r.ref.id === id);
    assert.ok(hit, id);
    assert.equal(hit.ref.generation, built.generation, id);
    assert.equal(hit.ref.revision, 1, id);
    const expanded = read({ refs: [hit.ref] }, options);
    assert.equal(expanded.status, 'ok', id);
    assert.ok(Buffer.byteLength(JSON.stringify(expanded)) + 1 <= 8192, id);
    const { body } = expanded.items[0];
    assert.ok(body.action.includes(action) && body.check.includes(check));
    assert.ok(body.counterexample.trim().length > 0, id);
    const no = query(negative);
    assert.equal(no.status, 'ok');
    assert.ok(!no.items.some(r => r.ref.id === id));
    assert.equal(query({ ...positive, facts: [] }).status, 'pending');
  }
});

test('三张新增卡在 board 与 video 原索引正反查询、版本展开、跨卡隔离与暂停过滤', () => {
  const base = mkdtempSync(join(shared.base, 'choice-query-'));
  const cache = join(base, 'cache');
  const options = { root: shared.root, cache };
  const built = build(options);
  assert.equal(built.status, 'ok');

  const cases = [
    {
      id: 'choice-reversal',
      stage: 'board',
      wrongStage: 'video',
      query: '改变决定',
      aliases: ['intent reversal', '改变动作意图', '动作转念'],
      facts: ['新刺激触发'],
      excludes: ['隐藏动机'],
    },
    {
      id: 'shared-frame-choice',
      stage: 'board',
      wrongStage: 'video',
      query: '呈现取舍',
      aliases: ['shared frame', '同框对照', '保住选择'],
      facts: ['同框关系'],
      excludes: ['隐瞒关系'],
    },
    {
      id: 'weight-settle',
      stage: 'video',
      wrongStage: 'board',
      query: '表现承重',
      aliases: ['weight settle', '重心落定', '姿势承重'],
      facts: ['支撑接触'],
      excludes: ['失重', '刻意悬空'],
    },
  ];

  const allFacts = ['面部可见', '碰撞传力', '新刺激触发', '同框关系', '支撑接触'];
  for (const item of cases) {
    const res = search({ type: 'method', stage: item.stage, query: item.query, facts: allFacts }, { ...options, probeIndex: true });
    assert.equal(res.status, 'ok', item.id);
    assert.deepEqual(res.items.map(r => r.ref.id), [item.id], item.id);
    assert.ok(Buffer.byteLength(JSON.stringify(res)) + 1 <= 2048, item.id);

    for (const aliasQuery of item.aliases) {
      const byAlias = search({ type: 'method', stage: item.stage, query: aliasQuery, facts: allFacts }, { ...options, probeIndex: true });
      assert.deepEqual(byAlias.items.map(r => r.ref.id), [item.id], `${item.id}:${aliasQuery}`);
    }

    const ref = res.items[0].ref;
    const expanded = read({ refs: [ref] }, options);
    assert.equal(expanded.status, 'ok', item.id);
    assert.equal(expanded.items[0].ref.revision, 1, item.id);
    assert.deepEqual(expanded.items[0].body.stage, [item.stage], item.id);
    assert.equal(expanded.items[0].body.license, 'iris-self-use', item.id);
    assert.equal(read({ refs: [{ ...ref, revision: 2 }] }, options).status, 'stale_ref', item.id);
    assert.equal(read({ refs: [{ ...ref, generation: 'outdated' }] }, options).status, 'stale_ref', item.id);

    for (const excluded of item.excludes) {
      const blocked = search({
        type: 'method', stage: item.stage, query: item.query, facts: [...item.facts, excluded],
      }, { ...options, probeIndex: true });
      assert.equal(blocked.status, 'ok', `${item.id}:${excluded}`);
      assert.equal(blocked.total, 0, `${item.id}:${excluded}`);
    }
    assert.equal(search({
      type: 'method', stage: item.stage, query: item.query, facts: [],
    }, { ...options, probeIndex: true }).status, 'pending', item.id);
    assert.equal(search({
      type: 'method', stage: item.wrongStage, query: item.query, facts: item.facts,
    }, { ...options, probeIndex: true }).total, 0, item.id);
  }

  // 两张 board 新卡双向混合事实回归：任一别名缺自身条件应 pending，命中自身禁项不得串出另一张。
  for (const [self, other] of [[cases[0], cases[1]], [cases[1], cases[0]]]) {
    for (const q of [self.query, ...self.aliases]) {
      const missingSelf = search({
        type: 'method', stage: 'board', query: q, facts: other.facts,
      }, { ...options, probeIndex: true });
      assert.equal(missingSelf.status, 'pending', `${self.id}:missing:${q}`);
      assert.equal(missingSelf.total, 0, `${self.id}:missing:${q}`);

      const excludedWithOther = search({
        type: 'method', stage: 'board', query: q, facts: [...self.facts, ...self.excludes, ...other.facts],
      }, { ...options, probeIndex: true });
      assert.equal(excludedWithOther.status, 'ok', `${self.id}:excluded:${q}`);
      assert.equal(excludedWithOther.total, 0, `${self.id}:excluded:${q}`);
    }
  }

  // 与既有微表演、受力余波互不串召回。
  const micro = search({ type: 'method', stage: 'board', query: '传递迟疑', facts: allFacts }, { ...options, probeIndex: true });
  assert.deepEqual(micro.items.map(r => r.ref.id), ['micro-acting']);
  const inertia = search({ type: 'method', stage: 'board', query: '表现惯性', facts: allFacts }, { ...options, probeIndex: true });
  assert.deepEqual(inertia.items.map(r => r.ref.id), ['aftershock']);

  // 暂停修订不命中，也不回退到旧版 active。
  const root = join(base, 'paused-repo');
  const repoCache = join(base, 'paused-cache');
  const put = (rel, bytes) => {
    const file = join(root, rel);
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, bytes);
  };
  for (const file of ['cards/shanyu-keyframe', 'lexicon/rockbenben-lexicon-p01', 'ai-prompts/x-ai-prompts']) {
    put('data/' + file + '.jsonl', readFileSync('data/' + file + '.jsonl', 'utf8').split('\n')[0] + '\n');
  }
  cpSync('docs/spec/00-overview.md', join(root, 'docs/spec/00-overview.md'));
  cpSync('data/methods/v1/visual.jsonl', join(root, 'data/methods/v1/visual.jsonl'));
  const git = (...args) => execFileSync('git', args, { cwd: root });
  const commit = () => {
    git('add', 'data', 'docs');
    git('-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false',
      'commit', '-qm', 'fixture');
  };
  git('init', '-q');
  commit();
  const initial = build({ root, cache: repoCache });
  assert.equal(initial.status, 'ok');
  const beforeRefs = cases.map(item =>
    search({ type: 'method', stage: item.stage, query: item.query, facts: item.facts }, { root, cache: repoCache, probeIndex: true }).items[0].ref);

  const lines = readFileSync(join(root, 'data/methods/v1/visual.jsonl'), 'utf8').trim().split('\n');
  for (const item of cases) {
    const prev = lines.map(JSON.parse).find(row => row.id === item.id);
    lines.push(JSON.stringify({ ...prev, revision: 2, supersedes: 1, state: 'paused' }));
  }
  put('data/methods/v1/visual.jsonl', lines.join('\n') + '\n');
  commit();
  const pausedBuild = build({ root, cache: repoCache });
  assert.equal(pausedBuild.status, 'ok');
  assert.equal(pausedBuild.counts.method, 12);
  for (const [i, item] of cases.entries()) {
    const after = search({ type: 'method', stage: item.stage, query: item.query, facts: item.facts }, { root, cache: repoCache, probeIndex: true });
    assert.equal(after.status, 'ok', item.id);
    assert.equal(after.total, 0, item.id);
    assert.equal(read({ refs: [beforeRefs[i]] }, { root, cache: repoCache }).status, 'stale_ref', item.id);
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

test('连续中文和单轮同义词仅影响检索，不放宽事实或禁项', () => {
  const cache = mkdtempSync(join(shared.base, 'synonym-cache-'));
  const options = { root: shared.root, cache };
  const tracking = { type: 'method', stage: 'board', query: '跟拍驶离车站的列车', facts: ['主体移动'] };
  assert.equal(search(tracking, options).items[0].ref.id, 'tracking');
  assert.equal(search({ ...tracking, facts: ['主体移动', '固定机位'] }, options).total, 0);
  const design = { type: 'method', stage: 'design', query: '极简', facts: ['海报排字'] };
  assert.equal(search(design, options).items[0].ref.id, 'negative-space');
  assert.equal(search({ ...design, facts: [] }, options).status, 'pending');
  assert.equal(search({ ...design, facts: ['海报排字', '满版图案'] }, options).total, 0);
  const card = { id: 'a', stage: ['design'], goal: ['留白'], title: '留白', action: '画',
    state: 'active', channels: [], models: [], requires: [], excludes: [] };
  assert.equal(rank([card], { ...design, channel: 'mj-web', model: '9' }).results.length, 1);
  // 赛博朋克 → neon → lighting，禁止第二轮扩展。
  const second = { ...card, title: 'lighting', goal: ['lighting'] };
  assert.equal(rank([second], { ...design, query: '赛博朋克' }).results.length, 0);
});
