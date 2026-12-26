import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { ROOT_DIR } from '../scripts/lib/common.mjs';
import { selectWebStyle } from '../scripts/lib/web-style.mjs';
import { buildWebRecipe } from '../scripts/web-recipe.mjs';
import { buildCardsSrefIndex, preflightPrompt } from '../scripts/preflight.mjs';

function fixture(t, rows = [], mine = []) {
  const scratch = join(ROOT_DIR, '_tmp');
  mkdirSync(scratch, { recursive: true });
  const rootDir = mkdtempSync(join(scratch, 'web-style-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  for (const [folder, records] of [['cards', rows], ['mine', mine]]) {
    const dir = join(rootDir, 'data', folder);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'test.jsonl'), records.map((row) => JSON.stringify(row)).join('\n'));
  }
  return rootDir;
}

const target = 'mj-web-9';

test('网页风格只允许一个来源和规则库中精确的网页通道', () => {
  assert.equal(selectWebStyle(), null);
  assert.equal(selectWebStyle({ target }), null);
  assert.throws(() => selectWebStyle({ target, use: '社媒' }), /--use/);
  assert.throws(() => selectWebStyle({ target, card: 'a', kit: 'b' }), /--card/);
  assert.throws(() => selectWebStyle({ target, card: ' ' }), /--card/);
  for (const badTarget of [undefined, 'mj-web', 'mj-web-v9', 'mj-web-9 ', 'mj-web-unknown', 'mivo-8.2']) {
    assert.throws(() => selectWebStyle({ target: badTarget, card: 'example' }), /网页通道/);
  }
});

test('网页实测按通道和版本区分，卡片正文、网址和旧参数不进入风格码', (t) => {
  const card = 'sref-local';
  const rootDir = fixture(t, [{
    id: card, type: 'sref', title_zh: '手绘', preview: 'media/styles/test.jpg', sref_version: '8.2',
    params: '--ar 3:4 --sref 123::2 456::0.25 789 --v 7 --repeat 5 --sw 900',
  }, {
    id: 'noise', type: 'sref', params: '--sref 456 #分享\n点击链接 https://example.org/ad 345',
  }], [
    { id: 'mine-test', confirmed: true, source_kind: 'native', card_id: card, channel: 'mj-web', engine_version: '9' },
    { id: 'mine-other', card_id: card, channel: 'mivo', engine_version: '7' },
  ]);
  assert.deepEqual(selectWebStyle({ rootDir, target, card }), {
    card: { id: card, title: '手绘', preview: 'media/styles/test.jpg', compat: '已实测' },
    kit: null, sref_flag: '--sref 123::2 456::0.25 789', params: '', ar: null,
  });
  assert.equal(selectWebStyle({ rootDir, target: 'mj-web-8.2', card }).card.compat, '同版本样图');
  assert.equal(selectWebStyle({ rootDir, target: 'mj-web-7', card }).card.compat, '未验证');
  assert.equal(selectWebStyle({ rootDir, target, card: 'noise' }).sref_flag, '--sref 456');
});

test('类型错误、多个同名卡片、风格码歧义或权重非法时整组拒绝', (t) => {
  const params = [
    '--sref', '--sw 100', '--sref random', '--sref https://example.org/style.png', '--sref 10 10::2',
    '--sref 10 --sref 20', '--sref 10 20::', '--sref 10::NaN', '--sref 10::0', '--sref 10::-1',
    '--sref 10::1e5', '--sref 10 random', '--sref 10 20.5',
  ];
  const rootDir = fixture(t, [
    ...params.map((p, index) => ({ id: 'bad-' + index, type: 'sref', params: p })),
    { id: 'duplicate', type: 'sref', params: '--sref 1' },
    { id: 'duplicate', type: 'sref', params: '--sref 2' },
    { id: 'prompt', type: 'prompt', params: '--sref 3' },
  ]);
  for (const card of ['duplicate', 'missing', 'prompt', ...params.map((_, index) => 'bad-' + index)]) {
    assert.throws(() => selectWebStyle({ rootDir, target, card }), /风格卡|卡片/);
  }
});

