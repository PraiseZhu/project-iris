import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { ROOT_DIR, extractMjRules, sha256File, walkFiles } from '../scripts/lib/common.mjs';
import { preflightForMivo, preflightPrompt } from '../scripts/preflight.mjs';
import { createInboxEntry } from '../scripts/intake.mjs';
import { MECHANICAL_ALLOWED_PREFIXES } from '../scripts/precheck.mjs';
import {
  TIPS_GUIDE_PATH, buildTipsReport, evaluateTips, extractMjTips, validateTipsData, validateTipsFile,
} from '../scripts/tips.mjs';

const PREFLIGHT_SCRIPT = join(ROOT_DIR, 'scripts/preflight.mjs');
const TIPS_SCRIPT = join(ROOT_DIR, 'scripts/tips.mjs');
const INTAKE_SCRIPT = join(ROOT_DIR, 'scripts/intake.mjs');
const MIVO_ABILITY_FIXTURE = join(ROOT_DIR, 'tests/fixtures/mivo-mj-ability-2026-12-14.json');
const REPORT_FIXTURE_DIR = join(ROOT_DIR, 'tests/fixtures/tips-report');

function runNode(scriptPath, args = [], opts = {}) {
  return spawnSync(process.execPath, [scriptPath, ...args], {
    encoding: 'utf8',
    cwd: ROOT_DIR,
    ...opts,
  });
}

function makeTempDir(prefix = 'iris-tips-test-') {
  return mkdtempSync(join(tmpdir(), prefix));
}

function makeTipsMarkdown(payload) {
  return `# 测试建议\n\n\`\`\`json mj-tips\n${JSON.stringify(payload, null, 2)}\n\`\`\`\n`;
}

test('SC1: preflight emits T3 hint for quoted text on V9 with exit code 0 (text & json)', () => {
  const prompt = '"OPEN" neon sign at night --v 9';

  const textRun = runNode(PREFLIGHT_SCRIPT, [prompt]);
  assert.equal(textRun.status, 0, `expected exit 0, stderr=${textRun.stderr}`);
  assert.match(textRun.stdout, /建议/);
  assert.match(textRun.stdout, /T3/);

  const jsonRun = runNode(PREFLIGHT_SCRIPT, ['--json', prompt]);
  assert.equal(jsonRun.status, 0, `expected exit 0, stderr=${jsonRun.stderr}`);
  const parsed = JSON.parse(jsonRun.stdout);
  assert.equal(parsed.ok, true);
  assert.ok(Array.isArray(parsed.hints));
  const t3 = parsed.hints.find((h) => h.id === 'T3');
  assert.ok(t3, `expected T3 in hints, got: ${JSON.stringify(parsed.hints)}`);
  assert.equal(typeof t3.text, 'string');
  assert.ok(t3.text.length > 0);
  assert.equal(t3.status, '待实测');
});

test('SC2: preflight emits no hints for simple V9 prompt (text & json)', () => {
  const prompt = 'a cat --v 9';

  const textRun = runNode(PREFLIGHT_SCRIPT, [prompt]);
  assert.equal(textRun.status, 0, `expected exit 0, stderr=${textRun.stderr}`);
  assert.doesNotMatch(textRun.stdout, /建议/);

  const jsonRun = runNode(PREFLIGHT_SCRIPT, ['--json', prompt]);
  assert.equal(jsonRun.status, 0, `expected exit 0, stderr=${jsonRun.stderr}`);
  const parsed = JSON.parse(jsonRun.stdout);
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.hints, []);
});

