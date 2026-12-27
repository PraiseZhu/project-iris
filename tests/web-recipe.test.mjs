import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { ROOT_DIR } from '../scripts/lib/common.mjs';
import { preflightPrompt } from '../scripts/preflight.mjs';
import { buildWebRecipe } from '../scripts/web-recipe.mjs';

function cli(args, ok = true) {
  const r = spawnSync(process.execPath, ['scripts/web-recipe.mjs', ...args], { cwd: ROOT_DIR, encoding: 'utf8' });
  assert.equal(r.status, ok ? 0 : 1, args.join(' ') + '\n' + r.stderr + r.stdout);
  const out = JSON.parse(r.stdout);
  assert.equal(out.channel, 'mj-web');
  assert.equal(out.ok, ok);
  assert.equal('mivo_call' in out, false);
  if (ok) {
    assert.equal(out.preflight.ok, true);
    assert.equal(out.preflight.submit, true);
  } else {
    assert.equal(out.prompt, null);
    assert.ok(out.errors.length);
  }
  return out;
}

const text = ['--prompt', 'morning at a harbor'];

test('V9 默认用附图编号区分垫图与风格，整组强度与各项贡献分开', () => {
  const out = cli([...text, '--inspiration', '1', '--style', '2:2', '--style', '3:1',
    '--sw', '180', '--iw', '1.5', '--ratio', '16:9']);
  assert.equal(out.target, 'mj-web-9');
  assert.equal(out.prompt, 'morning at a harbor --ar 16:9 --iw 1.5 --sw 180 --v 9 --stealth');
  assert.equal(out.settings.images_per_job, 4);
  const [inspiration, styles] = out.references;
  assert.equal(inspiration.control, 'Use for inspiration');
  assert.equal(inspiration.weight.value, 1.5);
  assert.deepEqual(inspiration.items, [{ image: 1 }]);
  assert.equal(styles.menu, 'Styles');
  assert.deepEqual(styles.items, [{ image: 2, share: 2 }, { image: 3, share: 1 }]);
  assert.equal(styles.weight.value, 180);
});

test('数字风格码保留原始顺序，单项权重在网页里用滑杆表示', () => {
  const out = cli(['--prompt', 'coast --sref 123::2 456::0.5', '--style', '1']);
  assert.equal(out.prompt, 'coast --sref 123 456 --v 9 --stealth');
  assert.deepEqual(out.references[0].items, [{ image: 1, share: 1 }, { code: '123', share: 2 }, { code: '456', share: 0.5 }]);
  assert.equal(out.references[0].weight.value, 100);
  const card = cli([...text, '--card', 'sue-mj-v9-sref-3958461332']);
  assert.equal(card.references[0].control, '--sref');
  assert.deepEqual(card.references[0].items, [{ code: '3958461332' }]);
  assert.equal(card.card.id, 'sue-mj-v9-sref-3958461332');
});

test('单图需要正文，两张垫图可直接混图，保留顺序和零值', () => {
  cli(['--inspiration', '1'], false);
  cli(['--style', '1'], false);
  cli(['--inspiration', '1', '--inspiration', '2', '--style', '3'], false);
  const out = cli(['--inspiration', '2', '--inspiration', '1', '--iw', '0']);
  assert.deepEqual(out.references[0].items, [{ image: 2 }, { image: 1 }]);
  assert.equal(out.references[0].weight.value, 0);
  assert.equal(out.prompt, '--iw 0 --v 9 --stealth');
});

test('Niji 8 图片权重最大 2，V9、V8.2、V7 最大 3，直接预检同样检查版本', () => {
  for (const [version, limit] of [['niji8', 2], ['9', 3], ['8.2', 3], ['7', 3]]) {
    const args = [...text, '--version', version, '--inspiration', '1'];
    assert.equal(buildWebRecipe(args).references[0].weight.value, 1);
    assert.equal(buildWebRecipe([...args, '--iw', String(limit)]).references[0].weight.value, limit);
    assert.throws(() => buildWebRecipe([...args, '--iw', String(limit + 0.1)]), /--iw/);
  }
  assert.equal(preflightPrompt('sunrise --niji 8 --iw 2.5').ok, false);
  assert.equal(preflightPrompt('sunrise --v 9 --v 8.2').ok, false);
  assert.equal(preflightPrompt('--sref 123 --v 9').ok, false);
  cli(['--prompt', 'waves --niji 8 --iw 2.1', '--inspiration', '1'], false);
});

