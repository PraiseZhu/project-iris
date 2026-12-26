import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { ROOT_DIR, extractMjRules } from '../scripts/lib/common.mjs';
import { preflightForMivo, preflightPrompt } from '../scripts/preflight.mjs';
import { createInboxEntry } from '../scripts/intake.mjs';
import { MECHANICAL_ALLOWED_PREFIXES, isMechanicalAllowedPath } from '../scripts/precheck.mjs';
import { validateDataDir } from '../scripts/validate-cards.mjs';
import { renderGalleryAndReadme } from '../scripts/build-gallery.mjs';
import {
  KITS_DIR, loadKitSafe, queryKitRecipe, validateKitObject, validateKitsDir,
} from '../scripts/kits.mjs';

const KITS_SCRIPT = join(ROOT_DIR, 'scripts/kits.mjs');
const QUERY_SCRIPT = join(ROOT_DIR, 'scripts/query.mjs');
const PREFLIGHT_SCRIPT = join(ROOT_DIR, 'scripts/preflight.mjs');
const INTAKE_SCRIPT = join(ROOT_DIR, 'scripts/intake.mjs');
const KITS_FIXTURE_DIR = join(ROOT_DIR, 'tests/fixtures/kits');
const DEMO_KIT_PATH = join(KITS_FIXTURE_DIR, 'demo-editorial.json');
const MIVO_ABILITY_FIXTURE = join(ROOT_DIR, 'tests/fixtures/mivo-mj-ability-2026-12-14.json');

function runNode(scriptPath, args = [], opts = {}) {
  return spawnSync(process.execPath, [scriptPath, ...args], {
    encoding: 'utf8',
    cwd: ROOT_DIR,
    ...opts,
  });
}

function makeTempDir(prefix = 'iris-kits-test-') {
  return mkdtempSync(join(tmpdir(), prefix));
}

function readDemoKit() {
  return JSON.parse(readFileSync(DEMO_KIT_PATH, 'utf8'));
}

function countJsonFiles(dir) {
  return readdirSync(dir).filter((name) => name.endsWith('.json')).length;
}

test('套装单向平铺仅在网页 8.2 放行，Mivo 8.2 保持拒绝', () => {
  for (const target of ['mj-web-8.2', 'mivo-8.2']) {
    const kit = readDemoKit();
    const channel = kit.channels['mivo-8.2'];
    kit.channels = { [target]: channel };
    for (const tile of ['--tile', '--tile x', '--tile y']) {
      channel.params = tile;
      const result = validateKitObject(kit, { expectedId: kit.id });
      assert.equal(result.ok, target === 'mj-web-8.2' || tile === '--tile', `${target} ${tile}: ${result.errors}`);
    }
  }
});

test('SC1: query.mjs --kit outputs mivo-8.2 sref codes+weights, --ar 16:9, template in text and json', () => {
  // Valid fixture directory passes kits.mjs validate
  const valRun = runNode(KITS_SCRIPT, ['validate', '--dir', KITS_FIXTURE_DIR]);
  assert.equal(valRun.status, 0, `fixture validate failed: ${valRun.stderr}`);

  // CLI text output via --kits-dir + --kit <id>
  const textRun = runNode(QUERY_SCRIPT, [
    '--kit', 'demo-editorial',
    '--kits-dir', KITS_FIXTURE_DIR,
    '--use', '首屏',
    '--target', 'mivo-8.2',
  ]);
  assert.equal(textRun.status, 0, `expected exit 0, stderr=${textRun.stderr}`);
  assert.match(textRun.stdout, /--sref 3912808766::2 3914796842::3\.5/);
  assert.match(textRun.stdout, /--ar 16:9/);
  assert.match(textRun.stdout, /--sw 250 --s 200/);
  assert.match(textRun.stdout, /\{主体\}，\{场景与光线\}，干净构图，留白充足/);

  // CLI --json output via direct fixture path
  const jsonRun = runNode(QUERY_SCRIPT, [
    '--kit', DEMO_KIT_PATH,
    '--use', '首屏',
    '--target', 'mivo-8.2',
    '--json',
  ]);
  assert.equal(jsonRun.status, 0, `expected exit 0, stderr=${jsonRun.stderr}`);
  const parsed = JSON.parse(jsonRun.stdout);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.kit, 'demo-editorial');
  assert.equal(parsed.target, 'mivo-8.2');
  assert.equal(parsed.use, '首屏');
  assert.ok(Array.isArray(parsed.sref));
  assert.equal(parsed.sref.length, 2);
  assert.equal(parsed.sref[0].code, '3912808766');
  assert.equal(parsed.sref[0].weight, 2);
  assert.equal(parsed.sref[1].code, '3914796842');
  assert.equal(parsed.sref[1].weight, 3.5);
  assert.equal(parsed.params, '--sw 250 --s 200');
  assert.equal(parsed.ar, '16:9');
  assert.equal(parsed.template, '{主体}，{场景与光线}，干净构图，留白充足');

  // Unknown use returns exit 1 with parseable JSON
  const badUse = runNode(QUERY_SCRIPT, [
    '--kit', DEMO_KIT_PATH,
    '--use', '不存在用途',
    '--target', 'mivo-8.2',
    '--json',
  ]);
  assert.equal(badUse.status, 1);
  const badUseJson = JSON.parse(badUse.stdout);
  assert.equal(badUseJson.ok, false);
  assert.match(badUseJson.errors.join('\n'), /不存在用途/);
});