test('SC3: loading mj-tips never changes preflight ok/exitCode across representative prompts and all T1-T4 triggers work', () => {
  const rules = extractMjRules();
  const tipsData = extractMjTips(TIPS_GUIDE_PATH);

  const cases = [
    { prompt: '"OPEN" neon sign at night --v 9', opts: {} },
    { prompt: 'a cat --v 9', opts: {} },
    { prompt: 'cat --v 9 --repeat 4', opts: { submit: true } },
    { prompt: 'a {red, blue} cat --v 9', opts: { submit: true } },
    { prompt: 'a lone cat in neon rain --sref 123 --ar 16:9 --v 9', opts: { submit: true } },
    { prompt: 'cat --v 6.1 --thinking', opts: {} },
    { prompt: '风景::2 森林::1 --v 9', opts: {} },
    { prompt: 'cat --v 8.2 --edit --tile', opts: {} },
    { prompt: 'pattern --v 9 --tile x', opts: {} },
    { prompt: 'pattern --v 8.2 --tile x', opts: {}, expected: true },
    { prompt: 'pattern --v 8.2 --tile y', opts: {}, expected: true },
    { prompt: 'portrait --cref https://example.com/a.jpg --v 9', opts: {} },
    { prompt: 'slow dolly in --motion low --bs 2', opts: { video: true } },
    { prompt: 'slow dolly in --ar 16:9 --motion low', opts: { video: true } },
    { prompt: 'a quiet mountain forest --thinking --v 9', opts: {} },
    { prompt: '', opts: {} },
  ];

  for (const c of cases) {
    const withoutTips = preflightPrompt(c.prompt, { ...c.opts, rules, tips: null });
    const withTips = preflightPrompt(c.prompt, { ...c.opts, rules, tips: tipsData });
    assert.equal(
      withTips.ok,
      withoutTips.ok,
      `ok changed after loading mj-tips for prompt: ${c.prompt}`,
    );
    if (c.expected !== undefined) assert.equal(withTips.ok, c.expected, c.prompt);
    assert.deepEqual(withTips.errors, withoutTips.errors);
    assert.ok(Array.isArray(withTips.hints));
  }

  // T1: long prompt with --sref triggers T1; short prompt with --sref does not
  const longSref = preflightPrompt(
    'cinematic moody atmospheric cyberpunk neon street portrait with dramatic rim lighting soft bokeh anamorphic lens flare painterly brushstrokes vintage film grain aesthetic --sref 12345 --v 9',
    { rules, tips: tipsData },
  );
  assert.equal(longSref.ok, true);
  assert.ok(longSref.hints.some((h) => h.id === 'T1'), `expected T1, got ${JSON.stringify(longSref.hints)}`);

  const shortSref = preflightPrompt('a lone samurai in neon rain --sref 12345 --v 9', { rules, tips: tipsData });
  assert.equal(shortSref.ok, true);
  assert.ok(!shortSref.hints.some((h) => h.id === 'T1'));

  // T2: long prompt without --sref and without text/chart/product/photo triggers T2; photo prompt does not
  const longArt = preflightPrompt(
    'ancient floating island suspended high above glowing amber clouds with golden waterfalls winding stone staircases mossy carved arches drifting silk lanterns swirling autumn petals mystical twilight sky and distant crescent moon reflected softly in crystal ponds --v 9',
    { rules, tips: tipsData },
  );
  assert.equal(longArt.ok, true);
  assert.ok(longArt.hints.some((h) => h.id === 'T2'), `expected T2, got ${JSON.stringify(longArt.hints)}`);

  const longPhoto = preflightPrompt(
    'editorial product photo of a minimalist brushed aluminum espresso machine on a warm walnut kitchen counter with soft morning sunlight streaming through linen curtains and gentle shadows across ceramic cups --v 9',
    { rules, tips: tipsData },
  );
  assert.equal(longPhoto.ok, true);
  assert.ok(!longPhoto.hints.some((h) => h.id === 'T2'));

  // T3 also triggers when --thinking + --sref are combined during style exploration
  const thinkingSref = preflightPrompt('a lone samurai in neon rain --sref 12345 --thinking --v 9', { rules, tips: tipsData });
  assert.equal(thinkingSref.ok, true);
  assert.ok(thinkingSref.hints.some((h) => h.id === 'T3'));

  // T4: --thinking without --c/--chaos triggers T4; with --c 20 does not
  const thinkingNoC = preflightPrompt('"OPEN" neon sign at night --thinking --v 9', { rules, tips: tipsData });
  assert.equal(thinkingNoC.ok, true);
  assert.ok(thinkingNoC.hints.some((h) => h.id === 'T4'));
  assert.ok(!thinkingNoC.hints.some((h) => h.id === 'T3'));

  const thinkingWithC = preflightPrompt('"OPEN" neon sign at night --thinking --c 20 --v 9', { rules, tips: tipsData });
  assert.equal(thinkingWithC.ok, true);
  assert.ok(!thinkingWithC.hints.some((h) => h.id === 'T4'));

  // Overturned ("已推翻") tips are never emitted
  const overturnedTips = {
    schema_version: 1,
    tips: tipsData.tips.map((t) => (t.id === 'T3' ? { ...t, status: '已推翻' } : t)),
  };
  const suppressed = preflightPrompt('"OPEN" neon sign at night --v 9', { rules, tips: overturnedTips });
  assert.ok(!suppressed.hints.some((h) => h.id === 'T3'));
});