test('V7 Omni 限一图，可同时用垫图及风格，禁用不兼容模式', () => {
  const args = ['--version', '7', '--omni', '1'];
  const out = cli([...args, ...text, '--ow', '1000', '--style', '2', '--inspiration', '3']);
  const omni = out.references.find((g) => g.role === 'omni');
  assert.equal(omni.menu, 'Attachments');
  assert.equal(omni.control, 'Use subject');
  assert.equal(omni.weight.value, 1000);
  assert.equal(out.references.length, 3);
  assert.doesNotMatch(out.prompt, /--oref/);
  for (const extra of ['--fast', '--draft', '--q 4', '--quality 3']) {
    cli([...args, '--prompt', 'fog ' + extra], false);
  }
  for (const invalid of [['--omni', '2'], ['--ow', '0'], ['--ow', '1001']]) {
    cli([...args, ...text, ...invalid], false);
  }
  cli(args, false);
  cli([...text, '--omni', '1'], false);
});

test('编辑图保留首图画幅，V9/V8.2 最多四张，Niji 8 最多两张', () => {
  for (const [version, max, engine] of [['9', 4, '8.2'], ['8.2', 4, '8.2'], ['niji8', 2, 'niji8']]) {
    const args = ['--version', version, ...Array.from({ length: max }, (_, i) => ['--edit', String(i + 1)]).flat()];
    const out = cli([...args, ...text]);
    assert.equal(out.settings.edit_model, engine);
    assert.equal(out.settings.ratio, 'first-edit-image');
    assert.equal(out.references[0].control, 'Edit with prompt');
    assert.equal(out.references[0].weight, undefined);
    cli([...args, ...text, '--edit', '5'], false);
    cli([...args, '--prompt', 'fog --tile'], false);
  }
  cli([...text, '--edit', '1', '--iw', '1'], false);
  cli([...text, '--edit', '1', '--version', '7'], false);
});

test('旧角色参数只给手动核对指引，禁止假装 V9 已验证', () => {
  for (const version of ['6', 'niji6']) {
    const out = cli([...text, '--version', version, '--character', '1', '--cw', '50'], false);
    assert.equal(out.target, 'mj-web-' + version);
    assert.equal(out.references[0].weight.value, 50);
    assert.match(out.errors[0], /旧版/);
  }
  cli([...text, '--character', '1'], false);
  cli([...text, '--cw', '10'], false);
  cli([...text, '--version', '6', '--character', '1', '--cw', '101'], false);
});

test('同一条命令不能静默切版本、拼接文件、重复参数、缺少参考或发多单', () => {
  for (const prompt of [
    'fog --repeat 2', 'fog --r 3', '{red, blue} boat', 'fog --v 9 --version 9', 'fog --niji 7',
    'fog --ar 3:2 --aspect 1:1', 'fog --iw 2', 'fog --sw 900', 'fog --ow 5', 'fog --cw 90',
    'fog --sref 12::0', 'fog --sref 12::2 12', 'fog --sref https://example.org/style.png',
    'fog --edit https://example.org/x', 'cindy-media://blobs/a.png fog', '/Users/name/image.jpg fog',
    'fog --motion low', 'fog --cref 123', 'fog --q 2', 'fog --oref 1', 'fog --tile x --v 7',
  ]) cli(['--prompt', prompt], false);
  for (const args of [
    [], ['--prompt', 'a --niji 8', '--version', '9'], [...text, '--version', '10'],
    [...text, '--ratio', '1:1', '--ratio', '2:3'], [...text, '--style', '0'],
    [...text, '--style', 'a.png'], [...text, '--inspiration', '1:2'], [...text, '--style', '1:0'],
    [...text, '--style', '1', '--style', '1'], [...text, '--style', '1', '--sw', '1001'],
    [...text, '--use', '社媒'], [...text, '--card'], [...text, '--unknown', '1'],
  ]) cli(args, false);
});

