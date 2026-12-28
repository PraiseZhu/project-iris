import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateMethod, validateMethods, appliesTo } from '../scripts/lib/knowledge/schema.mjs';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const rows = read('../data/methods/v1/visual.jsonl').trim().split('\n').map(JSON.parse);
const pairs = JSON.parse(read('./fixtures/knowledge/methods.json'));
const [first, second] = rows;

test('schema 1 要求完整字段，拒绝错误类型、来源、许可和实测声明', () => {
  for (const key of Object.keys(first).filter(k => k !== 'aliases')) {
    const copy = { ...first };
    delete copy[key];
    assert.equal(validateMethod(copy).reason, key);
  }
  for (const key of ['stage', 'goal', 'requires', 'excludes', 'aliases', 'channels', 'models', 'related']) {
    for (const value of ['word', null, [true], [' ']]) {
      assert.equal(validateMethod({ ...first, [key]: value }).reason, key);
    }
  }
  for (const invalid of [
    null, [], {}, ...[
      { schema: 2 }, { schema: '1' }, { id: '../a' }, { title: ' ' }, { summary: {} },
      { revision: 0 }, { revision: 1.5 }, { revision: 2 ** 53 }, { supersedes: 1 },
      { source: 'repost' }, { license: '' }, { license: 'unknown' }, { state: 'popular' },
      { tested: true }, { updated_at: '2026-02-29' }, { stage: [] }, { goal: [] },
    ].map(patch => ({ ...first, ...patch })),
  ]) assert.equal(validateMethod(invalid).ok, false);
  const { aliases, ...required } = first;
  assert.equal(validateMethod({ ...required, channels: ['web'], models: ['v9'], related: [second.id] }).ok, true);
});

test('按 id 交错修订，只有最新 active 可用，拒绝重复、倒序、断链和跨卡替换', () => {
  const next = { ...first, revision: 3, supersedes: 1 };
  for (const state of ['draft', 'active', 'paused', 'retired']) {
    const card = { ...next, state };
    assert.equal(validateMethod(card, first).available, state === 'active');
    assert.deepEqual(validateMethods([first, second, card]), {
      ok: true, cards: [card, second], available: state === 'active' ? [card, second] : [second],
    });
  }
  assert.equal(validateMethod(next, second).ok, false);
  for (const bad of [first, { ...next, supersedes: 2 }, { ...first, revision: 2 }, { ...next, license: '' }]) {
    const result = validateMethods([first, second, bad]);
    assert.equal(result.ok, false);
    assert.equal(result.index, 2);
    assert.ok(result.reason);
    assert.ok(!('available' in result));
  }
  assert.equal(validateMethods([first, next, { ...next, revision: 2, supersedes: 3 }]).reason, 'revision');
});

