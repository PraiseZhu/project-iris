import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { ROOT_DIR } from '../scripts/lib/common.mjs';
import { preflightPrompt } from '../scripts/preflight.mjs';

const ALLOW_PHRASE = '或调用方出示按片授权核对通过';
const OLD_PHRASE = '仅用户当次明确要求代点时';
const OLD_MIVO_ONLY_RE = /Mivo\s*仅(?:在)?用户当次(?:明确)?要求出图时提交/;
const DUAL_CHANNEL_STANDING_AUTH_RE = /两个(?:出图)?通道[^。\n]*当次[^。\n]*或调用方出示按片授权核对通过/;

const DOC_CONTRACTS = [
  {
    rel: 'AGENTS.md',
    mustInclude: [
      `仅在用户当次明确授权，${ALLOW_PHRASE}时提交，每次提交一单。`,
      `两个出图通道（用户当次要求出图，${ALLOW_PHRASE}时提交）`,
      '明确指定 Mivo 时**，提交前须实时读取对应接口的能力详情（正式版 `mivo_ability_search`，旧版 `aigc_ability`），并通过 `node scripts/preflight.mjs --target mivo --ability <path> --json`',
      `用户当次明确要求代点，${ALLOW_PHRASE}时，才用 \`ego-browser\` 操作已登录的网页。`,
      '一次请求只提交 1 单',
      '不重试刷图',
      '定时任务与维护伙伴永远不出图',
    ],
    mustExclude: [
      OLD_PHRASE,
      '只允许用户当次明确授权的一次提交',
      '两个出图通道（仅用户当次要求出图时提交）',
      '两个出图通道（Mivo 仅用户当次要求出图时提交；网页代点另认调用方出示按片授权核对通过）',
      'Mivo 仅用户当次要求出图时提交',
    ],
  },
  {
    rel: 'docs/guide/kits.md',
    mustInclude: [
      `**两个通道均仅在用户当次明确要求出图，${ALLOW_PHRASE}时提交，严格一次一单**`,
      `用户当次明确要求网页代点，${ALLOW_PHRASE}，且参数和附件核对通过后才提交，每次提交一单。`,
      '严格一次一单',
      '每次提交一单',
      '禁止批量出图、禁止循环试码、禁止自动重试',
      '定时任务与维护伙伴永远不出图',
    ],
    mustExclude: [
      OLD_PHRASE,
      '仅在用户当次明确要求出图时才提交出图',
      'Mivo 仅在用户当次明确要求出图时提交',
      '网页代点另认调用方出示按片授权核对通过',
      '用户当次明确要求网页代点，且参数和附件核对通过后才提交一单。',
    ],
    nonGateCurrentRunMarkers: ['`已实测`', '实测锁定并走 PR'],
  },
  {
    rel: 'docs/spec/00-overview.md',
    mustInclude: [
      `仅在用户当次明确要求代点，${ALLOW_PHRASE}时，才可在网页出图或编辑图片。`,
      '按片授权仅适用于出图和网页图片编辑。生成视频（包括图生视频）仍须用户当次明确授权。',
      'Mivo 仅在用户明确指定时按实时能力处理，两个通道不自动切换。',
    ],
    mustExclude: [
      OLD_PHRASE,
      '只有用户当次明确要求代点时才操作网页',
      `用户当次明确要求代点，${ALLOW_PHRASE}时才操作网页。`,
    ],
  },
  {
    rel: 'docs/spec/01-image-params.md',
    mustInclude: [
      `用户当次明确要求代点，${ALLOW_PHRASE}时，先核对网页模型、Draft 开关与预期张数。`,
      '每次提交一单',
      '禁用 `--r`、`--repeat` 和 `{a,b}` 排列组合，不循环、不重试。',
    ],
    mustExclude: [
      OLD_PHRASE,
      '代点防批量约束**。用户当次明确要求代点时，',
      '只提交一单',
    ],
  },
  {
    rel: 'docs/spec/07-web-references.md',
    mustInclude: [
      `用户当次明确要求代点，${ALLOW_PHRASE}时才提交。`,
      '每次提交一单',
      '结果不明时不要重复点击',
      '仅准备配方时不上传、不生成',
    ],
    mustExclude: [
      OLD_PHRASE,
      '只有用户当次明确要求代点时才提交',
      '只提交一单',
    ],
  },
];

test('五份说明均认可按片授权核对通过，且保留一次一单、不重试、Mivo 能力校验与定时任务/伙伴不出图约束', () => {
  for (const spec of DOC_CONTRACTS) {
    const content = readFileSync(join(ROOT_DIR, spec.rel), 'utf8');
    assert.ok(
      content.includes(ALLOW_PHRASE),
      `${spec.rel} 缺少按片授权放行短语「${ALLOW_PHRASE}」`,
    );
    for (const phrase of spec.mustInclude) {
      assert.ok(content.includes(phrase), `${spec.rel} 缺少必须保留的条款：「${phrase}」`);
    }
    for (const forbidden of spec.mustExclude) {
      assert.ok(!content.includes(forbidden), `${spec.rel} 不应再出现旧条款：「${forbidden}」`);
    }
    const nonGateMarkers = spec.nonGateCurrentRunMarkers || [];
    for (const [idx, line] of content.split(/\r?\n/).entries()) {
      if (!line.includes('当次')) continue;
      const allowed = line.includes(ALLOW_PHRASE)
        || nonGateMarkers.some((m) => line.includes(m));
      assert.ok(
        allowed,
        `${spec.rel}:${idx + 1} 含「当次」但未附按片授权放行或非提交条件说明：${line}`,
      );
    }
  }
});