test('引号和中英文标点不能把文件路径带入网页提示词', () => {
  for (const prompt of [
    'a photo named "/Users/me/private/example.png"', '如图（/Users/name/private）',
    'image:「photo.webp」', 'image (C:\\Users\\me\\portrait.jpeg)', '见图：../private/input',
    'image “\\\\host\\folder\\portrait”', 'photo data:image/png;base64,abc',
  ]) cli(['--prompt', prompt], false);
  assert.equal(cli(['--prompt', 'a 1/4 scale model, soft light']).ok, true);
});

test('情绪板与普通个性化分开，Draft 数量显式可查', () => {
  cli([...text, '--moodboard', '--style', '1', '--sw', '100'], false);
  cli(['--prompt', 'harbor --sref 123 --sv 4', '--moodboard'], false);
  const out = cli(['--prompt', 'harbor --p myprofile --sref 123 --sw 10 --draft']);
  assert.equal(out.settings.images_per_job, 24);
  assert.ok(out.checks.some((c) => c.includes('情绪板')));
  assert.equal(cli(['--prompt', 'harbor --v 7 --draft']).settings.images_per_job, 4);
});

test('画幅选项只接受比例，无法在预检后追加额外指令', () => {
  for (const ratio of ['3:2 --sref 123', '1:1 --iw 2', '16:9 --hd', '3:2\n--ow 25']) {
    cli([...text, '--ratio', ratio], false);
  }
});

test('手写风格码、旧算法和分辨率冲突不能绕过版本校验', () => {
  for (const prompt of [
    'poster --v 7 --q 0.5', 'poster --v 7 --quality 0.25', 'poster --v 8.2 --turbo',
    'sea --sref 3888887470 --v 8.2', 'sea --sref 123 3888887470::0.5 --v 8.2',
    'sea --sref 123 --sv 4 --v 8.2', 'sea --sref 123 --sv 2 --v 7',
    'sea --draft --hd', 'sea --draft --sd', 'sea --ar 1:1 --aspect 2:3',
  ]) {
    assert.equal(preflightPrompt(prompt, { submit: true }).ok, false, prompt);
    cli(['--prompt', prompt], false);
  }
  assert.equal(cli(['--prompt', 'sea --sref 123 --sv 4 --v 7']).version, '7');
  for (const q of ['1', '2', '4']) assert.equal(preflightPrompt('poster --v 7 --q ' + q).ok, true);
  cli(['--prompt', 'poster --v 7 --q 0.5', '--omni', '1'], false);
  assert.equal(cli(['--prompt', 'sea --sref 3888887470 --v 9']).version, '9');
});

test('V9 编辑按实际编辑模型拒绝 V9 独有参数与不兼容的风格码', () => {
  cli(['--prompt', 'sea --thinking', '--edit', '1'], false);
  cli(['--prompt', 'sea --sref 3888887470', '--edit', '1'], false);
  const out = cli(['--prompt', 'sea --hd', '--edit', '1', '--ratio', '3:2']);
  assert.equal(out.target, 'mj-web-9');
  assert.equal(out.settings.edit_model, '8.2');
  assert.equal(out.settings.ratio, '3:2');
});