test('SC2: preflight.mjs --kit --use 社媒 blocks mismatched sref or ar, passes matching prompt, and emits avoid_words hints', () => {
  // 1. Swapped style code -> exit 1 + points out style code mismatch
  const wrongSref = runNode(PREFLIGHT_SCRIPT, [
    '--target', 'mivo',
    '--ability', MIVO_ABILITY_FIXTURE,
    '--kit', DEMO_KIT_PATH,
    '--use', '社媒',
    '--json',
    'a quiet bookstore window --sref 3912808766::2 1111111111::3.5 --ar 3:4',
  ]);
  assert.equal(wrongSref.status, 1, `expected exit 1, stdout=${wrongSref.stdout}`);
  const wrongSrefJson = JSON.parse(wrongSref.stdout);
  assert.equal(wrongSrefJson.ok, false);
  assert.equal(wrongSrefJson.kit_channel, 'mivo-8.2');
  assert.match(wrongSrefJson.errors.join('\n'), /风格码不一致/);
  assert.match(wrongSrefJson.errors.join('\n'), /3914796842/);

  // 2. Changed weight -> exit 1 + points out style code weight mismatch
  const wrongWeight = runNode(PREFLIGHT_SCRIPT, [
    '--target', 'mivo',
    '--ability', MIVO_ABILITY_FIXTURE,
    '--kit', DEMO_KIT_PATH,
    '--use', '社媒',
    '--json',
    'a quiet bookstore window --sref 3912808766::2 3914796842::1 --ar 3:4',
  ]);
  assert.equal(wrongWeight.status, 1);
  const wrongWeightJson = JSON.parse(wrongWeight.stdout);
  assert.equal(wrongWeightJson.ok, false);
  assert.equal(wrongWeightJson.kit_channel, 'mivo-8.2');
  assert.match(wrongWeightJson.errors.join('\n'), /风格码不一致/);
  assert.match(wrongWeightJson.errors.join('\n'), /权重/);

  // 3. Wrong aspect ratio (16:9 instead of 社媒 3:4) -> exit 1 + points out aspect ratio mismatch
  const wrongAr = runNode(PREFLIGHT_SCRIPT, [
    '--target', 'mivo',
    '--ability', MIVO_ABILITY_FIXTURE,
    '--kit', DEMO_KIT_PATH,
    '--use', '社媒',
    '--json',
    'a quiet bookstore window --sref 3912808766::2 3914796842::3.5 --ar 16:9',
  ]);
  assert.equal(wrongAr.status, 1, `expected exit 1, stdout=${wrongAr.stdout}`);
  const wrongArJson = JSON.parse(wrongAr.stdout);
  assert.equal(wrongArJson.ok, false);
  assert.equal(wrongArJson.kit_channel, 'mivo-8.2');
  assert.match(wrongArJson.errors.join('\n'), /画幅不一致/);
  assert.match(wrongArJson.errors.join('\n'), /16:9/);
  assert.match(wrongArJson.errors.join('\n'), /3:4/);

  // 4. Conforming prompt -> exit 0 (even when order of sref codes is swapped)
  const okRun = runNode(PREFLIGHT_SCRIPT, [
    '--target', 'mivo',
    '--ability', MIVO_ABILITY_FIXTURE,
    '--kit', DEMO_KIT_PATH,
    '--use', '社媒',
    '--json',
    'a quiet bookstore window --sref 3914796842::3.5 3912808766::2 --ar 3:4',
  ]);
  assert.equal(okRun.status, 0, `expected exit 0, stdout=${okRun.stdout} stderr=${okRun.stderr}`);
  const okJson = JSON.parse(okRun.stdout);
  assert.equal(okJson.ok, true);
  assert.equal(okJson.kit, 'demo-editorial');
  assert.equal(okJson.kit_channel, 'mivo-8.2');
  assert.deepEqual(okJson.errors, []);
  assert.deepEqual(okJson.hints, []);

  // 5. Avoid words emit hints without changing exit code 0 (both text & json)
  const avoidRun = runNode(PREFLIGHT_SCRIPT, [
    '--target', 'mivo',
    '--ability', MIVO_ABILITY_FIXTURE,
    '--kit', DEMO_KIT_PATH,
    '--use', '社媒',
    '--json',
    'a neon street corner in 赛博朋克 mood --sref 3912808766::2 3914796842::3.5 --ar 3:4',
  ]);
  assert.equal(avoidRun.status, 0, `avoid_words must not fail preflight, stdout=${avoidRun.stdout}`);
  const avoidJson = JSON.parse(avoidRun.stdout);
  assert.equal(avoidJson.ok, true);
  assert.equal(avoidJson.kit_channel, 'mivo-8.2');
  const kitHint = avoidJson.hints.find((h) => h.id === 'kit:demo-editorial:avoid');
  assert.ok(kitHint, `expected kit avoid hint, got ${JSON.stringify(avoidJson.hints)}`);
  assert.match(kitHint.text, /neon/);
  assert.match(kitHint.text, /赛博朋克/);
  assert.equal(kitHint.status, '未验证');

  // Text output renders the same 💡 建议 line format as #10
  const avoidText = runNode(PREFLIGHT_SCRIPT, [
    '--target', 'mivo',
    '--ability', MIVO_ABILITY_FIXTURE,
    '--kit', DEMO_KIT_PATH,
    '--use', '社媒',
    'a neon street corner --sref 3912808766::2 3914796842::3.5 --ar 3:4',
  ]);
  assert.equal(avoidText.status, 0);
  assert.match(avoidText.stdout, /💡 建议 \[kit:demo-editorial:avoid\]（未验证）：/);

  // 6. Also works with --kit <id> + --kits-dir on Mivo channel
  const mivoOk = runNode(PREFLIGHT_SCRIPT, [
    '--target', 'mivo',
    '--ability', MIVO_ABILITY_FIXTURE,
    '--kit', 'demo-editorial',
    '--kits-dir', KITS_FIXTURE_DIR,
    '--use', '社媒',
    '--json',
    'a quiet bookstore window --sref 3912808766::2 3914796842::3.5 --ar 3:4',
  ]);
  assert.equal(mivoOk.status, 0, `expected exit 0, stdout=${mivoOk.stdout} stderr=${mivoOk.stderr}`);
  const mivoOkJson = JSON.parse(mivoOk.stdout);
  assert.equal(mivoOkJson.ok, true);
  assert.equal(mivoOkJson.kit, 'demo-editorial');
  assert.equal(mivoOkJson.kit_channel, 'mivo-8.2');
  assert.ok(mivoOkJson.mivo_call);

  const mivoWrongAr = runNode(PREFLIGHT_SCRIPT, [
    '--target', 'mivo',
    '--ability', MIVO_ABILITY_FIXTURE,
    '--kit', 'demo-editorial',
    '--kits-dir', KITS_FIXTURE_DIR,
    '--use', '社媒',
    '--json',
    'a quiet bookstore window --sref 3912808766::2 3914796842::3.5 --ar 16:9',
  ]);
  assert.equal(mivoWrongAr.status, 1);
  const mivoWrongArJson = JSON.parse(mivoWrongAr.stdout);
  assert.equal(mivoWrongArJson.ok, false);
  assert.equal(mivoWrongArJson.mivo_call, null);
  assert.match(mivoWrongArJson.errors.join('\n'), /画幅不一致/);
});