test('网页代点的按片授权仅限图片，网页视频仍须用户当次明确授权', () => {
  const content = readFileSync(join(ROOT_DIR, 'AGENTS.md'), 'utf8');
  const web = content.split(/\r?\n/).find((line) => line.includes('**网页代点**'));
  assert.ok(web?.includes(ALLOW_PHRASE), '网页代点须保留图片按片授权');
  assert.match(web, /按片授权仅适用于出图和网页图片编辑。网页生成视频（包括图生视频）仍须用户当次明确授权。/);
});

test('双通道总述均认可按片授权核对通过，不再限定 Mivo 仅认用户当次要求', () => {
  for (const rel of ['AGENTS.md', 'docs/guide/kits.md', 'docs/spec/00-overview.md']) {
    const content = readFileSync(join(ROOT_DIR, rel), 'utf8');
    assert.doesNotMatch(
      content,
      OLD_MIVO_ONLY_RE,
      `${rel} 不应再保留 Mivo 仅认用户当次要求出图的旧口径`,
    );
  }
  for (const rel of ['AGENTS.md', 'docs/guide/kits.md']) {
    const content = readFileSync(join(ROOT_DIR, rel), 'utf8');
    assert.match(
      content,
      DUAL_CHANNEL_STANDING_AUTH_RE,
      `${rel} 必须在双通道总述中明确两个通道都认可按片授权核对通过`,
    );
  }
});

test('preflight.mjs --submit 仍拦截 --repeat 2、--r 2 与排列组合，且单任务正常放行', () => {
  const cli = spawnSync(
    process.execPath,
    [join(ROOT_DIR, 'scripts/preflight.mjs'), '--submit', 'a lighthouse at dusk --repeat 2 --v 9'],
    { cwd: ROOT_DIR, encoding: 'utf8' },
  );
  assert.notEqual(cli.status, 0, 'CLI --submit 带 --repeat 2 必须返回非零退出码');
  assert.match(`${cli.stdout}${cli.stderr}`, /--repeat|单次提交/);

  const repeatRes = preflightPrompt('a lighthouse at dusk --repeat 2 --v 9', { submit: true });
  assert.equal(repeatRes.ok, false);
  assert.match(repeatRes.errors.join('\n'), /--repeat/);

  const shortRepeatRes = preflightPrompt('a lighthouse at dusk --r 2 --v 9', { submit: true });
  assert.equal(shortRepeatRes.ok, false);
  assert.match(shortRepeatRes.errors.join('\n'), /--r/);

  const permRes = preflightPrompt('a {red,blue} lighthouse at dusk --v 9', { submit: true });
  assert.equal(permRes.ok, false);
  assert.match(permRes.errors.join('\n'), /排列组合/);

  const singleRes = preflightPrompt('a lighthouse at dusk --ar 16:9 --v 9', { submit: true });
  assert.equal(singleRes.ok, true);
});

function extractSection(content, startHeading, nextHeadingRe) {
  const start = content.indexOf(startHeading);
  assert.notEqual(start, -1, `缺少章节：${startHeading}`);
  const rest = content.slice(start + startHeading.length);
  const next = nextHeadingRe.exec(rest);
  return next ? rest.slice(0, next.index) : rest;
}

test('AGENTS.md 第 3 节、07-web-references.md 第 4 节、05-editor.md 第 3 节均写明出图后可见性核对与编辑器 --stealth 实测结论', () => {
  const agents = readFileSync(join(ROOT_DIR, 'AGENTS.md'), 'utf8');
  const agentsSec3 = extractSection(agents, '## 3. 为网页版准备图片配方', /\n### 3a\./);
  for (const kw of ['--stealth', '--public', '逐张读回可见性', 'Organize', 'Published', '改回私密', '停止', '上报']) {
    assert.ok(agentsSec3.includes(kw), `AGENTS.md 第 3 节缺少出图后可见性核对关键词：${kw}`);
  }

  const webRef = readFileSync(join(ROOT_DIR, 'docs/spec/07-web-references.md'), 'utf8');
  const webRefSec4 = extractSection(webRef, '## 4. 提交前核对', /\n## 5\./);
  for (const kw of ['出图后核对', '编辑器', '逐张', '读回可见性', 'Organize', 'Published', '改私密', '停止', '上报']) {
    assert.ok(webRefSec4.includes(kw), `docs/spec/07-web-references.md 第 4 节缺少出图后核对关键词：${kw}`);
  }

  assert.match(webRefSec4, /私密单应为零张.*获准公开的.*应全部出现/);
  assert.match(webRefSec4, /发现非预期公开图立即改私密/);

  const editor = readFileSync(join(ROOT_DIR, 'docs/spec/05-editor.md'), 'utf8');
  const editorSec3 = extractSection(editor, '## 3. 可见性与合规提醒', /\n## 4\./);
  for (const kw of ['编辑器', 'Select', '--stealth', '实测结论', 'Stealth', 'On', '出图后逐张核对', '读回可见性', 'Organize', 'Published', '改回私密', '停止', '上报']) {
    assert.ok(editorSec3.includes(kw), `docs/spec/05-editor.md 第 3 节缺少实测结论或出图后核对关键词：${kw}`);
  }
  assert.match(editorSec3, /`Select` 局部重绘输入框接受末尾带 `--stealth` 提交/);
  assert.match(editorSec3, /实测仅在全局 `Stealth: On` 下验证/);
});
