import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  detectModelVersion, extractMjRules, extractParamsFromPrompt,
  isAllowedAssetUrl, isBlockedMjHost, writeJsonl,
} from '../scripts/lib/common.mjs';
import { validateManifestObject } from '../scripts/validate-manifest.mjs';
import { validateCardRecord, validateDataDir } from '../scripts/validate-cards.mjs';
import { checkNoMjViolations } from '../scripts/check-no-mj.mjs';
import { checkReadmeAndMedia } from '../scripts/check-readme.mjs';
import { preflightPrompt } from '../scripts/preflight.mjs';
import { queryResources } from '../scripts/query.mjs';
import { createInboxEntry } from '../scripts/intake.mjs';
import { renderGalleryAndReadme } from '../scripts/build-gallery.mjs';
import { fetchOfficialDocsSnapshot, htmlToPlainText } from '../scripts/fetch-official-docs.mjs';
import { syncUpstreams } from '../scripts/sync-upstream.mjs';
import { collectInboxes } from '../scripts/precheck.mjs';

function makeTempDir() {
  return mkdtempSync(join(tmpdir(), 'iris-test-'));
}

test('common: MJ host blocklist and asset URL allowlist', () => {
  assert.equal(isBlockedMjHost('https://www.midjourney.com/jobs/abc'), true);
  assert.equal(isBlockedMjHost('https://cdn.midjourney.com/123/0_0.png'), true);
  assert.equal(isBlockedMjHost('https://s.mj.run/xyz'), true);
  assert.equal(isBlockedMjHost('https://docs.midjourney.com/hc/api/v2/en-us/articles.json', { allowDocs: true }), false);
  assert.equal(isBlockedMjHost('https://docs.midjourney.com/hc/api/v2/en-us/articles.json', { allowDocs: false }), true);

  const fakeManifest = {
    sources: [{ image_hosts: ['pub-example.r2.dev'] }],
  };
  assert.equal(isAllowedAssetUrl('https://raw.githubusercontent.com/a/b/main/x.jpg', fakeManifest), true);
  assert.equal(isAllowedAssetUrl('https://pub-example.r2.dev/a.jpg', fakeManifest), true);
  assert.equal(isAllowedAssetUrl('https://cdn.midjourney.com/a.jpg', fakeManifest), false);
  assert.equal(isAllowedAssetUrl('https://evil.example.com/a.jpg', fakeManifest), false);

  assert.deepEqual(extractParamsFromPrompt('neon samurai --ar 16:9 --v 9'), {
    body: 'neon samurai',
    params: '--ar 16:9 --v 9',
  });
  assert.equal(detectModelVersion('foo --v 9 --thinking'), 'v9');
  assert.equal(detectModelVersion('foo --motion low --bs 2'), 'video-v1');
  assert.equal(detectModelVersion('foo --niji 8'), 'niji8');
});

test('validate-manifest: accepts valid manifest and rejects policy violations', () => {
  const valid = {
    sources: [{
      id: 'demo-src',
      repo: 'owner/repo',
      include: ['data/**'],
      sync: 'once',
      pinned_sha: 'a'.repeat(40),
      license: null,
      private_only: true,
      kind: 'sref',
      image_hosts: ['pub-ok.r2.dev'],
      preview_quota: 10,
      notes: 'ok',
    }],
  };
  assert.deepEqual(validateManifestObject(valid), []);

  const bad = {
    sources: [{
      id: 'BAD_ID',
      repo: 'invalidrepo',
      include: [],
      sync: 'once',
      license: null,
      private_only: false,
      kind: 'bogus',
      image_hosts: ['cdn.midjourney.com'],
      preview_quota: -1,
      notes: '',
    }],
  };
  const errs = validateManifestObject(bad);
  assert.ok(errs.length >= 6, `expected >=6 errors, got ${errs.length}`);
  assert.ok(errs.some((e) => e.includes('pinned_sha')));
  assert.ok(errs.some((e) => e.includes('private_only')));
  assert.ok(errs.some((e) => e.includes('MJ 域名')));
});