test('SC3: kits.mjs validate rejects sv4 legacy code in mivo-8.2 channel and names kit id and code', () => {
  const dir = makeTempDir('iris-kits-sc3-');
  try {
    // Repo known sv4 code (jf-sref-2599080957 has sref_version="4")
    const kitWithRepoSv4 = readDemoKit();
    kitWithRepoSv4.id = 'sv4-legacy-kit';
    kitWithRepoSv4.channels['mivo-8.2'].sref.push({ code: '2599080957' });
    writeFileSync(join(dir, 'sv4-legacy-kit.json'), JSON.stringify(kitWithRepoSv4, null, 2));

    const run = runNode(KITS_SCRIPT, ['validate', '--dir', dir]);
    assert.equal(run.status, 1, `expected exit 1, stdout=${run.stdout} stderr=${run.stderr}`);
    assert.match(run.stderr, /sv4-legacy-kit/);
    assert.match(run.stderr, /2599080957/);

    // Explicit sref_version="4" on a non-repo code is also rejected with kit id and code
    const kitExplicitSv4 = readDemoKit();
    kitExplicitSv4.id = 'explicit-sv4-kit';
    kitExplicitSv4.channels['mivo-8.2'].sref = [{ code: '9999999991', sref_version: '4' }];
    const dir2 = makeTempDir('iris-kits-sc3b-');
    try {
      writeFileSync(join(dir2, 'explicit-sv4-kit.json'), JSON.stringify(kitExplicitSv4, null, 2));
      const run2 = runNode(KITS_SCRIPT, ['validate', '--dir', dir2]);
      assert.equal(run2.status, 1);
      assert.match(run2.stderr, /explicit-sv4-kit/);
      assert.match(run2.stderr, /9999999991/);
    } finally {
      rmSync(dir2, { recursive: true, force: true });
    }

    // Non-repo code with neither card match nor sref_version is rejected; with sref_version="8.2" passes
    const kitUnknownNoSv = readDemoKit();
    kitUnknownNoSv.channels['mivo-8.2'].sref = [{ code: '9999999992' }];
    const resNoSv = validateKitObject(kitUnknownNoSv, { expectedId: kitUnknownNoSv.id });
    assert.equal(resNoSv.ok, false);
    assert.match(resNoSv.errors.join('\n'), /9999999992/);

    const kitUnknownWithSv = readDemoKit();
    kitUnknownWithSv.channels['mivo-8.2'].sref = [{ code: '9999999992', sref_version: '8.2' }];
    const resWithSv = validateKitObject(kitUnknownWithSv, { expectedId: kitUnknownWithSv.id });
    assert.equal(resWithSv.ok, true, `unexpected errors: ${resWithSv.errors.join('; ')}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('SC4: kits.mjs validate rejects external image links in examples and enforces schema, ratios, and status', () => {
  const dir = makeTempDir('iris-kits-sc4-');
  try {
    // External URL in examples.good[0].ref
    const kitUrlRef = readDemoKit();
    kitUrlRef.id = 'ext-url-ref';
    kitUrlRef.examples.good = [{ ref: 'https://example.com/demo.jpg', note: '外链' }];
    writeFileSync(join(dir, 'ext-url-ref.json'), JSON.stringify(kitUrlRef, null, 2));

    const run = runNode(KITS_SCRIPT, ['validate', '--dir', dir]);
    assert.equal(run.status, 1);
    assert.match(run.stderr, /ext-url-ref/);
    assert.match(run.stderr, /外部图片链接/);

    // External URL hidden in extra field, note, or raw string
    const kitUrlField = readDemoKit();
    kitUrlField.examples.good = [{ ref: 'mine-2026-12-15-mac-abcd1234', image: 'https://example.com/pic.png' }];
    assert.equal(validateKitObject(kitUrlField, { expectedId: kitUrlField.id }).ok, false);

    const kitUrlNote = readDemoKit();
    kitUrlNote.examples.bad = [{ ref: '9cf452c3-4d61-4bab-872e-45dfa9ebda72', note: '见 https://example.com/bad.jpg' }];
    assert.equal(validateKitObject(kitUrlNote, { expectedId: kitUrlNote.id }).ok, false);

    const kitRawUrl = readDemoKit();
    kitRawUrl.examples.good = ['https://example.com/raw.webp'];
    assert.equal(validateKitObject(kitRawUrl, { expectedId: kitRawUrl.id }).ok, false);

    // Invalid status
    const kitBadStatus = readDemoKit();
    kitBadStatus.status = '未发布';
    const resStatus = validateKitObject(kitBadStatus, { expectedId: kitBadStatus.id });
    assert.equal(resStatus.ok, false);
    assert.match(resStatus.errors.join('\n'), /status/);

    // Ratio exceeding mj-rules SD max (14:1) and HD max (4:1 when --hd enabled)
    const kitExtremeAr = readDemoKit();
    kitExtremeAr.uses['超宽'] = { ar: '15:1' };
    const resArSd = validateKitObject(kitExtremeAr, { expectedId: kitExtremeAr.id });
    assert.equal(resArSd.ok, false);
    assert.match(resArSd.errors.join('\n'), /SD 上限/);

    const kitHdAr = readDemoKit();
    kitHdAr.channels['mivo-8.2'].params = '--sw 200 --hd';
    kitHdAr.uses['宽幅'] = { ar: '5:1' };
    const resArHd = validateKitObject(kitHdAr, { expectedId: kitHdAr.id });
    assert.equal(resArHd.ok, false);
    assert.match(resArHd.errors.join('\n'), /HD 上限/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('SC5: intake.mjs --kit rejects nonexistent kit without writing files and records kit field when valid', () => {
  const dir = makeTempDir('iris-kits-sc5-');
  try {
    const kitsDir = join(dir, 'data/kits');
    mkdirSync(kitsDir, { recursive: true });
    cpSync(DEMO_KIT_PATH, join(kitsDir, 'demo-editorial.json'));

    // Nonexistent kit via programmatic API -> throws, no inbox/ directory created
    assert.throws(
      () => createInboxEntry({ prompt: 'a cat --v 9', kit: 'nonexistent-kit' }, { rootDir: dir }),
      /找不到风格套装/,
    );
    assert.equal(existsSync(join(dir, 'inbox')), false, 'inbox/ must not be created on invalid --kit');

    // Path traversal attempt -> throws, no inbox/ created
    assert.throws(
      () => createInboxEntry({ prompt: 'a cat --v 9', kit: '../demo-editorial' }, { rootDir: dir }),
      /非法风格套装编号/,
    );
    assert.equal(existsSync(join(dir, 'inbox')), false);

    // Nonexistent kit via CLI -> exit 1, writes nothing to repo inbox
    const inboxBefore = existsSync(join(ROOT_DIR, 'inbox')) ? readdirSync(join(ROOT_DIR, 'inbox')) : [];
    const cliFail = runNode(INTAKE_SCRIPT, [
      '--prompt', 'a cat --v 9',
      '--kit', 'definitely-missing-kit-id',
    ]);
    assert.equal(cliFail.status, 1);
    assert.match(cliFail.stderr, /definitely-missing-kit-id/);

    // CLI --kits-dir must NOT bypass data/kits/ restriction (rejects directly, writes nothing)
    const cliKitsDirBypass = runNode(INTAKE_SCRIPT, [
      '--prompt', 'a cat --v 9',
      '--kit', 'demo-editorial',
      '--kits-dir', KITS_FIXTURE_DIR,
    ]);
    assert.equal(cliKitsDirBypass.status, 1, `intake CLI must reject --kits-dir, stdout=${cliKitsDirBypass.stdout}`);
    assert.match(cliKitsDirBypass.stderr, /--kits-dir/);

    const inboxAfter = existsSync(join(ROOT_DIR, 'inbox')) ? readdirSync(join(ROOT_DIR, 'inbox')) : [];
    assert.deepEqual(inboxAfter, inboxBefore);

    // Valid kit via programmatic API (using rootDir/data/kits) -> succeeds and writes entry.json with kit field
    const res = createInboxEntry(
      {
        prompt: 'a quiet bookstore window --sref 3912808766::2 3914796842::3.5 --ar 3:4',
        confirmed: true, sourceKind: 'native', channel: 'mivo', engine: '8.2', mivoTask: '00000000-0000-0000-0000-000000000001',
        kit: 'demo-editorial',
        rating: 5,
        note: '风格一致',
      },
      { rootDir: dir },
    );
    assert.equal(res.entry.kit, 'demo-editorial');
    const saved = JSON.parse(readFileSync(res.entryPath, 'utf8'));
    assert.equal(saved.kit, 'demo-editorial');

    // Programmatic API still supports { kitsDir } option for unit tests
    const resCustomDir = createInboxEntry(
      { confirmed: true, sourceKind: 'native', channel: 'mivo', engine: '8.2', mivoTask: '00000000-0000-0000-0000-000000000001', prompt: 'a cat --v 8.2', kit: 'demo-editorial' },
      { rootDir: dir, kitsDir: KITS_FIXTURE_DIR },
    );
    assert.equal(resCustomDir.entry.kit, 'demo-editorial');

    // Without --kit -> entry.json has kit: null
    const resNoKit = createInboxEntry({ confirmed: true, sourceKind: 'native', channel: 'mj-web', engine: '9', mjJobUrl: 'https://www.midjourney.com/jobs/00000000-0000-0000-0000-000000000001', prompt: 'a cat --v 9' }, { rootDir: dir });
    assert.equal(resNoKit.entry.kit, null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('SC6: MECHANICAL_ALLOWED_PREFIXES excludes data/kits/ and docs/guide/', () => {
  assert.equal(
    MECHANICAL_ALLOWED_PREFIXES.some((p) => p === 'data/kits/' || 'data/kits/demo.json'.startsWith(p)),
    false,
    `MECHANICAL_ALLOWED_PREFIXES must not allow data/kits/: ${JSON.stringify(MECHANICAL_ALLOWED_PREFIXES)}`,
  );
  assert.equal(isMechanicalAllowedPath('data/kits/demo-editorial.json'), false);
  assert.equal(isMechanicalAllowedPath('data/kits/.gitkeep'), false);
  assert.equal(isMechanicalAllowedPath('docs/guide/kits.md'), false);
});

test('fault tolerance & isolation: broken kit files never affect non-kit paths and fail cleanly with --kit', () => {
  const dir = makeTempDir('iris-kits-fault-');
  try {
    const kitsDir = join(dir, 'data/kits');
    mkdirSync(kitsDir, { recursive: true });
    mkdirSync(join(dir, 'data/cards'), { recursive: true });
    mkdirSync(join(dir, 'data/lexicon'), { recursive: true });
    writeFileSync(join(kitsDir, 'broken-json.json'), '{ not valid json');
    writeFileSync(join(kitsDir, 'bad-schema.json'), JSON.stringify({ id: 'bad-schema', status: '非法' }));

    // 1. Without --kit: preflightPrompt, preflightForMivo, validateDataDir, build-gallery do NOT read data/kits and stay green
    const rules = extractMjRules();
    const ability = JSON.parse(readFileSync(MIVO_ABILITY_FIXTURE, 'utf8'));
    const p1 = preflightPrompt('a cat --v 9', { rules, rootDir: dir });
    assert.equal(p1.ok, true);
    const p2 = preflightForMivo('a lighthouse at dusk --ar 2:3', { ability, rules, rootDir: dir, cardsIndex: new Map() });
    assert.equal(p2.ok, true);
    assert.equal(p2.exitCode, 0);
    const cardVal = validateDataDir(dir);
    assert.deepEqual(cardVal.errors, []);
    mkdirSync(join(dir, 'upstream'), { recursive: true });
    mkdirSync(join(dir, 'media'), { recursive: true });
    writeFileSync(join(dir, 'upstream/manifest.json'), JSON.stringify({ sources: [] }));
    writeFileSync(join(dir, 'upstream/state.json'), JSON.stringify({ sources: {} }));
    writeFileSync(join(dir, 'media/manifest.json'), JSON.stringify({ schema_version: 1, files: {} }));
    const galleryRes = renderGalleryAndReadme({ rootDir: dir });
    assert.equal(galleryRes.totalCards, 0);
    assert.match(readFileSync(join(dir, 'README.md'), 'utf8'), /docs\/guide\/kits\.md/);

    // 2. With --kit pointing to missing or malformed kit: deterministic exit 1, Chinese error with kit id, valid JSON, no Node stack
    for (const badId of ['missing-kit', 'broken-json', 'bad-schema']) {
      const pfJson = runNode(PREFLIGHT_SCRIPT, [
        '--kit', badId,
        '--kits-dir', kitsDir,
        '--json',
        'a cat --v 9',
      ]);
      assert.equal(pfJson.status, 1, `preflight --kit ${badId} expected exit 1`);
      assert.doesNotMatch(pfJson.stderr, /at\s+\S+\s+\(/, 'must not leak Node stack trace');
      const parsed = JSON.parse(pfJson.stdout);
      assert.equal(parsed.ok, false);
      assert.match(parsed.errors.join('\n'), new RegExp(badId));

      const mivoJson = runNode(PREFLIGHT_SCRIPT, [
        '--target', 'mivo',
        '--ability', MIVO_ABILITY_FIXTURE,
        '--kit', badId,
        '--kits-dir', kitsDir,
        '--json',
        'a cat --ar 3:4',
      ]);
      assert.equal(mivoJson.status, 1, `preflight --target mivo --kit ${badId} expected exit 1`);
      assert.doesNotMatch(mivoJson.stderr, /at\s+\S+\s+\(/);
      const parsedMivo = JSON.parse(mivoJson.stdout);
      assert.equal(parsedMivo.ok, false);
      assert.equal(parsedMivo.mivo_call, null);
      assert.match(parsedMivo.errors.join('\n'), new RegExp(badId));

      const qJson = runNode(QUERY_SCRIPT, [
        '--kit', badId,
        '--kits-dir', kitsDir,
        '--json',
      ]);
      assert.equal(qJson.status, 1, `query --kit ${badId} expected exit 1`);
      assert.doesNotMatch(qJson.stderr, /at\s+\S+\s+\(/);
      const parsedQ = JSON.parse(qJson.stdout);
      assert.equal(parsedQ.ok, false);
      assert.match(parsedQ.errors.join('\n'), new RegExp(badId));
    }

    // 3. kits.mjs validate remains strict on broken directory
    const strictVal = validateKitsDir(kitsDir, { rootDir: ROOT_DIR });
    assert.equal(strictVal.ok, false);
    assert.match(strictVal.errors.join('\n'), /broken-json/);
    assert.match(strictVal.errors.join('\n'), /bad-schema/);

    // 4. Missing --kit value on CLI gives clean error & parseable JSON
    const missingVal = runNode(PREFLIGHT_SCRIPT, ['--json', '--kit']);
    assert.equal(missingVal.status, 1);
    const missingValJson = JSON.parse(missingVal.stdout);
    assert.equal(missingValJson.ok, false);
    assert.match(missingValJson.errors.join('\n'), /--kit/);

    // 5. Repo data/kits/ (0, 1 or more valid kits) passes validate cleanly
    const repoVal = validateKitsDir(KITS_DIR, { rootDir: ROOT_DIR });
    assert.equal(repoVal.ok, true, `repo data/kits/ invalid: ${repoVal.errors.join('\n')}`);
    assert.equal(repoVal.kitsCount, countJsonFiles(KITS_DIR));

    // 6. loadKitSafe and queryKitRecipe never throw
    assert.equal(loadKitSafe('broken-json', { kitsDir }).ok, false);
    assert.equal(queryKitRecipe('broken-json', { kitsDir }).ok, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('kits dir with one valid kit: validate ok and kitsCount equals .json file count', () => {
  const dir = makeTempDir('iris-kits-one-');
  try {
    const kitsDir = join(dir, 'data/kits');
    mkdirSync(kitsDir, { recursive: true });
    writeFileSync(join(kitsDir, '.gitkeep'), '');
    cpSync(DEMO_KIT_PATH, join(kitsDir, 'demo-editorial.json'));

    const val = validateKitsDir(kitsDir, { rootDir: ROOT_DIR });
    assert.equal(val.ok, true, `one-kit dir invalid: ${val.errors.join('\n')}`);
    assert.equal(val.kitsCount, countJsonFiles(kitsDir));
    assert.equal(val.kitsCount, 1);

    const cli = runNode(KITS_SCRIPT, ['validate', '--dir', kitsDir]);
    assert.equal(cli.status, 0, `kits.mjs validate failed: ${cli.stderr}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('pre-review regressions: strict loadKitSafe, strict channel/version matching, empty CLI args, Object.hasOwn, and validate params/links', () => {
  const dir = makeTempDir('iris-kits-reg-');
  try {
    const kitsDir = join(dir, 'data/kits');
    mkdirSync(kitsDir, { recursive: true });

    // P1-1: partial kit (missing required fields, 0:0 ar, duplicate sref, object params) rejected by query, preflight, intake
    writeFileSync(
      join(kitsDir, 'partial-kit.json'),
      JSON.stringify({
        id: 'partial-kit',
        status: '草稿',
        channels: {
          'mivo-8.2': {
            sref: [{ code: '3912808766', weight: 2 }, { code: '3912808766', weight: 2 }],
            params: { sw: 250 },
          },
        },
        uses: { 首屏: { ar: '0:0', template: 12345 } },
        template: 'ok',
      }),
    );
    writeFileSync(
      join(kitsDir, 'bad-types.json'),
      JSON.stringify({
        ...readDemoKit(),
        id: 'bad-types',
        schema_version: 999,
        name: 123,
        project: ['x'],
        examples: 'https://evil.com/x.jpg',
      }),
    );
    writeFileSync(
      join(kitsDir, 'malformed-kit.json'),
      JSON.stringify({
        ...readDemoKit(),
        id: 'malformed-kit',
        channels: { 'mivo-99': { sref: [{ code: '3912808766' }], params: 42 } },
        uses: { 首屏: { ar: '0:0' } },
      }),
    );

    for (const badId of ['partial-kit', 'bad-types', 'malformed-kit']) {
      const q = runNode(QUERY_SCRIPT, ['--kit', badId, '--kits-dir', kitsDir, '--use', '首屏', '--json']);
      assert.equal(q.status, 1, `query should reject ${badId}`);
      assert.equal(JSON.parse(q.stdout).ok, false);

      const pf = runNode(PREFLIGHT_SCRIPT, [
        '--kit', badId, '--kits-dir', kitsDir, '--json', 'a cat --sref 3912808766::2 --ar 16:9 --v 8.2',
      ]);
      assert.equal(pf.status, 1, `preflight should reject ${badId}`);
      assert.equal(JSON.parse(pf.stdout).ok, false);

      assert.throws(() => createInboxEntry({ prompt: 'a cat --v 9', kit: badId }, { rootDir: dir }));
    }
    assert.equal(existsSync(join(dir, 'inbox')), false, 'malformed kit must not create inbox/');

    // P1-2: explicit mismatched version (--v 9 / --niji 8) and --submit web mode never silently borrow mivo-8.2
    const explicitNiji = runNode(PREFLIGHT_SCRIPT, [
      '--kit', DEMO_KIT_PATH,
      '--use', '社媒',
      '--json',
      'a cat --sref 3912808766::2 3914796842::3.5 --ar 3:4 --niji 8',
    ]);
    assert.equal(explicitNiji.status, 1, `explicit --niji 8 must not match mivo-8.2: ${explicitNiji.stdout}`);
    assert.equal(JSON.parse(explicitNiji.stdout).ok, false);

    const submitV9 = runNode(PREFLIGHT_SCRIPT, [
      '--submit',
      '--kit', DEMO_KIT_PATH,
      '--use', '社媒',
      '--json',
      'a cat --sref 3912808766::2 3914796842::3.5 --ar 3:4 --v 9',
    ]);
    assert.equal(submitV9.status, 1, `--submit --v 9 must not match mivo-8.2: ${submitV9.stdout}`);
    assert.equal(JSON.parse(submitV9.stdout).ok, false);

    const multiKit = readDemoKit();
    multiKit.id = 'multi-ch';
    multiKit.channels['mj-web-9'] = {
      sref: [{ code: '3912808766', weight: 2, sref_version: '9' }],
      params: '--sw 200',
    };
    writeFileSync(join(kitsDir, 'multi-ch.json'), JSON.stringify(multiKit, null, 2));

    const submitV82 = runNode(PREFLIGHT_SCRIPT, [
      '--submit',
      '--kit', 'multi-ch',
      '--kits-dir', kitsDir,
      '--use', '首屏',
      '--json',
      'a cat --sref 3912808766::2 3914796842::3.5 --ar 16:9 --v 8.2',
    ]);
    assert.equal(submitV82.status, 1, '--submit --v 8.2 must require mj-web-8.2, not mivo-8.2');
    assert.equal(JSON.parse(submitV82.stdout).ok, false);

    const submitV9Ok = runNode(PREFLIGHT_SCRIPT, [
      '--submit',
      '--kit', 'multi-ch',
      '--kits-dir', kitsDir,
      '--use', '首屏',
      '--json',
      'a cat --sref 3912808766::2 --ar 16:9 --v 9',
    ]);
    assert.equal(submitV9Ok.status, 0, `--submit --v 9 should match mj-web-9: ${submitV9Ok.stdout}`);

    // P2-1: empty string CLI values are rejected cleanly and kits.mjs honors --json on CLI errors
    for (const [script, argv] of [
      [QUERY_SCRIPT, ['--kit', '', '--json']],
      [QUERY_SCRIPT, ['--use', '', '--json']],
      [QUERY_SCRIPT, ['--kit', DEMO_KIT_PATH, '--use', '', '--json']],
      [QUERY_SCRIPT, ['--kit', DEMO_KIT_PATH, '--target', '', '--json']],
      [PREFLIGHT_SCRIPT, ['--kit', '', '--json', 'a cat --v 9']],
      [PREFLIGHT_SCRIPT, ['--kit', DEMO_KIT_PATH, '--use', '', '--json', 'a cat --sref 3912808766::2 3914796842::3.5 --ar 16:9 --v 8.2']],
      [KITS_SCRIPT, ['validate', '--dir', '', '--json']],
      [KITS_SCRIPT, ['validate', '--dir', '--json']],
    ]) {
      const r = runNode(script, argv);
      assert.equal(r.status, 1, `expected exit 1 for ${script} ${JSON.stringify(argv)}, stdout=${r.stdout}`);
      const parsed = JSON.parse(r.stdout);
      assert.equal(parsed.ok, false);
    }

    // P2-2: Object.prototype property names in --use (e.g. toString) are rejected as undefined uses
    const qProto = runNode(QUERY_SCRIPT, ['--kit', DEMO_KIT_PATH, '--use', 'toString', '--target', 'mivo-8.2', '--json']);
    assert.equal(qProto.status, 1);
    assert.match(JSON.parse(qProto.stdout).errors.join('\n'), /未定义用途/);

    const pfProto = runNode(PREFLIGHT_SCRIPT, [
      '--target', 'mivo',
      '--ability', MIVO_ABILITY_FIXTURE,
      '--kit', DEMO_KIT_PATH,
      '--use', 'toString',
      '--json',
      'a cat --sref 3912808766::2 3914796842::3.5 --ar 3:4',
    ]);
    assert.equal(pfProto.status, 1);
    const pfProtoErr = JSON.parse(pfProto.stdout).errors.join('\n');
    assert.match(pfProtoErr, /未定义用途/);
    assert.doesNotMatch(pfProtoErr, /undefined/);

    // P2-3: validateKitObject blocks --r/--repeat, conflicts, permutations in channel params, and punctuated external links in notes
    const tricky = readDemoKit();
    tricky.id = 'tricky-kit';
    tricky.channels['mivo-8.2'].params = '--r 4 --fast --relax';
    tricky.examples.good = [{ ref: 'mine-2026-12-15-fixture-a1b2c3d4', note: '见 example.com/img.png，效果好' }];
    tricky.examples.bad = [{ ref: '9cf452c3-4d61-4bab-872e-45dfa9ebda72', note: '![pic](cdn.example.com/bad.jpg)' }];
    const trickyRes = validateKitObject(tricky, { expectedId: 'tricky-kit' });
    assert.equal(trickyRes.ok, false);
    const joined = trickyRes.errors.join('\n');
    assert.match(joined, /--r/);
    assert.match(joined, /互斥参数/);
    assert.match(joined, /example\.com\/img\.png/);
    assert.match(joined, /cdn\.example\.com\/bad\.jpg/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('review regressions: strict channel+version on draft preflight, default 1:1 ar without --use, and kit_channel output', () => {
  const dir = makeTempDir('iris-kits-p2-');
  try {
    const kitsDir = join(dir, 'data/kits');
    mkdirSync(kitsDir, { recursive: true });

    // Multi-channel kit with both mivo-8.2 and mj-web-9
    const multiKit = readDemoKit();
    multiKit.id = 'multi-ch';
    multiKit.channels['mj-web-9'] = {
      sref: [{ code: '3912808766', weight: 2, sref_version: '9' }],
      params: '--sw 200',
    };
    writeFileSync(join(kitsDir, 'multi-ch.json'), JSON.stringify(multiKit, null, 2));

    // Kit that explicitly allows 1:1
    const squareKit = readDemoKit();
    squareKit.id = 'square-ok';
    squareKit.channels['mj-web-9'] = {
      sref: [{ code: '3912808766', weight: 2, sref_version: '9' }],
      params: '--sw 200',
    };
    squareKit.uses['方图'] = { ar: '1:1', note: '方形配图' };
    writeFileSync(join(kitsDir, 'square-ok.json'), JSON.stringify(squareKit, null, 2));

    // Repro A: demo-editorial (mivo-8.2 only) + web draft without --v (defaults to V9 -> expects mj-web-9) -> exit 1
    const reproA = runNode(PREFLIGHT_SCRIPT, [
      '--json',
      '--kit', DEMO_KIT_PATH,
      '--use', '社媒',
      'a cat --sref 3912808766::2 3914796842::3.5 --ar 3:4 --thinking',
    ]);
    assert.equal(reproA.status, 1, `Repro A must exit 1, stdout=${reproA.stdout}`);
    const reproAJson = JSON.parse(reproA.stdout);
    assert.equal(reproAJson.ok, false);
    assert.equal(reproAJson.kit, 'demo-editorial');
    assert.equal(reproAJson.kit_channel, null);
    assert.match(reproAJson.errors.join('\n'), /未配置通道「mj-web-9」/);
    assert.match(reproAJson.errors.join('\n'), /mivo-8\.2/);

    // Repro B: multi-ch (mivo-8.2 + mj-web-9) + web draft with --v 8.2 using mivo-8.2 codes -> must NOT borrow mivo-8.2
    const reproB = runNode(PREFLIGHT_SCRIPT, [
      '--json',
      '--kit', 'multi-ch',
      '--kits-dir', kitsDir,
      '--use', '首屏',
      'a cat --sref 3912808766::2 3914796842::3.5 --ar 16:9 --v 8.2',
    ]);
    assert.equal(reproB.status, 1, `Repro B must exit 1, stdout=${reproB.stdout}`);
    const reproBJson = JSON.parse(reproB.stdout);
    assert.equal(reproBJson.ok, false);
    assert.equal(reproBJson.kit, 'multi-ch');
    assert.equal(reproBJson.kit_channel, null);
    assert.match(reproBJson.errors.join('\n'), /未配置通道「mj-web-8\.2」/);
    assert.match(reproBJson.errors.join('\n'), /mivo-8\.2/);
    assert.match(reproBJson.errors.join('\n'), /mj-web-9/);

    // Control: multi-ch + web draft --v 9 + mj-web-9 sref -> exit 0 with kit_channel=mj-web-9
    const ctrlWebV9 = runNode(PREFLIGHT_SCRIPT, [
      '--json',
      '--kit', 'multi-ch',
      '--kits-dir', kitsDir,
      '--use', '首屏',
      'a cat --sref 3912808766::2 --ar 16:9 --v 9',
    ]);
    assert.equal(ctrlWebV9.status, 0, `Control web --v 9 must exit 0, stdout=${ctrlWebV9.stdout}`);
    const ctrlWebV9Json = JSON.parse(ctrlWebV9.stdout);
    assert.equal(ctrlWebV9Json.ok, true);
    assert.equal(ctrlWebV9Json.kit, 'multi-ch');
    assert.equal(ctrlWebV9Json.kit_channel, 'mj-web-9');

    // Control: multi-ch + web draft omitting --v (default V9 -> mj-web-9) -> exit 0
    const ctrlWebDefault = runNode(PREFLIGHT_SCRIPT, [
      '--json',
      '--kit', 'multi-ch',
      '--kits-dir', kitsDir,
      '--use', '社媒',
      'a cat --sref 3912808766::2 --ar 3:4',
    ]);
    assert.equal(ctrlWebDefault.status, 0, `Control web default V9 must exit 0, stdout=${ctrlWebDefault.stdout}`);
    const ctrlWebDefaultJson = JSON.parse(ctrlWebDefault.stdout);
    assert.equal(ctrlWebDefaultJson.ok, true);
    assert.equal(ctrlWebDefaultJson.kit_channel, 'mj-web-9');

    // Non-kit preflight JSON stays unchanged (no kit / kit_channel keys)
    const noKitWeb = JSON.parse(runNode(PREFLIGHT_SCRIPT, ['--json', 'a cat --v 9']).stdout);
    assert.equal(noKitWeb.ok, true);
    assert.equal('kit' in noKitWeb, false);
    assert.equal('kit_channel' in noKitWeb, false);
    const noKitMivo = JSON.parse(
      runNode(PREFLIGHT_SCRIPT, ['--target', 'mivo', '--ability', MIVO_ABILITY_FIXTURE, '--json', 'a cat --ar 2:3']).stdout,
    );
    assert.equal(noKitMivo.ok, true);
    assert.equal('kit' in noKitMivo, false);
    assert.equal('kit_channel' in noKitMivo, false);

    // P2-2: --kit without --use and without --ar checks default 1:1 against allowed uses
    const mivoDefaultArFail = runNode(PREFLIGHT_SCRIPT, [
      '--json',
      '--target', 'mivo',
      '--ability', MIVO_ABILITY_FIXTURE,
      '--kit', DEMO_KIT_PATH,
      'a cat --sref 3912808766::2 3914796842::3.5 --sw 250 --s 200',
    ]);
    assert.equal(mivoDefaultArFail.status, 1, `Mivo without --use/--ar must reject default 1:1, stdout=${mivoDefaultArFail.stdout}`);
    const mivoDefaultArJson = JSON.parse(mivoDefaultArFail.stdout);
    assert.equal(mivoDefaultArJson.ok, false);
    assert.equal(mivoDefaultArJson.mivo_call, null);
    assert.equal(mivoDefaultArJson.kit_channel, 'mivo-8.2');
    assert.match(mivoDefaultArJson.errors.join('\n'), /未写 --ar（默认 1:1）/);

    const webDefaultArFail = runNode(PREFLIGHT_SCRIPT, [
      '--json',
      '--kit', 'multi-ch',
      '--kits-dir', kitsDir,
      'a cat --sref 3912808766::2 --v 9',
    ]);
    assert.equal(webDefaultArFail.status, 1, `Web without --use/--ar must reject default 1:1, stdout=${webDefaultArFail.stdout}`);
    const webDefaultArJson = JSON.parse(webDefaultArFail.stdout);
    assert.equal(webDefaultArJson.ok, false);
    assert.equal(webDefaultArJson.kit_channel, 'mj-web-9');
    assert.match(webDefaultArJson.errors.join('\n'), /未写 --ar（默认 1:1）/);

    // Positive control: kit allowing 1:1 passes when --use and --ar are omitted (both Mivo & web)
    const mivoSquareOk = runNode(PREFLIGHT_SCRIPT, [
      '--json',
      '--target', 'mivo',
      '--ability', MIVO_ABILITY_FIXTURE,
      '--kit', 'square-ok',
      '--kits-dir', kitsDir,
      'a cat --sref 3912808766::2 3914796842::3.5 --sw 250 --s 200',
    ]);
    assert.equal(mivoSquareOk.status, 0, `square-ok Mivo default 1:1 should pass, stdout=${mivoSquareOk.stdout}`);
    assert.equal(JSON.parse(mivoSquareOk.stdout).kit_channel, 'mivo-8.2');

    const webSquareOk = runNode(PREFLIGHT_SCRIPT, [
      '--json',
      '--kit', 'square-ok',
      '--kits-dir', kitsDir,
      'a cat --sref 3912808766::2 --v 9',
    ]);
    assert.equal(webSquareOk.status, 0, `square-ok web default 1:1 should pass, stdout=${webSquareOk.stdout}`);
    assert.equal(JSON.parse(webSquareOk.stdout).kit_channel, 'mj-web-9');

    // Also with --use 社媒 and omitted --ar -> error states 未写 --ar（默认 1:1）
    const useOmitAr = runNode(PREFLIGHT_SCRIPT, [
      '--json',
      '--kit', 'multi-ch',
      '--kits-dir', kitsDir,
      '--use', '社媒',
      'a cat --sref 3912808766::2 --v 9',
    ]);
    assert.equal(useOmitAr.status, 1);
    assert.match(JSON.parse(useOmitAr.stdout).errors.join('\n'), /未写 --ar（默认 1:1）/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