test('SC4: --target mivo with ability version 8.2 does not emit mj-web-9 tip T3', () => {
  const prompt = '"OPEN" neon sign at night';
  const ability = JSON.parse(readFileSync(MIVO_ABILITY_FIXTURE, 'utf8'));

  const res = preflightForMivo(prompt, { ability, cardsIndex: new Map() });
  assert.equal(res.ok, true);
  assert.equal(res.version, '8.2');
  assert.deepEqual(res.hints, []);

  const cliJson = runNode(PREFLIGHT_SCRIPT, [
    '--target', 'mivo',
    '--ability', MIVO_ABILITY_FIXTURE,
    '--json',
    prompt,
  ]);
  assert.equal(cliJson.status, 0, `expected exit 0, stderr=${cliJson.stderr}`);
  const parsed = JSON.parse(cliJson.stdout);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.version, '8.2');
  assert.deepEqual(parsed.hints, []);

  const cliText = runNode(PREFLIGHT_SCRIPT, [
    '--target', 'mivo',
    '--ability', MIVO_ABILITY_FIXTURE,
    prompt,
  ]);
  assert.equal(cliText.status, 0);
  assert.doesNotMatch(cliText.stdout, /T3/);

  // mj-web with explicit --v 8.2 also does not emit mj-web-9 tips
  const web82 = preflightPrompt('"OPEN" neon sign at night --v 8.2');
  assert.equal(web82.ok, true);
  assert.deepEqual(web82.hints, []);

  // Custom mivo-8.2 tip DOES emit on mivo-8.2 without affecting exitCode
  const customMivoTips = {
    schema_version: 1,
    tips: [
      {
        id: 'T99',
        text: '测试 Mivo 8.2 提示',
        applies_to: ['mivo-8.2'],
        source: { url: 'https://example.com/guide', date: '2026-12-15' },
        status: '待实测',
        trigger: { body_has_quotes: true },
      },
    ],
  };
  const matchedMivo = preflightForMivo(prompt, { ability, cardsIndex: new Map(), tips: customMivoTips });
  assert.equal(matchedMivo.ok, true);
  assert.equal(matchedMivo.exitCode, 0);
  assert.deepEqual(matchedMivo.hints, [{ id: 'T99', text: '测试 Mivo 8.2 提示', status: '待实测' }]);
});