test('validate-cards: checks schema, preview existence, and duplicate ids', () => {
  const tmp = makeTempDir();
  try {
    mkdirSync(join(tmp, 'media/styles'), { recursive: true });
    writeFileSync(join(tmp, 'media/styles/a.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    const goodCard = {
      id: 'card-1',
      type: 'sref',
      text: 'cyberpunk portrait',
      params: '--sref 123 --v 9',
      model_version: 'v9',
      tags_zh: ['赛博朋克', '人像'],
      tags_en: ['cyberpunk', 'portrait'],
      use_cases: ['头像'],
      source: { repo: 'o/r', path: 'a.json', sha: 'a'.repeat(40), url: 'https://github.com/o/r', license: 'MIT' },
      preview: 'media/styles/a.jpg',
      preview_note: 'V9 样图',
      verified_at: '2026-12-14',
    };
    assert.deepEqual(validateCardRecord(goodCard, { rootDir: tmp }), []);

    const badCard = { ...goodCard, id: 'card-2', type: 'bad', preview: 'https://example.com/x.jpg', verified_at: 'bad' };
    const errs = validateCardRecord(badCard, { rootDir: tmp });
    assert.ok(errs.length >= 3);

    writeJsonl(join(tmp, 'data/cards/demo.jsonl'), [goodCard, { ...goodCard }]);
    const res = validateDataDir(tmp);
    assert.ok(res.errors.some((e) => e.includes('重复卡')));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('check-no-mj: blocks MJ script requests and MJ media source_url', () => {
  const tmp = makeTempDir();
  try {
    mkdirSync(join(tmp, 'upstream'), { recursive: true });
    mkdirSync(join(tmp, 'scripts'), { recursive: true });
    mkdirSync(join(tmp, 'media/styles'), { recursive: true });
    writeFileSync(join(tmp, 'upstream/manifest.json'), JSON.stringify({ sources: [] }));
    writeFileSync(join(tmp, 'scripts/ok.mjs'), 'const u = "https://docs.midjourney.com/hc/api/v2/en-us/articles.json";\n');
    writeFileSync(join(tmp, 'media/styles/ok.jpg'), Buffer.from('jpg'));
    writeFileSync(join(tmp, 'media/manifest.json'), JSON.stringify({
      files: { 'media/styles/ok.jpg': { source_url: 'https://raw.githubusercontent.com/a/b/main/ok.jpg' } },
    }));
    assert.deepEqual(checkNoMjViolations(tmp).errors, []);

    // Inject forbidden script fetch & MJ media source_url
    writeFileSync(join(tmp, 'scripts/bad.mjs'), 'fetch("https://cdn.midjourney.com/abc/0_0.png");\n');
    writeFileSync(join(tmp, 'media/manifest.json'), JSON.stringify({
      files: { 'media/styles/ok.jpg': { source_url: 'https://cdn.midjourney.com/abc/0_0.png' } },
    }));
    const res = checkNoMjViolations(tmp);
    assert.ok(res.errors.some((e) => e.includes('bad.mjs')));
    assert.ok(res.errors.some((e) => e.includes('media/manifest.json')));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('preflight: reads mj-rules from 00-overview.md and validates V9 & Video prompts', () => {
  const rules = extractMjRules();
  assert.equal(rules.default_version, '9');

  const okV9 = preflightPrompt('cyberpunk portrait in neon rain --sref 123 --v 9', { rules });
  assert.equal(okV9.ok, true);
  assert.equal(okV9.version, 'V9');

  const badCref = preflightPrompt('portrait of a pilot --cref https://example.com/a.jpg --v 9', { rules });
  assert.equal(badCref.ok, false);
  assert.ok(badCref.errors.some((e) => e.includes('--cref')));

  const badTurbo = preflightPrompt('sunset over lake --turbo --v 9', { rules });
  assert.equal(badTurbo.ok, false);
  assert.ok(badTurbo.errors.some((e) => e.includes('--turbo')));

  const badWeight = preflightPrompt('cyberpunk::2 rain::1 --v 9', { rules });
  assert.equal(badWeight.ok, false);
  assert.ok(badWeight.errors.some((e) => e.includes('::')));

  const badConflict = preflightPrompt('anime girl --v 9 --niji 8', { rules });
  assert.equal(badConflict.ok, false);

  const badHdAr = preflightPrompt('wide panorama --hd --ar 10:1', { rules });
  assert.equal(badHdAr.ok, false);

  const okVideo = preflightPrompt('slow dolly in through fog --motion low --bs 2 --raw', { video: true, rules });
  assert.equal(okVideo.ok, true);

  const badVideo = preflightPrompt('slow dolly in --motion low --ar 16:9', { video: true, rules });
  assert.equal(badVideo.ok, false);
  assert.ok(badVideo.errors.some((e) => e.includes('--ar')));
});

test('query: supports Chinese synonym search, type filter, and keyframe lookup', () => {
  const tmp = makeTempDir();
  try {
    writeJsonl(join(tmp, 'data/cards/demo.jsonl'), [
      {
        id: 'sref-cyber-1',
        title: 'Neon Cyber Portrait',
        type: 'sref',
        text: 'cyberpunk neon portrait cool cyan lighting',
        params: '--sref 999888',
        model_version: 'v8',
        tags_zh: ['赛博科幻', '人像'],
        tags_en: ['cyberpunk', 'portrait', 'neon'],
        use_cases: ['人像'],
        source: { repo: 'o/r', path: 'a', sha: 'a'.repeat(40), url: 'https://github.com/o/r', license: 'MIT' },
        preview: null,
        preview_note: null,
        verified_at: '2026-12-14',
      },
      {
        id: 'kf-trans-1',
        title: '四季轮回转场',
        title_zh: '四季轮回转场',
        type: 'keyframe',
        text: '首帧春日花开，镜头推拉转场至冬日落雪',
        params: '--end <url> --motion low',
        model_version: 'video-v1',
        tags_zh: ['转场', '首尾帧'],
        tags_en: ['keyframe', 'transition'],
        use_cases: ['首尾帧转场'],
        source: { repo: 'o/r', path: 'b', sha: 'a'.repeat(40), url: 'https://github.com/o/r', license: 'MIT' },
        preview: null,
        preview_note: null,
        verified_at: '2026-12-14',
      },
    ]);

    const r1 = queryResources('赛博朋克 人像', { type: 'sref', rootDir: tmp });
    assert.equal(r1.total_matched, 1);
    assert.equal(r1.results[0].id, 'sref-cyber-1');

    const r2 = queryResources('转场', { type: 'keyframe', rootDir: tmp });
    assert.equal(r2.total_matched, 1);
    assert.equal(r2.results[0].id, 'kf-trans-1');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('intake & precheck.collectInboxes: records local entry and detects pending inbox', () => {
  const tmp = makeTempDir();
  try {
    const sampleImg = join(tmp, 'sample.jpg');
    writeFileSync(sampleImg, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    const res = createInboxEntry({
      prompt: 'rainy neon alley --sref 123 --v 9',
      imagePath: sampleImg,
      rating: 5,
      note: '实测满意',
      tags: ['赛博朋克', 'neon'],
      device: 'testmac',
    }, { rootDir: tmp });

    assert.ok(existsSync(res.entryPath));
    assert.ok(existsSync(join(res.entryDir, 'output.jpg')));
    const saved = JSON.parse(readFileSync(res.entryPath, 'utf8'));
    assert.equal(saved.model_version, 'v9');
    assert.equal(saved.params, '--sref 123 --v 9');

    const inbox = collectInboxes({ rootDir: tmp, skipRemote: true });
    assert.equal(inbox.pending.length, 1);
    assert.equal(inbox.pending[0], res.folderName);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('build-gallery & check-readme: renders 6-section README and validates image links', () => {
  const tmp = makeTempDir();
  try {
    mkdirSync(join(tmp, 'upstream'), { recursive: true });
    mkdirSync(join(tmp, 'media/styles'), { recursive: true });
    mkdirSync(join(tmp, 'media/frames'), { recursive: true });
    writeFileSync(join(tmp, 'upstream/manifest.json'), JSON.stringify({
      sources: [{ id: 's1', repo: 'o/r', sync: 'daily' }],
    }));
    writeFileSync(join(tmp, 'media/styles/v9-1.jpg'), Buffer.from('fakejpg'));
    writeFileSync(join(tmp, 'media/frames/split-1.jpg'), Buffer.from('fakejpg'));
    writeFileSync(join(tmp, 'media/manifest.json'), JSON.stringify({
      files: {
        'media/styles/v9-1.jpg': { source_url: 'https://raw.githubusercontent.com/o/r/main/a.jpg', bytes: 7 },
        'media/frames/split-1.jpg': { source_url: 'https://raw.githubusercontent.com/o/r/main/b.mp4', bytes: 7 },
      },
    }));
    writeJsonl(join(tmp, 'data/cards/demo.jsonl'), [
      {
        id: 'nereo-1',
        title: 'V9 Demo',
        type: 'prompt',
        text: 'portrait in warm light',
        params: '--v 9',
        model_version: 'v9',
        tags_zh: ['V9原生'],
        tags_en: ['v9'],
        use_cases: ['人像'],
        source: { repo: 'o/r', path: 'c.json', sha: 'a'.repeat(40), url: 'https://github.com/o/r', license: 'MIT' },
        preview: 'media/styles/v9-1.jpg',
        preview_note: 'V9 样图',
        verified_at: '2026-12-14',
      },
      {
        id: 'split-dispatch',
        title: 'Split Video Demo',
        type: 'video_prompt',
        text: 'camera pans slowly',
        params: '--motion low',
        model_version: 'video-v1',
        tags_zh: ['视频'],
        tags_en: ['video'],
        use_cases: ['视频'],
        source: { repo: 'o/r', path: 'v.md', sha: 'a'.repeat(40), url: 'https://github.com/o/r', license: null },
        preview: 'media/frames/split-1.jpg',
        preview_note: '三帧横拼图',
        verified_at: '2026-12-14',
      },
    ]);

    const stats = renderGalleryAndReadme({ rootDir: tmp });
    assert.equal(stats.v9Count, 1);
    assert.equal(stats.videoFrameCount, 1);
    const check = checkReadmeAndMedia(tmp);
    assert.deepEqual(check.errors, []);

    // Exceed 150 KB per-file limit
    writeFileSync(join(tmp, 'media/styles/huge.jpg'), Buffer.alloc(160 * 1024));
    const checkBig = checkReadmeAndMedia(tmp);
    assert.ok(checkBig.errors.some((e) => e.includes('150 KB')));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('fetch-official-docs & sync-upstream: offline html cleanup, daily rate limit, dry-run', async () => {
  const cleaned = htmlToPlainText('<h2>V9</h2><img src="https://cdn.midjourney.com/x.png"><p>Hello &amp; world</p>');
  assert.ok(cleaned.includes('## V9'));
  assert.ok(cleaned.includes('Hello & world'));
  assert.ok(!cleaned.includes('cdn.midjourney.com'));

  const tmp = makeTempDir();
  try {
    mkdirSync(join(tmp, 'docs/official'), { recursive: true });
    writeFileSync(join(tmp, 'docs/official/snapshot.json'), JSON.stringify({
      fetched_at: new Date().toISOString(),
      overall_sha256: 'abc123',
      articles: [],
    }));
    const snapRes = fetchOfficialDocsSnapshot({ rootDir: tmp, force: false });
    assert.equal(snapRes.skipped, true);
    assert.equal(snapRes.changed, false);

    mkdirSync(join(tmp, 'upstream'), { recursive: true });
    writeFileSync(join(tmp, 'upstream/manifest.json'), JSON.stringify({ sources: [] }));
    const syncRes = await syncUpstreams({ rootDir: tmp, dryRun: true });
    assert.deepEqual(syncRes.errors, []);
    assert.deepEqual(syncRes.summary, []);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