test('visual.jsonl 保留原十二种方法并追加三张原创方法，逐一检查动作、验片问题与相反约束', () => {
  const { available } = validateMethods(rows);
  const legacyIds = [
    'negative-space', 'reference-roles', 'series-anchor', 'light-axis',
    'micro-acting', 'tracking', 'aftershock', 'sound-cue',
    'long-take', 'impact', 'prompt-density', 'local-repair',
  ];
  const legacyTitles = '构图留白 参考图分工 系列一致 光源连续 微表演 跟拍 受力余波 声音触发 连续长镜 动画重击 提示词密度 局部修复'.split(' ');
  const addedIds = ['choice-reversal', 'shared-frame-choice', 'weight-settle'];
  const addedTitles = ['人物转念', '同框取舍', '动作承重'];
  const allowedDomains = new Set(['design', 'image', 'video', 'animation']);

  assert.deepEqual(rows.slice(0, 12).map(c => c.id), legacyIds);
  assert.deepEqual(rows.slice(0, 12).map(c => c.title), legacyTitles);
  assert.deepEqual(rows.slice(12).map(c => c.id), addedIds);
  assert.deepEqual(available.map(c => c.title).sort(), [...legacyTitles, ...addedTitles].sort());
  assert.deepEqual(pairs.map(p => p.id).sort(), available.map(c => c.id).sort());
  for (const pair of pairs) {
    const card = available.find(c => c.id === pair.id);
    assert.ok(allowedDomains.has(card.domain), card.id);
    assert.ok(card.goal.some(word => pair.positive.query.includes(word)));
    assert.ok(card.action.includes(pair.action), card.id);
    assert.ok(card.check.includes(pair.check) && card.check.endsWith('？'), card.id);
    assert.ok(card.counterexample.trim().length > 0, card.id);
    assert.ok(appliesTo(card, pair.positive), card.id);
    assert.ok(!appliesTo(card, pair.negative), card.id);
    assert.ok(!appliesTo(card, { ...pair.positive, facts: [] }));
    assert.ok(!appliesTo(card, { ...pair.positive, stage: 'other' }));
    assert.ok(!appliesTo({ ...card, state: 'paused' }, pair.positive));
  }
  assert.ok(available.find(c => c.title === '跟拍').excludes.includes('固定机位'));
  assert.ok(available.find(c => c.title === '声音触发').excludes.includes('刻意错位'));

  const reversal = available.find(c => c.id === 'choice-reversal');
  const sharedFrame = available.find(c => c.id === 'shared-frame-choice');
  const weightSettle = available.find(c => c.id === 'weight-settle');
  const microActing = available.find(c => c.id === 'micro-acting');
  const aftershock = available.find(c => c.id === 'aftershock');

  assert.deepEqual(reversal.stage, ['board']);
  assert.ok(reversal.excludes.includes('隐藏动机'));
  assert.deepEqual(sharedFrame.stage, ['board']);
  assert.ok(sharedFrame.excludes.includes('隐瞒关系'));
  assert.deepEqual(weightSettle.stage, ['video']);
  assert.ok(weightSettle.excludes.includes('失重'));
  assert.ok(weightSettle.excludes.includes('刻意悬空'));
  assert.ok(!appliesTo(weightSettle, { stage: 'video', facts: [...weightSettle.requires, '失重'] }));
  assert.ok(!appliesTo(weightSettle, { stage: 'video', facts: [...weightSettle.requires, '刻意悬空'] }));

  for (const added of [reversal, sharedFrame, weightSettle]) {
    assert.equal(added.schema, 1);
    assert.equal(added.revision, 1);
    assert.equal(added.source, 'iris-original');
    assert.equal(added.license, 'iris-self-use');
    assert.equal(added.state, 'active');
    for (const existing of [microActing, aftershock]) {
      assert.ok(!added.goal.some(g => existing.goal.includes(g)), added.id);
      assert.ok(!added.requires.some(r => existing.requires.includes(r)), added.id);
    }
  }
  const boardAliasTokens = new Map();
  for (const card of available.filter(c => c.stage.includes('board'))) {
    for (const token of (card.aliases ?? []).flatMap(a => a.toLowerCase().split(/\s+/).filter(Boolean))) {
      assert.equal(boardAliasTokens.has(token), false, `duplicate board alias token: ${token}`);
      boardAliasTokens.set(token, card.id);
    }
  }
});

test('正文按数据原样往返，不求值、不访问链接', t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw Error('unexpected fetch'); });
  const action = 'throw Error("unexpected eval"); $(exit 1) https://example.invalid/';
  const result = validateMethods([{ ...first, action }]);
  assert.equal(result.available[0].action, action);
  assert.equal(fetch.mock.callCount(), 0);
});

test('跟拍适用于移动的列车，通用动作和验片问题不依赖样例道具', () => {
  const tracking = rows.find(c => c.id === 'tracking');
  const train = { query: '跟拍驶离车站的列车', stage: 'board', facts: ['主体移动'] };
  assert.ok(appliesTo(tracking, train));
  assert.ok(!appliesTo(tracking, { ...train, facts: ['主体移动', '固定机位'] }));
  const props = /窗格|窗框|船坞|粉彩|帽檐|肩带|灯塔|鼻影|徽章|跑者|巷墙|箱底|绳结|钥匙|盘沿|托盘|门框|锤头|泥面|杯口|杯柄|鞋带|鞋结|玄关|外套|孩子|父亲|裤子/;
  for (const card of rows) {
    assert.doesNotMatch(card.action, props, card.id);
    assert.doesNotMatch(card.check, props, card.id);
  }
});