test('SC5: tips.mjs validate rejects missing id, invalid status, or unknown target version and identifies which tip', () => {
  // Real tips file passes
  const realRun = runNode(TIPS_SCRIPT, ['validate']);
  assert.equal(realRun.status, 0, `expected exit 0, stderr=${realRun.stderr}`);

  const base = extractMjTips(TIPS_GUIDE_PATH);
  const tmp = makeTempDir('iris-tips-val-');
  try {
    // 1. Missing id on entry 2
    const missingId = structuredClone(base);
    delete missingId.tips[1].id;
    const missingIdFile = join(tmp, 'missing-id.md');
    writeFileSync(missingIdFile, makeTipsMarkdown(missingId), 'utf8');
    const r1 = runNode(TIPS_SCRIPT, ['validate', missingIdFile]);
    assert.equal(r1.status, 1);
    assert.match(r1.stderr, /第 2 条/);
    assert.match(r1.stderr, /id/);

    // 2. Invalid status on T2
    const badStatus = structuredClone(base);
    badStatus.tips[1].status = '随便写';
    const badStatusFile = join(tmp, 'bad-status.md');
    writeFileSync(badStatusFile, makeTipsMarkdown(badStatus), 'utf8');
    const r2 = runNode(TIPS_SCRIPT, ['validate', badStatusFile]);
    assert.equal(r2.status, 1);
    assert.match(r2.stderr, /T2/);
    assert.match(r2.stderr, /status/);

    // 3. Unknown applies_to version on T3
    const badVer = structuredClone(base);
    badVer.tips[2].applies_to = ['mj-web-99'];
    const badVerFile = join(tmp, 'bad-ver.md');
    writeFileSync(badVerFile, makeTipsMarkdown(badVer), 'utf8');
    const r3 = runNode(TIPS_SCRIPT, ['validate', badVerFile]);
    assert.equal(r3.status, 1);
    assert.match(r3.stderr, /T3/);
    assert.match(r3.stderr, /mj-web-99/);

    // 4. Unknown channel on T4
    const badChan = structuredClone(base);
    badChan.tips[3].applies_to = ['discord-9'];
    const badChanFile = join(tmp, 'bad-chan.md');
    writeFileSync(badChanFile, makeTipsMarkdown(badChan), 'utf8');
    const r4 = runNode(TIPS_SCRIPT, ['validate', badChanFile]);
    assert.equal(r4.status, 1);
    assert.match(r4.stderr, /T4/);
    assert.match(r4.stderr, /discord-9/);

    // Programmatic helper agrees
    assert.equal(validateTipsFile(TIPS_GUIDE_PATH).ok, true);
    assert.equal(validateTipsData(missingId).ok, false);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('SC6: intake.mjs records --tip and --verdict together and rejects partial/unknown/invalid inputs without writing files', () => {
  const tmp = makeTempDir('iris-tips-intake-');
  try {
    // Success via createInboxEntry
    const ok = createInboxEntry(
      {
        prompt: '"OPEN" neon sign at night --thinking --v 9',
        confirmed: true, sourceKind: 'native', channel: 'mj-web', engine: '9', mjJobUrl: 'https://www.midjourney.com/jobs/00000000-0000-0000-0000-000000000001',
        tip: 'T3',
        verdict: '有效',
        note: '招牌文字清晰',
      },
      { rootDir: tmp },
    );
    assert.equal(ok.entry.tip, 'T3');
    assert.equal(ok.entry.verdict, '有效');
    const saved = JSON.parse(readFileSync(ok.entryPath, 'utf8'));
    assert.equal(saved.tip, 'T3');
    assert.equal(saved.verdict, '有效');

    // Verify failure cases write ZERO files into a fresh rootDir
    const failCases = [
      { name: 'only tip', opts: { prompt: 'a cat --v 9', tip: 'T3' }, errRe: /必须同时提供/ },
      { name: 'only verdict', opts: { prompt: 'a cat --v 9', verdict: '有效' }, errRe: /必须同时提供/ },
      { name: 'unknown tip', opts: { prompt: 'a cat --v 9', tip: 'T999', verdict: '有效' }, errRe: /找不到选用建议编号/ },
      { name: 'invalid verdict', opts: { prompt: 'a cat --v 9', tip: 'T3', verdict: '一般' }, errRe: /非法 --verdict/ },
    ];

    for (const fc of failCases) {
      const subRoot = join(tmp, fc.name.replace(/\s+/g, '-'));
      mkdirSync(subRoot, { recursive: true });
      assert.throws(() => createInboxEntry(fc.opts, { rootDir: subRoot }), fc.errRe);
      assert.equal(existsSync(join(subRoot, 'inbox')), false, `${fc.name} must not create inbox/`);
    }

    // CLI exit code 1 checks (run with cwd=tmp; note intake.mjs uses ROOT_DIR so we only test rejection cases that fail before write)
    const cliFailArgs = [
      ['--prompt', 'a cat --v 9', '--tip', 'T3'],
      ['--prompt', 'a cat --v 9', '--verdict', '有效'],
      ['--prompt', 'a cat --v 9', '--tip', 'T999', '--verdict', '有效'],
      ['--prompt', 'a cat --v 9', '--tip', 'T3', '--verdict', '还行'],
    ];
    const inboxBefore = existsSync(join(ROOT_DIR, 'inbox')) ? readdirSync(join(ROOT_DIR, 'inbox')) : null;
    for (const args of cliFailArgs) {
      const r = runNode(INTAKE_SCRIPT, args);
      assert.equal(r.status, 1, `expected exit 1 for ${args.join(' ')}`);
    }
    const inboxAfter = existsSync(join(ROOT_DIR, 'inbox')) ? readdirSync(join(ROOT_DIR, 'inbox')) : null;
    assert.deepEqual(inboxAfter, inboxBefore);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('SC7: tips.mjs report recommends T1 建议改已实测 and T2 待复核 without modifying any files', () => {
  const snapshotDir = (dir) => walkFiles(dir)
    .sort()
    .map((f) => [f, sha256File(f)]);

  const fixtureBefore = snapshotDir(REPORT_FIXTURE_DIR);
  const tipsHashBefore = sha256File(TIPS_GUIDE_PATH);

  const textRun = runNode(TIPS_SCRIPT, ['report', '--root', REPORT_FIXTURE_DIR]);
  assert.equal(textRun.status, 0, `expected exit 0, stderr=${textRun.stderr}`);
  assert.match(textRun.stdout, /T1[\s\S]*建议改已实测/);
  assert.match(textRun.stdout, /T2[\s\S]*待复核/);

  const jsonRun = runNode(TIPS_SCRIPT, ['report', '--root', REPORT_FIXTURE_DIR, '--json']);
  assert.equal(jsonRun.status, 0, `expected exit 0, stderr=${jsonRun.stderr}`);
  const parsed = JSON.parse(jsonRun.stdout);
  const t1 = parsed.items.find((i) => i.id === 'T1');
  const t2 = parsed.items.find((i) => i.id === 'T2');
  assert.equal(t1.effective, 2);
  assert.equal(t1.ineffective, 0);
  assert.equal(t1.action, '建议改已实测');
  assert.equal(t2.effective, 1);
  assert.equal(t2.ineffective, 1);
  assert.equal(t2.action, '待复核');

  // Verify fixture & tips file are untouched
  assert.deepEqual(snapshotDir(REPORT_FIXTURE_DIR), fixtureBefore);
  assert.equal(sha256File(TIPS_GUIDE_PATH), tipsHashBefore);

  // Also test combined inbox/ + data/mine/ reading & id deduplication in a temp dir
  const tmp = makeTempDir('iris-tips-report-mixed-');
  try {
    mkdirSync(join(tmp, 'data/mine'), { recursive: true });
    mkdirSync(join(tmp, 'inbox'), { recursive: true });
    cpSync(join(REPORT_FIXTURE_DIR, 'inbox-sample'), join(tmp, 'inbox'), { recursive: true });
    // Put 1 T1 有效 + 1 T2 有效 in data/mine, and duplicate an inbox id to confirm dedup
    const mineLines = [
      JSON.stringify({ id: 'mine-mix-t1', tip: 'T1', verdict: '有效' }),
      JSON.stringify({ id: 'mine-mix-t2', tip: 'T2', verdict: '有效' }),
      JSON.stringify({ id: 'mine-2026-12-15-fixture-a1b2c3d4', tip: 'T1', verdict: '有效' }),
    ];
    writeFileSync(join(tmp, 'data/mine/mixed.jsonl'), `${mineLines.join('\n')}\n`, 'utf8');

    const mixedReport = buildTipsReport({ rootDir: tmp });
    const mt1 = mixedReport.items.find((i) => i.id === 'T1');
    const mt2 = mixedReport.items.find((i) => i.id === 'T2');
    assert.equal(mt1.effective, 2);
    assert.equal(mt1.ineffective, 0);
    assert.equal(mt1.action, '建议改已实测');
    assert.equal(mt2.effective, 1);
    assert.equal(mt2.ineffective, 1);
    assert.equal(mt2.action, '待复核');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('guardrail: docs/guide/ is excluded from daily mechanical auto-push allowlist and evaluateTips handles empty inputs', () => {
  assert.equal(
    MECHANICAL_ALLOWED_PREFIXES.some((p) => p.startsWith('docs/guide')),
    false,
    'docs/guide/ must NOT be in MECHANICAL_ALLOWED_PREFIXES',
  );
  assert.deepEqual(evaluateTips({ body: 'a cat', tokens: [], channel: 'mj-web', versionKey: null }), []);
  assert.deepEqual(evaluateTips({ body: 'a cat', tokens: [], channel: 'mj-web', versionKey: '9', tipsData: null }), []);
});

test('review regressions: URL stripping, strict whitespace validation, report fault tolerance & 已推翻 convergence, T3 symmetry, CLI missing args', () => {
  const rules = extractMjRules();
  const tipsData = extractMjTips(TIPS_GUIDE_PATH);

  // P2-1: URL segments must not false-trigger T3 or false-suppress T2
  const urlPoster = preflightPrompt('https://example.com/poster/ref.jpg a cat --v 9', { rules, tips: tipsData });
  assert.equal(urlPoster.ok, true);
  assert.deepEqual(urlPoster.hints, []);

  const urlPhotoLongArt = preflightPrompt(
    'https://example.com/photo/ref.jpg ancient floating island suspended high above glowing amber clouds with golden waterfalls winding stone staircases mossy carved arches drifting silk lanterns swirling autumn petals mystical twilight sky and distant crescent moon reflected softly --v 9',
    { rules, tips: tipsData },
  );
  assert.equal(urlPhotoLongArt.ok, true);
  assert.ok(urlPhotoLongArt.hints.some((h) => h.id === 'T2'), `expected T2 despite URL containing photo, got ${JSON.stringify(urlPhotoLongArt.hints)}`);

  // P3-2: T3 branch 3 symmetry — --thinking + --sref with exact count or poster should NOT trigger T3
  const thinkingCount = preflightPrompt('exactly 5 apples on a desk --sref 12345 --thinking --c 10 --v 9', { rules, tips: tipsData });
  assert.equal(thinkingCount.ok, true);
  assert.deepEqual(thinkingCount.hints, []);

  const thinkingZhCount = preflightPrompt('3只猫坐在屋顶上 --sref 12345 --thinking --c 10 --v 9', { rules, tips: tipsData });
  assert.equal(thinkingZhCount.ok, true);
  assert.deepEqual(thinkingZhCount.hints, []);

  // P2-2: validateTipsData rejects leading/trailing/inner whitespace in id and applies_to
  const base = extractMjTips(TIPS_GUIDE_PATH);
  const spacedId = structuredClone(base);
  spacedId.tips[0].id = ' T1 ';
  const idRes = validateTipsData(spacedId, { rules });
  assert.equal(idRes.ok, false);
  assert.ok(idRes.errors.some((e) => e.includes('第 1 条') && e.includes('id')));

  const spacedApplies = structuredClone(base);
  spacedApplies.tips[0].applies_to = [' mj-web-9 ', 'mj-web- 9'];
  const appRes = validateTipsData(spacedApplies, { rules });
  assert.equal(appRes.ok, false);
  assert.equal(appRes.errors.filter((e) => e.includes('T1') && e.includes('applies_to')).length, 2);

  // P3-1: report tolerates malformed JSONL lines in data/mine/ and converges 已推翻 tips
  const tmp = makeTempDir('iris-tips-regress-');
  try {
    mkdirSync(join(tmp, 'data/mine'), { recursive: true });
    writeFileSync(
      join(tmp, 'data/mine/corrupt.jsonl'),
      '{not-valid-json\n'
        + `${JSON.stringify({ id: 'mine-r1', tip: 'T1', verdict: '有效' })}\n`
        + `${JSON.stringify({ id: 'mine-r2', tip: 'T1', verdict: '有效' })}\n`
        + `${JSON.stringify({ id: 'mine-r3', tip: 'T2', verdict: '无效' })}\n`,
      'utf8',
    );
    const customTips = structuredClone(base);
    customTips.tips[1].status = '已推翻';
    const customTipsPath = join(tmp, 'tips.md');
    writeFileSync(customTipsPath, makeTipsMarkdown(customTips), 'utf8');

    const rep = buildTipsReport({ rootDir: tmp, tipsPath: customTipsPath });
    const rt1 = rep.items.find((i) => i.id === 'T1');
    const rt2 = rep.items.find((i) => i.id === 'T2');
    assert.equal(rt1.effective, 2);
    assert.equal(rt1.action, '建议改已实测');
    assert.equal(rt2.ineffective, 1);
    assert.equal(rt2.action, '维持已推翻');
    assert.ok(!rep.recommendations.some((r) => r.id === 'T2'));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }

  // P3-3: CLI rejects missing values for --tips and --root
  const missingTipsVal = runNode(TIPS_SCRIPT, ['validate', '--tips']);
  assert.equal(missingTipsVal.status, 1);
  assert.match(missingTipsVal.stderr, /--tips/);

  const missingRootVal = runNode(TIPS_SCRIPT, ['report', '--root']);
  assert.equal(missingRootVal.status, 1);
  assert.match(missingRootVal.stderr, /--root/);
});

test('fault tolerance: broken tips file or malformed tips never crash or alter preflight outcome while validate stays strict', () => {
  const rules = extractMjRules();
  const ability = JSON.parse(readFileSync(MIVO_ABILITY_FIXTURE, 'utf8'));
  const webPrompt = 'a cat --v 9';
  const videoPrompt = 'slow dolly in --motion low --bs 2';
  const mivoPrompt = '"OPEN" neon sign at night';

  const baseWeb = preflightPrompt(webPrompt, { rules, tips: null });
  const baseVideo = preflightPrompt(videoPrompt, { video: true, rules, tips: null });
  const baseMivo = preflightForMivo(mivoPrompt, { ability, cardsIndex: new Map(), tips: null });

  const faultCases = [
    {
      name: 'missing-mj-tips-block',
      content: '# 选用建议\n\n没有 mj-tips 代码块。\n',
    },
    {
      name: 'broken-json-syntax',
      content: '# 选用建议\n\n```json mj-tips\n{\n  "schema_version": 1,\n  "tips": [{ "id": "T1",, }]\n}\n```\n',
    },
    {
      name: 'bad-body-regex',
      content: makeTipsMarkdown({
        schema_version: 1,
        tips: [
          {
            id: 'T1',
            text: '非法正向正则',
            applies_to: ['mj-web-9', 'mj-web-video-v1', 'mivo-8.2'],
            source: { url: 'https://example.com/guide', date: '2026-12-15' },
            status: '待实测',
            trigger: { body_regex: '[' },
          },
        ],
      }),
    },
    {
      name: 'bad-not-body-regex',
      content: makeTipsMarkdown({
        schema_version: 1,
        tips: [
          {
            id: 'T1',
            text: '非法反向正则',
            applies_to: ['mj-web-9', 'mj-web-video-v1', 'mivo-8.2'],
            source: { url: 'https://example.com/guide', date: '2026-12-15' },
            status: '待实测',
            trigger: { not_body_regex: '(unclosed' },
          },
        ],
      }),
    },
    {
      name: 'non-string-flags',
      content: makeTipsMarkdown({
        schema_version: 1,
        tips: [
          {
            id: 'T1',
            text: 'has_any_flag 非字符串',
            applies_to: ['mj-web-9', 'mj-web-video-v1', 'mivo-8.2'],
            source: { url: 'https://example.com/guide', date: '2026-12-15' },
            status: '待实测',
            trigger: { has_any_flag: [123] },
          },
          {
            id: 'T2',
            text: 'has_all_flags 非字符串',
            applies_to: ['mj-web-9', 'mj-web-video-v1', 'mivo-8.2'],
            source: { url: 'https://example.com/guide', date: '2026-12-15' },
            status: '待实测',
            trigger: { has_all_flags: [null] },
          },
          {
            id: 'T3',
            text: 'without_flags 非字符串',
            applies_to: ['mj-web-9', 'mj-web-video-v1', 'mivo-8.2'],
            source: { url: 'https://example.com/guide', date: '2026-12-15' },
            status: '待实测',
            trigger: { without_flags: [{}] },
          },
        ],
      }),
    },
    {
      name: 'empty-trigger-object',
      content: makeTipsMarkdown({
        schema_version: 1,
        tips: [
          {
            id: 'T1',
            text: '空 trigger 不得命中',
            applies_to: ['mj-web-9', 'mj-web-video-v1', 'mivo-8.2'],
            source: { url: 'https://example.com/guide', date: '2026-12-15' },
            status: '待实测',
            trigger: {},
          },
        ],
      }),
    },
    {
      name: 'wrong-trigger-field-types',
      content: makeTipsMarkdown({
        schema_version: 1,
        tips: [
          {
            id: 'T1',
            text: 'trigger 字段类型错不得回退命中',
            applies_to: ['mj-web-9', 'mj-web-video-v1', 'mivo-8.2'],
            source: { url: 'https://example.com/guide', date: '2026-12-15' },
            status: '待实测',
            trigger: { has_any_flag: '--sref', body_has_quotes: 'yes' },
          },
          {
            id: 'T2',
            text: 'any_of 含非法分支整条跳过',
            applies_to: ['mj-web-9', 'mj-web-video-v1', 'mivo-8.2'],
            source: { url: 'https://example.com/guide', date: '2026-12-15' },
            status: '待实测',
            trigger: { any_of: [{ body_has_quotes: true }, { body_regex: '[' }] },
          },
        ],
      }),
    },
    {
      name: 'missing-id-text-status',
      content: makeTipsMarkdown({
        schema_version: 1,
        tips: [
          {
            applies_to: ['mj-web-9', 'mj-web-video-v1', 'mivo-8.2'],
            trigger: { body_regex: '.' },
          },
          {
            id: 'T1',
            applies_to: ['mj-web-9', 'mj-web-video-v1', 'mivo-8.2'],
            status: '待实测',
            trigger: { body_regex: '.' },
          },
          {
            id: 'T2',
            text: '缺 status',
            applies_to: ['mj-web-9', 'mj-web-video-v1', 'mivo-8.2'],
            trigger: { body_regex: '.' },
          },
        ],
      }),
    },
  ];

  const tmp = realpathSync(makeTempDir('iris-tips-fault-'));
  try {
    // Build minimal isolated workspace so CLI tests exercise the real default TIPS_GUIDE_PATH resolution
    cpSync(join(ROOT_DIR, 'package.json'), join(tmp, 'package.json'));
    cpSync(join(ROOT_DIR, 'scripts'), join(tmp, 'scripts'), { recursive: true });
    mkdirSync(join(tmp, 'docs/spec'), { recursive: true });
    cpSync(join(ROOT_DIR, 'docs/spec/00-overview.md'), join(tmp, 'docs/spec/00-overview.md'));
    mkdirSync(join(tmp, 'docs/guide'), { recursive: true });
    mkdirSync(join(tmp, 'tests/fixtures'), { recursive: true });
    cpSync(MIVO_ABILITY_FIXTURE, join(tmp, 'tests/fixtures/mivo-mj-ability-2026-12-14.json'));

    const tmpPreflight = join(tmp, 'scripts/preflight.mjs');
    const tmpTipsPath = join(tmp, 'docs/guide/tips.md');

    const runCli = (args) => spawnSync(process.execPath, [tmpPreflight, ...args], {
      encoding: 'utf8',
      cwd: tmp,
    });

    // Baseline CLI runs with no docs/guide/tips.md (equivalent to tips: null)
    const baseCliWeb = runCli(['--json', webPrompt]);
    assert.equal(baseCliWeb.status, 0);
    const baseCliWebJson = JSON.parse(baseCliWeb.stdout);

    const baseCliMivo = runCli([
      '--target', 'mivo',
      '--ability', 'tests/fixtures/mivo-mj-ability-2026-12-14.json',
      '--json',
      mivoPrompt,
    ]);
    assert.equal(baseCliMivo.status, 0);
    const baseCliMivoJson = JSON.parse(baseCliMivo.stdout);

    for (const fc of faultCases) {
      writeFileSync(tmpTipsPath, fc.content, 'utf8');

      // 1. Programmatic APIs match tips: null identically
      const webRes = preflightPrompt(webPrompt, { rules, tipsPath: tmpTipsPath });
      assert.deepEqual(webRes, baseWeb, `${fc.name}: preflightPrompt(web) diverged from tips:null`);

      const videoRes = preflightPrompt(videoPrompt, { video: true, rules, tipsPath: tmpTipsPath });
      assert.deepEqual(videoRes, baseVideo, `${fc.name}: preflightPrompt(video) diverged from tips:null`);

      const mivoRes = preflightForMivo(mivoPrompt, { ability, cardsIndex: new Map(), tipsPath: tmpTipsPath });
      assert.deepEqual(mivoRes, baseMivo, `${fc.name}: preflightForMivo diverged from tips:null`);

      // 2. CLI web & mivo exit codes and parsed JSON match baseline identically
      const cliWeb = runCli(['--json', webPrompt]);
      assert.equal(cliWeb.status, baseCliWeb.status, `${fc.name}: CLI web exit code changed, stderr=${cliWeb.stderr}`);
      assert.deepEqual(JSON.parse(cliWeb.stdout), baseCliWebJson, `${fc.name}: CLI web JSON diverged`);

      const cliWebText = runCli([webPrompt]);
      assert.equal(cliWebText.status, 0, `${fc.name}: CLI web text exit code changed`);
      assert.doesNotMatch(cliWebText.stdout, /建议|undefined/, `${fc.name}: CLI web text leaked hint`);

      const cliMivo = runCli([
        '--target', 'mivo',
        '--ability', 'tests/fixtures/mivo-mj-ability-2026-12-14.json',
        '--json',
        mivoPrompt,
      ]);
      assert.equal(cliMivo.status, baseCliMivo.status, `${fc.name}: CLI mivo exit code changed, stderr=${cliMivo.stderr}`);
      assert.deepEqual(JSON.parse(cliMivo.stdout), baseCliMivoJson, `${fc.name}: CLI mivo JSON diverged`);

      // 3. tips.mjs validate MUST still reject every broken file with exit code 1
      const valRun = runNode(TIPS_SCRIPT, ['validate', tmpTipsPath]);
      assert.equal(valRun.status, 1, `${fc.name}: tips.mjs validate must stay strict (exit 1)`);
    }

    // 4. Unreadable tips path (directory instead of file) degrades cleanly without crashing
    rmSync(tmpTipsPath, { force: true });
    mkdirSync(tmpTipsPath);
    const dirWebRes = preflightPrompt(webPrompt, { rules, tipsPath: tmpTipsPath });
    assert.deepEqual(dirWebRes, baseWeb);
    const dirCliWeb = runCli(['--json', webPrompt]);
    assert.equal(dirCliWeb.status, 0);
    assert.deepEqual(JSON.parse(dirCliWeb.stdout), baseCliWebJson);
    rmSync(tmpTipsPath, { recursive: true, force: true });

    // 5. Partial corruption: malformed tip is skipped while valid sibling tip still emits normally
    writeFileSync(
      tmpTipsPath,
      makeTipsMarkdown({
        schema_version: 1,
        tips: [
          {
            applies_to: ['mj-web-9'],
            trigger: { body_regex: '[' },
          },
          {
            id: 'T1',
            text: '有效提示照常输出',
            applies_to: ['mj-web-9'],
            source: { url: 'https://example.com/guide', date: '2026-12-15' },
            status: '待实测',
            trigger: { body_has_quotes: true },
          },
        ],
      }),
      'utf8',
    );
    const partialRes = preflightPrompt('"OPEN" neon sign at night --v 9', { rules, tipsPath: tmpTipsPath });
    assert.equal(partialRes.ok, true);
    assert.deepEqual(partialRes.hints, [{ id: 'T1', text: '有效提示照常输出', status: '待实测' }]);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
