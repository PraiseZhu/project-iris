import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { ROOT_DIR } from '../scripts/lib/common.mjs';
import { preflightPrompt } from '../scripts/preflight.mjs';

const ALLOW_PHRASE = '或调用方出示按片授权核对通过';
const OLD_PHRASE = '仅用户当次明确要求代点时';
const DUAL_CHANNEL_DISTINCTION_RE = /Mivo\s*仅[^。\n]*当次[^。\n]*网页代点另认调用方出示按片授权核对通过/;

const DOC_CONTRACTS = [
  {
    rel: 'AGENTS.md',
    mustInclude: [
      `仅在用户当次明确授权，${ALLOW_PHRASE}时提交，每次提交一单。`,
      '两个出图通道（Mivo 仅用户当次要求出图时提交；网页代点另认调用方出示按片授权核对通过）',
      `用户当次明确要求代点，${ALLOW_PHRASE}时，才用 \`ego-browser\` 操作已登录的网页。`,
      '一次请求只提交 1 单',
      '不重试刷图',
      '定时任务与维护伙伴永远不出图',
    ],
    mustExclude: [
      OLD_PHRASE,
      '只允许用户当次明确授权的一次提交',
      '两个出图通道（仅用户当次要求出图时提交）',
      `两个出图通道（用户当次要求出图，${ALLOW_PHRASE}时提交）`,
    ],
  },
  {
    rel: 'docs/guide/kits.md',
    mustInclude: [
      '**Mivo 仅在用户当次明确要求出图时提交，网页代点另认调用方出示按片授权核对通过，严格一次一单**',
      `用户当次明确要求网页代点，${ALLOW_PHRASE}，且参数和附件核对通过后才提交，每次提交一单。`,
      '每次提交一单',
      '禁止批量出图、禁止循环试码、禁止自动重试',
      '定时任务与维护伙伴永远不出图',
    ],
    mustExclude: [
      OLD_PHRASE,
      '仅在用户当次明确要求出图时才提交出图',
      `用户当次明确要求出图，${ALLOW_PHRASE}时才提交出图`,
      '用户当次明确要求网页代点，且参数和附件核对通过后才提交一单。',
    ],
    nonGateCurrentRunMarkers: ['`已实测`', '实测锁定并走 PR'],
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

test('四份网页代点说明均认可按片授权核对通过，且保留每次一单与结果不明不重试约束', () => {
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
        || DUAL_CHANNEL_DISTINCTION_RE.test(line)
        || nonGateMarkers.some((m) => line.includes(m));
      assert.ok(
        allowed,
        `${spec.rel}:${idx + 1} 含「当次」但未附按片授权放行、双通道区分或非提交条件说明：${line}`,
      );
    }
  }
});

test('双通道总述严格区分 Mivo 仅认用户当次要求与网页代点另认按片授权', () => {
  for (const rel of ['AGENTS.md', 'docs/guide/kits.md']) {
    const content = readFileSync(join(ROOT_DIR, rel), 'utf8');
    assert.match(
      content,
      DUAL_CHANNEL_DISTINCTION_RE,
      `${rel} 必须明确区分 Mivo 仅认用户当次要求出图、按片授权仅适用网页代点`,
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