test('旧码在 8.2 拦截，在 V9 未验证，不把历史样图当网页实测', (t) => {
  const rootDir = fixture(t, [
    { id: 'legacy', type: 'sref', params: '--sref 123 --sv 4 --v 7' },
    { id: 'old', type: 'sref', params: '--sref 456', sref_version: '4' },
    { id: 'mixed', type: 'sref', params: '--sref 222 456::2' },
    { id: 'both-old', type: 'sref', params: '--sref 345', sref_version: '4' },
    { id: 'both-new', type: 'sref', params: '--sref 345', sref_version: '8.2' },
    { id: 'mix-ok', type: 'sref', params: '--sref 345::2 222' },
  ]);
  for (const card of ['legacy', 'old', 'mixed', 'both-old']) {
    assert.throws(() => selectWebStyle({ rootDir, target: 'mj-web-8.2', card }), /不兼容/);
    assert.equal(selectWebStyle({ rootDir, target, card }).card.compat, '未验证');
  }
  assert.equal(selectWebStyle({ rootDir, target: 'mj-web-8.2', card: 'mix-ok' }).sref_flag, '--sref 345::2 222');
});

test('网页套装复用精确通道配方，保留用途画幅与权重，缺少通道不能回退到 Mivo', (t) => {
  const rootDir = fixture(t);
  const data = JSON.parse(readFileSync(join(ROOT_DIR, 'tests/fixtures/kits/demo-editorial.json'), 'utf8'));
  const kit = data.id;
  const kitPath = join(rootDir, 'data/kits', kit + '.json');
  mkdirSync(join(rootDir, 'data/kits'));
  writeFileSync(kitPath, JSON.stringify(data));
  assert.throws(() => selectWebStyle({ rootDir, target, kit }), /未配置通道/);
  data.channels[target] = { sref: [{ code: '123', weight: 1.5, sref_version: '9' }], params: '--sw 225' };
  writeFileSync(kitPath, JSON.stringify(data));
  const result = selectWebStyle({ rootDir, target, kit, use: '社媒' });
  assert.equal(result.card, null);
  assert.equal(result.kit.target, target);
  assert.equal(result.kit.template, data.template);
  assert.equal(result.sref_flag, '--sref 123::1.5');
  assert.equal(result.params, '--sw 225');
  assert.equal(result.ar, '3:4');
  assert.throws(() => selectWebStyle({ rootDir, target, kit, use: '未知' }), /未定义用途/);
});

test('网页按实际引擎校验只在参数里注明 --sv 的旧码，不改变 Mivo 的索引', (t) => {
  const rootDir = fixture(t, [
    { id: 'legacy', type: 'sref', params: '--sref 123::2 456 --v 7 --sv 4' },
    { id: 'v82', type: 'sref', params: '--sref 456', sref_version: '8.2' },
    { id: 'legacy-duplicate', type: 'sref', params: '--sref 456 --sv 4' },
  ]);
  assert.equal(buildCardsSrefIndex(rootDir).get('123')[0].sref_version, null);
  const recipe = (...flags) => buildWebRecipe(['--prompt', 'sea', ...flags], { rootDir });
  assert.equal(recipe('--card', 'legacy').ok, true);
  for (const flags of [['--edit', '1'], ['--version', '8.2']]) {
    for (const id of ['legacy', 'legacy-duplicate']) {
      assert.throws(() => recipe('--card', id, ...flags), /不兼容/);
    }
    assert.equal(recipe('--card', 'v82', ...flags).ok, true);
  }
  const preflight = (code) => preflightPrompt('sea --sref ' + code + ' --v 9', { rootDir, webEdit: true, submit: true });
  assert.match(preflight('123').errors.join(' '), /123.*8\.2/);
  assert.equal(preflight('456').ok, true);
  assert.equal(preflightPrompt('sea --sref 123 --v 8.2', { rootDir }).ok, false);
});