test('按网页套装预检相对权重、风格强度与用途画幅，绝不借 Mivo 通道', (t) => {
  const source = join(ROOT_DIR, 'tests/fixtures/kits/demo-editorial.json');
  cli([...text, '--kit', source], false);
  const dir = join(ROOT_DIR, '_tmp');
  mkdirSync(dir, { recursive: true });
  const tmp = mkdtempSync(join(dir, 'web-recipe-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const kit = JSON.parse(readFileSync(source, 'utf8'));
  kit.channels['mj-web-9'] = {
    sref: [{ code: '123', weight: 2, sref_version: '9' }, { code: '456', sref_version: '9' }],
    params: '--sw 180 --s 300',
  };
  const path = join(tmp, kit.id + '.json');
  writeFileSync(path, JSON.stringify(kit));
  const args = ['--kit', path, '--use', '社媒', ...text];
  const out = cli(args);
  assert.equal(out.settings.ratio, '3:4');
  assert.equal(out.preflight.kit_channel, 'mj-web-9');
  assert.equal(out.prompt, 'morning at a harbor --sref 123 456 --sw 180 --s 300 --ar 3:4 --v 9 --stealth');
  assert.deepEqual(out.references[0].items, [{ code: '123', share: 2 }, { code: '456', share: 1 }]);
  cli([...args, '--sw', '40'], false);
  cli([...args, '--ratio', '1:1'], false);
  cli([...args, '--style', '3:10'], false);
  assert.equal(cli([...args, '--inspiration', '1']).preflight.kit_channel, 'mj-web-9');
  // 123 在资源库中为旧 sv4，V9 编辑使用的 V8.2 会拦截。
  assert.match(cli([...args, '--edit', '1'], false).errors.join(' '), /123.*8\.2/);
  kit.channels['mj-web-9'].sref = [
    { code: '3958461332', weight: 2, card_id: 'sue-mj-v9-sref-3958461332' },
    { code: '2609318789', card_id: 'sue-mj-v9-hand-drawn-animation-sref-2609318789' },
  ];
  writeFileSync(path, JSON.stringify(kit));
  assert.equal(cli([...args, '--edit', '1']).settings.edit_model, '8.2');
  kit.channels['mj-web-9'].sref = [{ code: '999999999999', sref_version: '4' }];
  writeFileSync(path, JSON.stringify(kit));
  assert.equal(cli(args).target, 'mj-web-9');
  assert.match(cli([...args, '--edit', '1'], false).errors.join(' '), /999999999999.*8\.2/);
});

test('SC1 默认末尾补一次 --stealth，输入已带 --stealth 时不重复补', () => {
  for (const args of [
    [...text],
    [...text, '--version', '8.2'],
    [...text, '--version', '7'],
    [...text, '--version', 'niji8'],
    ['--prompt', 'morning at a harbor --stealth'],
    ['--prompt', 'morning at a harbor --v 9 --stealth'],
    ['--prompt', 'morning at a harbor --stealth --ar 16:9'],
    ['--inspiration', '1', '--inspiration', '2'],
  ]) {
    const out = cli(args);
    assert.match(out.prompt, / --stealth$/, args.join(' '));
    assert.equal((out.prompt.match(/--stealth\b/g) || []).length, 1, out.prompt);
    assert.doesNotMatch(out.prompt, /--public\b/);
    assert.equal(out.checks.some((c) => c.includes('本单会公开')), false);
  }
  cli(['--prompt', 'morning at a harbor --stealth --stealth'], false);
  cli(['--prompt', 'morning at a harbor --stealth --public'], false);
  cli(['--prompt', 'morning at a harbor --stealth extra'], false);
});

test('SC2 输入已带 --public 时保留 --public、不补 --stealth，并提示本单会公开', () => {
  const out = cli(['--prompt', 'morning at a harbor --public', '--ratio', '16:9']);
  assert.match(out.prompt, /--public\b/);
  assert.doesNotMatch(out.prompt, /--stealth\b/);
  assert.ok(out.checks.some((c) => c.includes('--public') && c.includes('本单会公开')));
});

test('SC3 输出核对项包含出图后逐张读回可见性与 Organize 按 Published 筛选', () => {
  for (const args of [[...text], [...text, '--edit', '1'], ['--prompt', 'morning at a harbor --public']]) {
    const out = cli(args);
    const postCheck = out.checks.find((c) => c.includes('出图后') && c.includes('逐张读回可见性'));
    assert.ok(postCheck, '缺少出图后可见性核对项');
    assert.match(postCheck, /Organize/);
    assert.match(postCheck, /Published/);
    const isPublic = args[1].endsWith('--public');
    assert.match(postCheck, isPublic ? /本单成图应全部出现/ : /本单成图应为零张/);
    assert.doesNotMatch(postCheck, isPublic ? /应为零张/ : /应全部出现/);
    assert.match(postCheck, /发现非预期公开图立即改私密、停止提交并上报/);
    assert.doesNotMatch(postCheck, /发现公开图立即改私密/);
  }
});
