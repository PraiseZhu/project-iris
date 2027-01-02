import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  ROOT_DIR, assertSafeCurlArgs, buildGitAuthEnv, clearIrisAppTokenCache, curlDownload, curlText,
  detectModelVersion, downloadFileSafeAsync, extractMjRules,
  extractParamsFromPrompt, fetchTextSafeAsync, getIrisAppToken,
  isAllowedAssetUrl, isAllowedOfficialDocsUrl, isBlockedMjHost, isMediaManifestFile, isPreviewQueueFile,
  loadAllCards, loadAllLexicon, loadMediaManifest, loadPreviewQueue,
  matchIncludeGlob, sha256File, sha256Text, walkFiles, writeJsonl, writeMediaManifest, writePreviewQueue,
} from '../scripts/lib/common.mjs';
import { validateManifestObject } from '../scripts/validate-manifest.mjs';
import {
  hasConcatenatedSourcePath, validateCardRecord, validateDataDir, validateLexiconRecord,
} from '../scripts/validate-cards.mjs';
import { checkNoMjViolations, scanScriptContentForMjViolations } from '../scripts/check-no-mj.mjs';
import { checkReadmeAndMedia } from '../scripts/check-readme.mjs';
import {
  buildCardsSrefIndex, hasPermutationSyntax, preflightForMivo, preflightPrompt,
} from '../scripts/preflight.mjs';
import { parseTarget, queryResources } from '../scripts/query.mjs';
import { createInboxEntry } from '../scripts/intake.mjs';
import {
  buildGallery, findPendingGalleryItems, renderGalleryAndReadme,
  verifyCardsAndGallerySync, verifyGalleryConsistency,
} from '../scripts/build-gallery.mjs';
import { fetchOfficialDocsSnapshot, htmlToPlainText } from '../scripts/fetch-official-docs.mjs';
import { parseJokerfree, parseNereo, syncUpstreams } from '../scripts/sync-upstream.mjs';
import {
  buildDirManifest, buildRemoteSafeRmCommand, checkDailyUpstreamChanges, classifySshFailure,
  collectInboxes, computeManifestDigest, isCompleteInboxItem, isMechanicalAllowedPath,
  pushWithAppToken, runPrecheck, verifyMechanicalPushSafe,
} from '../scripts/precheck.mjs';

function makeTempDir() {
  return mkdtempSync(join(tmpdir(), 'iris-test-'));
}

function initGitRepoWithBareOrigin(tmp) {
  const bare = join(tmp, 'origin.git');
  const work = join(tmp, 'work');
  mkdirSync(bare, { recursive: true });
  mkdirSync(work, { recursive: true });
  execFileSync('git', ['init', '--bare', bare]);
  execFileSync('git', ['init', '-b', 'main', work]);
  execFileSync('git', ['-C', work, 'config', 'user.name', 'Test']);
  execFileSync('git', ['-C', work, 'config', 'user.email', 'test@example.com']);
  execFileSync('git', ['-C', work, 'remote', 'add', 'origin', bare]);
  mkdirSync(join(work, 'upstream'), { recursive: true });
  mkdirSync(join(work, 'docs/spec'), { recursive: true });
  writeFileSync(join(work, 'README.md'), '# init\n', 'utf8');
  writeFileSync(join(work, 'upstream/state.json'), '{"schema_version":1,"sources":{}}\n', 'utf8');
  writeFileSync(join(work, 'docs/spec/00-overview.md'), readFileSync(join(ROOT_DIR, 'docs/spec/00-overview.md'), 'utf8'), 'utf8');
  execFileSync('git', ['-C', work, 'add', '-A']);
  execFileSync('git', ['-C', work, 'commit', '-m', 'init']);
  execFileSync('git', ['-C', work, 'push', '-u', 'origin', 'main']);
  return { bare, work };
}

test('#1 & #14 preflight: submit mode blocks multi-job syntax; strict version, Unicode ::, and --edit/--tile conflicts', () => {
  const rules = extractMjRules();
  assert.equal(rules.default_version, '9');
  assert.equal(rules.unknown_version_policy, 'error');

  // #1 submit mode rejects --repeat, --r, and {a,b} permutations
  assert.equal(hasPermutationSyntax('a {red, blue} cat'), true);
  assert.equal(hasPermutationSyntax('a {bird {on a pier, on a beach}, dog}'), true);
  assert.equal(hasPermutationSyntax('a {red\\, blue} cat'), false);

  const subRepeat = preflightPrompt('cat --v 9 --repeat 4', { submit: true, rules });
  assert.equal(subRepeat.ok, false);
  assert.ok(subRepeat.errors.some((e) => e.includes('--repeat')));

  const subShortR = preflightPrompt('cat --v 9 --r 2', { submit: true, rules });
  assert.equal(subShortR.ok, false);

  const subPerm = preflightPrompt('a {red, blue} cat --v 9', { submit: true, rules });
  assert.equal(subPerm.ok, false);
  assert.ok(subPerm.errors.some((e) => e.includes('排列组合')));

  const subParamPerm = preflightPrompt('cat --ar {1:1, 16:9} --v 9', { submit: true, rules });
  assert.equal(subParamPerm.ok, false);

  const subSingleOk = preflightPrompt('a lone cat in neon rain --sref 123 --ar 16:9 --v 9', { submit: true, rules });
  assert.equal(subSingleOk.ok, true);

  // Draft hint follows the 2026-12-15 official snapshot: V8.X and V9 Draft both yield 24 images
  const subDraft = preflightPrompt('a cat --v 9 --draft', { submit: true, rules });
  const draftHint = subDraft.warnings.find((w) => w.includes('--draft'));
  assert.ok(draftHint && draftHint.includes('V8.X 与 V9 一次出 24 张'), `draft hint: ${draftHint}`);
  assert.ok(!draftHint.includes('待核实'));

  // Normal non-submit mode still allows valid --r 4
  const normalRepeat = preflightPrompt('cat --v 9 --r 4', { submit: false, rules });
  assert.equal(normalRepeat.ok, true);

  // #14: unknown versions MUST fail (never silently fall back to V9 or Niji 8)
  const v61 = preflightPrompt('cat --v 6.1 --thinking', { rules });
  assert.equal(v61.ok, false);
  assert.ok(v61.errors.some((e) => e.includes('未在规则库中定义')));

  const niji7 = preflightPrompt('cat --niji 7 --hd', { rules });
  assert.equal(niji7.ok, false);
  assert.ok(niji7.errors.some((e) => e.includes('未在规则库中定义')));

  // #14: Chinese / Unicode multi-prompt weights rejected in V9
  const zhWeight = preflightPrompt('风景::2 森林::1 --v 9', { rules });
  assert.equal(zhWeight.ok, false);
  assert.ok(zhWeight.errors.some((e) => e.includes('::')));

  // #14: --edit + --tile conflict rejected
  const editTile = preflightPrompt('cat --v 8.2 --edit --tile', { rules });
  assert.equal(editTile.ok, false);
  assert.ok(editTile.errors.some((e) => e.includes('--tile')));

  for (const direction of ['x', 'y']) {
    for (const version of ['--v 9', '--v 8.2', '--v 7', '--niji 8']) {
      const prompt = `pattern ${version} --tile ${direction}`;
      const result = preflightPrompt(prompt, { rules });
      assert.equal(result.ok, ['--v 9', '--v 8.2'].includes(version), prompt);
      if (!result.ok) assert.match(result.errors.join(' '), /方向值/);
    }
  }
  assert.equal(preflightPrompt('pattern --v 8.2 --tile', { rules }).ok, true);

  // Removed V9 params & video whitelist
  assert.equal(preflightPrompt('portrait --cref https://example.com/a.jpg --v 9', { rules }).ok, false);
  assert.equal(preflightPrompt('slow dolly in --motion low --bs 2', { video: true, rules }).ok, true);
  assert.equal(preflightPrompt('slow dolly in --ar 16:9 --motion low', { video: true, rules }).ok, false);
});

test('#2 redirect safety: blocks redirects to MJ/evil/http/cross-source hosts and bans curl -L in scripts', async () => {
  const fakeManifest = {
    sources: [
      { id: 'src-a', image_hosts: ['pub-a.r2.dev'] },
      { id: 'src-b', image_hosts: ['pub-b.r2.dev'] },
    ],
  };

  assert.equal(isBlockedMjHost('https://cdn.midjourney.com/123/0_0.png'), true);
  assert.equal(isAllowedOfficialDocsUrl('https://docs.midjourney.com/hc/api/v2/en-us/articles.json?page=2&per_page=100'), true);
  // 2026-12-15 上游迁移后的分页路径，仅此一条新路径放行
  assert.equal(isAllowedOfficialDocsUrl('https://docs.midjourney.com/api/v2/help_center/en-us/articles.json?page=2&per_page=100'), true);
  assert.equal(isAllowedOfficialDocsUrl('https://docs.midjourney.com/api/v2/help_center/zh-cn/articles.json'), false);
  assert.equal(isAllowedOfficialDocsUrl('https://docs.midjourney.com/api/v2/help_center/en-us/articles.json/../secret'), false);
  assert.equal(isAllowedOfficialDocsUrl('https://docs.midjourney.com/api/v2/help_center/en-us/articles.json?page=2&token=x'), false);
  assert.equal(isAllowedOfficialDocsUrl('https://docs.midjourney.com/hc/en-us/articles/123'), false);
  assert.equal(isAllowedOfficialDocsUrl('https://evil.example.com/hc/api/v2/en-us/articles.json'), false);

  // Per-source host isolation
  assert.equal(isAllowedAssetUrl('https://pub-a.r2.dev/1.jpg', fakeManifest, { sourceId: 'src-a' }), true);
  assert.equal(isAllowedAssetUrl('https://pub-b.r2.dev/1.jpg', fakeManifest, { sourceId: 'src-a' }), false);

  // Redirect from allowed GitHub URL to blocked MJ CDN MUST throw before second hop
  let hops = 0;
  assert.throws(() => {
    curlText('https://raw.githubusercontent.com/o/r/main/a.txt', {
      manifest: fakeManifest,
      sourceId: 'src-a',
      hopFetcher: (u) => {
        hops += 1;
        assert.equal(u, 'https://raw.githubusercontent.com/o/r/main/a.txt');
        return { status: 302, location: 'https://cdn.midjourney.com/evil.jpg' };
      },
    });
  }, /禁止请求 MJ 站点/);
  assert.equal(hops, 1);

  // Redirect downgrade to HTTP MUST throw
  const tmp = makeTempDir();
  try {
    await assert.rejects(() => downloadFileSafeAsync('https://pub-a.r2.dev/a.jpg', join(tmp, 'a.jpg'), {
      manifest: fakeManifest,
      sourceId: 'src-a',
      hopFetcher: async () => ({ status: 301, location: 'http://pub-a.r2.dev/a.jpg' }),
    }), /不在允许协议/);

    // Docs mode rejects redirect to third-party host
    await assert.rejects(() => fetchTextSafeAsync('https://docs.midjourney.com/hc/api/v2/en-us/articles.json?per_page=100', {
      allowDocs: true,
      hopFetcher: async () => ({ status: 302, location: 'https://evil.example.com/data.json' }),
    }), /官方文档请求仅允许/);

    // Allowed redirect github.com -> raw.githubusercontent.com succeeds
    const okText = curlText('https://github.com/o/r/raw/main/ok.txt', {
      manifest: fakeManifest,
      sourceId: 'src-a',
      hopFetcher: (u, bodyPath) => {
        if (u.startsWith('https://github.com/')) {
          return { status: 302, location: 'https://raw.githubusercontent.com/o/r/main/ok.txt' };
        }
        writeFileSync(bodyPath, 'SAFE_OK', 'utf8');
        return { status: 200, location: null };
      },
    });
    assert.equal(okText, 'SAFE_OK');

    // check-no-mj rejects curl -fsSL in scripts
    mkdirSync(join(tmp, 'scripts'), { recursive: true });
    mkdirSync(join(tmp, 'upstream'), { recursive: true });
    writeFileSync(join(tmp, 'upstream/manifest.json'), JSON.stringify({ sources: [] }));
    writeFileSync(join(tmp, 'scripts/bad-redir.mjs'), "spawnSync('curl', ['-fsSL', url]);\n", 'utf8');
    const badCheck = checkNoMjViolations(tmp);
    assert.ok(badCheck.errors.some((e) => e.includes('自动跳转')));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('#3 token security: memory-only token (no disk cache), env-only git auth, stops GitHub ops on mint failure', async () => {
  const tmp = makeTempDir();
  const prevHome = process.env.HOME;
  try {
    clearIrisAppTokenCache();
    process.env.HOME = tmp;
    let mintCalls = 0;
    const tok1 = getIrisAppToken({
      owner: 'TestOwner',
      repo: 'test-repo',
      spawner: () => {
        mintCalls += 1;
        return {
          status: 0,
          stdout: JSON.stringify({ token: 'ghs_memory_only_123', expiresAt: Date.now() + 3600_000 }),
          stderr: '',
        };
      },
    });
    const tok2 = getIrisAppToken({
      owner: 'TestOwner',
      repo: 'test-repo',
      spawner: () => {
        mintCalls += 1;
        throw new Error('should hit memory cache');
      },
    });
    assert.equal(tok1, 'ghs_memory_only_123');
    assert.equal(tok2, 'ghs_memory_only_123');
    assert.equal(mintCalls, 1);
    assert.equal(existsSync(join(tmp, '.claude/state/iris-praisebuild-token.json')), false);

    // buildGitAuthEnv passes auth ONLY via GIT_CONFIG_* env vars
    const env = buildGitAuthEnv('ghs_memory_only_123', { PATH: '/usr/bin' });
    assert.equal(env.GIT_CONFIG_COUNT, '1');
    assert.equal(env.GIT_CONFIG_KEY_0, 'http.https://github.com/.extraheader');
    assert.ok(env.GIT_CONFIG_VALUE_0.startsWith('AUTHORIZATION: basic '));
    assert.equal(env.GIT_TERMINAL_PROMPT, '0');

    // runPrecheck stops all GitHub operations when token minting fails
    const { work } = initGitRepoWithBareOrigin(tmp);
    mkdirSync(join(work, 'docs/official'), { recursive: true });
    writeFileSync(join(work, 'upstream/manifest.json'), JSON.stringify({
      sources: [{
        id: 'demo-src', repo: 'owner/repo', include: ['a.md'], sync: 'daily',
        license: null, private_only: true, kind: 'prompt', image_hosts: [], preview_quota: 0, notes: 'x',
      }],
    }));
    writeFileSync(join(work, 'docs/official/snapshot.json'), JSON.stringify({
      fetched_at: new Date().toISOString(), overall_sha256: 'abc', articles: [],
    }));
    const preRes = await runPrecheck({
      rootDir: work,
      skipPull: false,
      skipPush: false,
      skipRemoteInbox: true,
      homeDir: tmp,
      localInboxDir: null,
      tokenProvider: () => { throw new Error('SECRET_VAULT_UNAVAILABLE'); },
    });
    assert.equal(preRes.exitCode, 0);
    assert.equal(preRes.report.status, 'WAKE');
    assert.ok(preRes.report.wake_reasons.some((r) => r.includes('已停止全部 GitHub 操作')));
    assert.deepEqual(preRes.report.upstream_changed, []);
  } finally {
    process.env.HOME = prevHome;
    clearIrisAppTokenCache();
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('#4 official docs daily lock: rejects --force, blocks same-day retry after failure and out-of-scope pagination', () => {
  const tmp = makeTempDir();
  try {
    // CLI rejects --force
    const cli = spawnSync(process.execPath, [join(ROOT_DIR, 'scripts/fetch-official-docs.mjs'), '--force'], {
      encoding: 'utf8',
    });
    assert.notEqual(cli.status, 0);
    assert.ok((cli.stderr || '').includes('拒绝 --force'));

    // First attempt fails -> second attempt same day MUST skip without calling fetcher again
    let fetchCalls = 0;
    assert.throws(() => {
      fetchOfficialDocsSnapshot({
        rootDir: tmp,
        nowDate: '2026-12-14',
        fetcher: () => {
          fetchCalls += 1;
          throw new Error('simulated network failure');
        },
      });
    }, /simulated network failure/);
    assert.equal(fetchCalls, 1);

    const retry = fetchOfficialDocsSnapshot({
      rootDir: tmp,
      nowDate: '2026-12-14',
      fetcher: () => {
        fetchCalls += 1;
        return JSON.stringify({ articles: [] });
      },
    });
    assert.equal(retry.skipped, true);
    assert.equal(retry.failed_earlier_today, true);
    assert.equal(fetchCalls, 1);

    // Out-of-scope pagination URL rejected
    const tmp2 = makeTempDir();
    try {
      assert.throws(() => {
        fetchOfficialDocsSnapshot({
          rootDir: tmp2,
          nowDate: '2026-12-15',
          fetcher: () => JSON.stringify({
            articles: [],
            next_page: 'https://evil.example.com/hc/api/v2/en-us/articles.json?page=2',
          }),
        });
      }, /越出白名单范围/);
    } finally {
      rmSync(tmp2, { recursive: true, force: true });
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('#5 third-party license notices: manifest validation requires notice files for licensed sources', () => {
  const tmp = makeTempDir();
  try {
    const manifest = {
      sources: [{
        id: 'rockbenben-lexicon',
        repo: 'rockbenben/img-prompt',
        include: ['src/app/data/prompt/prompt-zh.json'],
        sync: 'daily',
        license: 'MIT',
        private_only: false,
        kind: 'lexicon',
        image_hosts: [],
        preview_quota: 0,
        notes: 'test',
      }],
    };
    const missingErrs = validateManifestObject(manifest, { rootDir: tmp, checkLicenseNotices: true });
    assert.ok(missingErrs.some((e) => e.includes('docs/licenses/notices/rockbenben-lexicon.txt')));

    mkdirSync(join(tmp, 'docs/licenses/notices'), { recursive: true });
    writeFileSync(join(tmp, 'docs/licenses/notices/rockbenben-lexicon.txt'), `MIT License\n${'Copyright (c) 2023 rockbenben '.repeat(8)}\n`);
    assert.deepEqual(validateManifestObject(manifest, { rootDir: tmp, checkLicenseNotices: true }), []);

    // Real repo rockbenben notice exists with MIT copyright
    const realNotice = readFileSync(join(ROOT_DIR, 'docs/licenses/notices/rockbenben-lexicon.txt'), 'utf8');
    assert.ok(realNotice.includes('MIT License') && realNotice.includes('rockbenben'));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('#6 & #8 inbox isolation & integrity: injected homeDir never touches untouched decoy, preserves source on failure, reports SSH auth errors', () => {
  const tmp = makeTempDir();
  try {
    const fakeHome = join(tmp, 'fake-home');
    const decoyHome = join(tmp, 'untouched-real-home');
    const fakeLocalInbox = join(fakeHome, 'AI-Agent/Claude/projects/Project Iris/inbox');
    const decoyInbox = join(decoyHome, 'AI-Agent/Claude/projects/Project Iris/inbox');
    const workRoot = join(tmp, 'work-iris');

    mkdirSync(join(fakeLocalInbox, 'item-from-fake-home'), { recursive: true });
    writeFileSync(
      join(fakeLocalInbox, 'item-from-fake-home/entry.json'),
      JSON.stringify({ schema_version: 1, raw_prompt: 'neon street --v 9', text: 'neon street' }) + '\n',
    );

    mkdirSync(join(decoyInbox, 'precious-real-item'), { recursive: true });
    writeFileSync(join(decoyInbox, 'precious-real-item/entry.json'), '{"precious":true}\n');

    const sampleImg = join(tmp, 'sample.jpg');
    writeFileSync(sampleImg, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    const res = createInboxEntry({
      prompt: 'rainy neon alley --sref 123 --v 9',
      confirmed: true, sourceKind: 'native', channel: 'mj-web', engine: '9', mjJobUrl: 'https://www.midjourney.com/jobs/00000000-0000-0000-0000-000000000001', imagePath: sampleImg,
      rating: 5,
      note: '实测满意',
      tags: ['赛博朋克', 'neon'],
      device: 'testmac',
    }, { rootDir: workRoot });

    const inbox = collectInboxes({
      rootDir: workRoot,
      skipRemote: true,
      homeDir: fakeHome,
    });
    assert.equal(inbox.collected.length, 1);
    assert.equal(inbox.collected[0].item, 'item-from-fake-home');
    assert.ok(inbox.pending.includes(res.folderName));
    assert.ok(inbox.pending.includes('item-from-fake-home'));
    // Untouched decoy sentinel MUST remain intact!
    assert.equal(existsSync(join(decoyInbox, 'precious-real-item/entry.json')), true);
    assert.equal(readFileSync(join(decoyInbox, 'precious-real-item/entry.json'), 'utf8'), '{"precious":true}\n');

    // #8: SSH failure classification and warning propagation
    assert.equal(classifySshFailure('ssh: connect to host m2-air port 22: Operation timed out'), 'offline');
    assert.equal(classifySshFailure('Permission denied (publickey).'), 'auth_error');

    const remoteRes = collectInboxes({
      rootDir: workRoot,
      skipRemote: false,
      homeDir: fakeHome,
      localInboxDir: null,
      remoteHosts: ['offline-mac', 'bad-auth-mac'],
      spawner: (_cmd, args) => {
        const host = args[4];
        if (host === 'offline-mac') return { status: 255, stdout: '', stderr: 'Operation timed out' };
        return { status: 255, stdout: '', stderr: 'Permission denied (publickey).' };
      },
    });
    assert.equal(remoteRes.hosts.find((h) => h.host === 'offline-mac')?.status, 'offline');
    assert.equal(remoteRes.hosts.find((h) => h.host === 'bad-auth-mac')?.status, 'auth_error');
    assert.ok(remoteRes.warnings.some((w) => w.includes('bad-auth-mac') && w.includes('auth_error')));
    assert.ok(!remoteRes.warnings.some((w) => w.includes('offline-mac')));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('#7 & #11 mechanical push guard & unpushed ahead commit recovery', () => {
  const tmp = makeTempDir();
  try {
    const { work } = initGitRepoWithBareOrigin(tmp);

    // #7a: Refuse dirty docs/spec/00-overview.md on main
    writeFileSync(join(work, 'docs/spec/00-overview.md'), '# unapproved spec edit\n', 'utf8');
    const dirtySpec = verifyMechanicalPushSafe(work);
    assert.equal(dirtySpec.ok, false);
    assert.ok(dirtySpec.forbidden.includes('docs/spec/00-overview.md'));
    assert.throws(() => pushWithAppToken(work, 'chore: bad', { token: 'fake-tok' }), /非机械更新路径/);

    // #7b: Refuse non-main branch even with mechanical changes
    execFileSync('git', ['-C', work, 'checkout', '--', 'docs/spec/00-overview.md']);
    execFileSync('git', ['-C', work, 'checkout', '-b', 'feat/spec-update']);
    writeFileSync(join(work, 'README.md'), '# updated\n', 'utf8');
    const wrongBranch = verifyMechanicalPushSafe(work);
    assert.equal(wrongBranch.ok, false);
    assert.ok(wrongBranch.reason.includes('feat/spec-update'));

    // #7c: Refuse committed unpushed docs/spec change on main
    execFileSync('git', ['-C', work, 'checkout', '--', 'README.md']);
    execFileSync('git', ['-C', work, 'checkout', 'main']);
    writeFileSync(join(work, 'docs/spec/00-overview.md'), '# committed spec\n', 'utf8');
    execFileSync('git', ['-C', work, 'add', 'docs/spec/00-overview.md']);
    execFileSync('git', ['-C', work, 'commit', '-m', 'spec commit']);
    const committedSpec = verifyMechanicalPushSafe(work);
    assert.equal(committedSpec.ok, false);
    assert.ok(committedSpec.forbidden.includes('docs/spec/00-overview.md'));

    // Reset back to origin/main and test #11: clean working tree with 1 unpushed mechanical commit -> MUST push!
    execFileSync('git', ['-C', work, 'reset', '--hard', 'origin/main']);
    writeFileSync(join(work, 'upstream/state.json'), '{"schema_version":1,"sources":{"a":{}}}\n', 'utf8');
    execFileSync('git', ['-C', work, 'add', 'upstream/state.json']);
    execFileSync('git', ['-C', work, 'commit', '-m', 'previous failed push commit']);

    const checkAhead = verifyMechanicalPushSafe(work);
    assert.equal(checkAhead.ok, true);
    assert.equal(checkAhead.ahead, 1);
    assert.equal(isMechanicalAllowedPath('docs/spec/00-overview.md'), false);
    assert.equal(isMechanicalAllowedPath('upstream/state.json'), true);

    // Push via pushWithAppToken to local bare remote — verifies ahead commit is published and env auth never hits argv
    const pushRes = pushWithAppToken(work, 'chore: retry push', { token: 'ghs_test_token' });
    assert.equal(pushRes.pushed, true);
    assert.equal(pushRes.ahead, 1);
    const afterAhead = Number(execFileSync('git', ['-C', work, 'rev-list', '--count', 'origin/main..HEAD'], { encoding: 'utf8' }).trim());
    assert.equal(afterAhead, 0);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('#9 glob include matching & truncated compare fallback in checkDailyUpstreamChanges', () => {
  assert.equal(matchIncludeGlob('content/gallery/mj-v9-british-art-photo.md', 'content/gallery/mj-*.md'), true);
  assert.equal(matchIncludeGlob('content/gallery/other.md', 'content/gallery/mj-*.md'), false);
  assert.equal(matchIncludeGlob('content/gallery/sub/mj-a.md', 'content/gallery/mj-*.md'), false);
  assert.equal(matchIncludeGlob('skills/midjourney-realism/references/examples.md', 'skills/midjourney-realism/**'), true);

  const tmp = makeTempDir();
  try {
    mkdirSync(join(tmp, 'upstream'), { recursive: true });
    writeFileSync(join(tmp, 'upstream/manifest.json'), JSON.stringify({
      sources: [
        { id: 'seosoyoung-blog', repo: 'eiaserinnys/seosoyoung-blog', include: ['content/gallery/mj-*.md'], sync: 'daily', default_branch: 'main' },
        { id: 'big-repo', repo: 'o/big', include: ['only-this.md'], sync: 'daily', default_branch: 'main' },
      ],
    }));
    writeFileSync(join(tmp, 'upstream/state.json'), JSON.stringify({
      sources: {
        'seosoyoung-blog': { sha: '1111111111111111111111111111111111111111' },
        'big-repo': { sha: '2222222222222222222222222222222222222222' },
      },
    }));

    const res = checkDailyUpstreamChanges({
      rootDir: tmp,
      apiFetcher: (endpoint) => {
        if (endpoint.includes('seosoyoung-blog/git/ref')) return { object: { sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' } };
        if (endpoint.includes('seosoyoung-blog/compare')) {
          return { files: [{ filename: 'content/gallery/mj-v9-british-art-photo.md' }], total_commits: 1, commits: [{}] };
        }
        if (endpoint.includes('o/big/git/ref')) return { object: { sha: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' } };
        if (endpoint.includes('o/big/compare')) {
          // 300 files = GitHub compare truncation -> must conservatively trigger changed!
          return { files: Array.from({ length: 300 }, (_, i) => ({ filename: `unrelated-${i}.txt` })), total_commits: 5, commits: [{}] };
        }
        throw new Error(`unexpected ${endpoint}`);
      },
    });
    assert.deepEqual(res.errors, []);
    assert.deepEqual(res.changed.map((c) => c.id), ['seosoyoung-blog', 'big-repo']);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('#10 & #18 gallery: re-downloads on source_url/sha change, reports failedBySource, supports multi-image previews & checks coverage', async () => {
  const tmp = makeTempDir();
  try {
    mkdirSync(join(tmp, 'upstream'), { recursive: true });
    mkdirSync(join(tmp, 'data/cards'), { recursive: true });
    mkdirSync(join(tmp, 'media/styles'), { recursive: true });
    writeFileSync(join(tmp, 'upstream/manifest.json'), JSON.stringify({
      sources: [{ id: 's1', repo: 'o/r', sync: 'daily', image_hosts: [] }],
    }));
    writeFileSync(join(tmp, 'media/styles/c1.jpg'), Buffer.from('old-bytes'));
    writeFileSync(join(tmp, 'media/manifest.json'), JSON.stringify({
      files: {
        'media/styles/c1.jpg': {
          source_id: 's1', card_id: 'c1', source_url: 'https://raw.githubusercontent.com/o/r/oldsha/a.jpg',
          source_sha: 'oldsha', bytes: 9, resize_mode: 'width-512',
        },
      },
    }));
    writeFileSync(join(tmp, 'data/preview-queue.json'), JSON.stringify({
      items: [
        { source_id: 's1', source_sha: 'newsha', card_id: 'c1', bucket: 'styles', filename: 'c1.jpg', image_index: 0, source_url: 'https://raw.githubusercontent.com/o/r/newsha/a.jpg', priority: 10 },
        { source_id: 's1', source_sha: 'newsha', card_id: 'c1', bucket: 'styles', filename: 'c1-2.jpg', image_index: 1, source_url: 'https://raw.githubusercontent.com/o/r/newsha/b.jpg', priority: 9 },
        { source_id: 's1', source_sha: 'newsha', card_id: 'c2', bucket: 'styles', filename: 'c2.jpg', image_index: 0, source_url: 'https://raw.githubusercontent.com/o/r/newsha/fail.jpg', priority: 8 },
      ],
    }));
    writeJsonl(join(tmp, 'data/cards/s1.jsonl'), [
      {
        id: 'c1', title: 'Multi Img V9', type: 'prompt', text: 'portrait', params: '--v 9',
        model_version: 'v9', prompt_provenance: 'verbatim',
        tags_zh: ['V9原生'], tags_en: ['v9'], use_cases: ['人像'],
        source: { repo: 'o/r', path: 'a.json', sha: 'a'.repeat(40), url: 'https://github.com/o/r', license: 'MIT' },
        preview: null, preview_note: 'V9 样图', verified_at: '2026-12-14',
      },
      {
        id: 'c2', title: 'Fail Img', type: 'prompt', text: 'portrait 2', params: '--v 9',
        model_version: 'v9', prompt_provenance: 'verbatim',
        tags_zh: ['V9原生'], tags_en: ['v9'], use_cases: ['人像'],
        source: { repo: 'o/r', path: 'a.json', sha: 'a'.repeat(40), url: 'https://github.com/o/r', license: 'MIT' },
        preview: null, preview_note: 'V9 样图', verified_at: '2026-12-14',
      },
    ]);

    const downloadedUrls = [];
    const gal = await buildGallery({
      rootDir: tmp,
      downloader: async (url, dest) => {
        downloadedUrls.push(url);
        if (url.endsWith('fail.jpg')) throw new Error('HTTP 500');
        writeFileSync(dest, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
        return dest;
      },
      compressor: async (_src, out) => {
        writeFileSync(out, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
        return { bytes: 4, width: 512, height: 512, origWidth: 1024 };
      },
    });
    // Must re-download c1.jpg because source_url/sha changed, plus c1-2.jpg, and report c2 failure
    assert.equal(gal.downloaded, 2);
    assert.equal(gal.failed, 1);
    assert.equal(gal.failedBySource.s1, 1);
    assert.ok(downloadedUrls.includes('https://raw.githubusercontent.com/o/r/newsha/a.jpg'));

    // Card c1 must have multi-image previews array of length 2 and appear in styles-v9.md
    const updatedCards = loadAllCards(tmp);
    const c1 = updatedCards.find((x) => x.id === 'c1');
    assert.deepEqual(c1.previews, ['media/styles/c1.jpg', 'media/styles/c1-2.jpg']);
    assert.deepEqual(checkReadmeAndMedia(tmp).errors, []);

    // #54 Only the exact pending image can be absent, and no page may link to it.
    assert.equal(verifyGalleryConsistency(tmp).ok, true);
    const page = join(tmp, 'docs/gallery/styles-v9.md');
    writeFileSync(page, '\n![missing](../../media/styles/c2.jpg)\n', { flag: 'a' });
    assert.ok(verifyGalleryConsistency(tmp).errors.some(e => e.includes('c2.jpg')));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('#15, #16, #17 repo data assertions: zero failing video_prompts, honest V9 provenance, and complete upstream asset import', () => {
  const rules = extractMjRules();
  const cards = loadAllCards(ROOT_DIR);
  const lexicon = loadAllLexicon(ROOT_DIR);

  // #15: validateCardRecord rejects mixed image params on video_prompt, and all repo video_prompt cards pass!
  const badVid = {
    id: 'bad-vid-1', type: 'video_prompt', text: 'camera pan', params: '--ar 16:9 --motion low',
    model_version: 'video-v1', tags_zh: [], tags_en: [], use_cases: [],
    source: { repo: 'o/r', path: 'a.md', sha: 'a'.repeat(40), url: 'https://github.com/o/r', license: null },
    preview: null, verified_at: '2026-12-14',
  };
  assert.ok(validateCardRecord(badVid, { rootDir: ROOT_DIR, checkPreviewExists: false, rules }).some((e) => e.includes('video_prompt')));

  const repoVids = cards.filter((c) => c.type === 'video_prompt');
  assert.ok(repoVids.length > 0);
  for (const c of repoVids) {
    const r = preflightPrompt(`${c.text} ${c.params}`, { video: true, rules });
    assert.equal(r.ok, true, `video_prompt ${c.id} failed video preflight: ${r.errors.join('; ')}`);
  }

  // #16: no fabricated jesse-img-* cards; Seedance docs are not video-v1
  assert.equal(cards.filter((c) => c.id.startsWith('jesse-img-')).length, 0);
  const seedanceCards = cards.filter((c) => /seedance/i.test(`${c.id} ${(c.tags_en || []).join(' ')}`));
  assert.ok(seedanceCards.length > 0);
  assert.equal(seedanceCards.filter((c) => c.model_version === 'video-v1').length, 0);

  // #17: rockbenben prompt-en categories, vigozhao styles-detail & zhTerms, rare-style combo_grammar(7) & prompt_templates(7)
  assert.ok(lexicon.some((e) => e.id.startsWith('rb-') && e.category_en), 'rockbenben prompt-en.json category_en missing');
  assert.ok(lexicon.some((e) => e.id.startsWith('vigo-') && Array.isArray(e.anchors) && e.anchors.length > 0), 'vigozhao styles-detail anchors missing');
  assert.ok(lexicon.some((e) => e.id.startsWith('vigo-zhterm-')), 'vigozhao zhTerms missing');
  assert.equal(cards.filter((c) => c.id.startsWith('rare-grammar-')).length, 7);
  assert.equal(cards.filter((c) => c.id.startsWith('rare-tpl-')).length, 7);
});

test('#20 dry-run proof: non-empty offline fixture parses records and writes zero files before/after', async () => {
  const cleaned = htmlToPlainText('<h2>V9</h2><img src="https://cdn.midjourney.com/x.png"><p>Hello &amp; world</p>');
  assert.ok(cleaned.includes('## V9') && cleaned.includes('Hello & world') && !cleaned.includes('cdn.midjourney.com'));

  const tmp = makeTempDir();
  try {
    mkdirSync(join(tmp, 'upstream'), { recursive: true });
    writeFileSync(join(tmp, 'upstream/manifest.json'), JSON.stringify({
      sources: [{
        id: 'offline-fixture',
        repo: 'demo/offline',
        include: ['fixture.json'],
        sync: 'once',
        pinned_sha: 'a'.repeat(40),
        license: 'MIT',
        private_only: false,
        kind: 'prompt',
        image_hosts: [],
        preview_quota: 0,
        notes: 'offline test fixture',
      }],
    }));

    const beforeFiles = walkFiles(tmp).map((f) => `${f}:${readFileSync(f, 'utf8')}`).sort();
    const res = await syncUpstreams({
      rootDir: tmp,
      dryRun: true,
      shaProvider: () => 'a'.repeat(40),
      parsers: {
        'offline-fixture': async (source, sha, verifiedAt) => ({
          cards: [{
            id: 'fix-1', title: 'Fixture V9', type: 'prompt', text: 'fixture prompt', params: '--v 9',
            model_version: 'v9', prompt_provenance: 'verbatim',
            tags_zh: ['V9原生'], tags_en: ['v9'], use_cases: ['测试'],
            source: { repo: source.repo, path: 'fixture.json', sha, url: 'https://github.com/demo/offline', license: 'MIT' },
            preview: null, preview_note: null, verified_at: verifiedAt,
          }],
          lexicon: [{
            id: 'fix-lex-1', term_zh: '液态金属', term_en: 'liquid chrome',
            category: '材质', tags_zh: ['材质'], tags_en: ['chrome'],
            source: { repo: source.repo, path: 'fixture.json', sha, url: 'https://github.com/demo/offline', license: 'MIT' },
            verified_at: verifiedAt,
          }],
          mediaQueue: [],
        }),
      },
    });
    const afterFiles = walkFiles(tmp).map((f) => `${f}:${readFileSync(f, 'utf8')}`).sort();

    assert.deepEqual(res.errors, []);
    assert.equal(res.summary.length, 1);
    assert.equal(res.summary[0].status, 'dry-run');
    assert.equal(res.summary[0].cards, 1);
    assert.equal(res.summary[0].lexicon, 1);
    assert.deepEqual(afterFiles, beforeFiles);
    assert.equal(existsSync(join(tmp, 'upstream/state.json')), false);
    assert.equal(existsSync(join(tmp, 'data/cards/offline-fixture.jsonl')), false);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('query: bilingual synonym expansion and filters work on offline dataset', () => {
  const tmp = makeTempDir();
  try {
    writeJsonl(join(tmp, 'data/cards/demo.jsonl'), [
      {
        id: 'sref-cyber',
        title: 'Neon Cyberpunk Portrait',
        type: 'sref',
        text: 'cyberpunk neon portrait in rain',
        params: '--sref 999888',
        model_version: 'v9',
        prompt_provenance: 'verbatim',
        tags_zh: ['赛博朋克', '人像'],
        tags_en: ['cyberpunk', 'portrait'],
        use_cases: ['人像'],
        source: { repo: 'o/r', path: 'a.json', sha: 'a'.repeat(40), url: 'https://github.com/o/r', license: 'MIT' },
        preview: 'media/styles/a.jpg',
        verified_at: '2026-12-14',
      },
    ]);
    const res = queryResources('赛博朋克 人像', { type: 'sref', version: 'v9', hasPreview: true, rootDir: tmp });
    assert.equal(res.results.length, 1);
    assert.equal(res.results[0].id, 'sref-cyber');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('#7 & #11 round-2 push guard: blocks rename-to-gallery, edit-then-revert history, merge commits, and ahead-count failure', () => {
  const tmp = makeTempDir();
  try {
    const { work } = initGitRepoWithBareOrigin(tmp);
    mkdirSync(join(work, 'docs/gallery'), { recursive: true });

    // Case A: Rename docs/spec/00-overview.md -> docs/gallery/moved.md (committed) MUST be rejected
    execFileSync('git', ['-C', work, 'mv', 'docs/spec/00-overview.md', 'docs/gallery/moved.md']);
    execFileSync('git', ['-C', work, 'commit', '-m', 'sneaky rename spec to gallery']);
    const renameCheck = verifyMechanicalPushSafe(work);
    assert.equal(renameCheck.ok, false);
    assert.ok(renameCheck.forbidden.includes('docs/spec/00-overview.md'));

    // Case B: Edit docs/spec/00-overview.md in commit 1, revert in commit 2 (empty net diff!) MUST be rejected
    execFileSync('git', ['-C', work, 'reset', '--hard', 'origin/main']);
    const origSpec = readFileSync(join(work, 'docs/spec/00-overview.md'), 'utf8');
    writeFileSync(join(work, 'docs/spec/00-overview.md'), `${origSpec}\n# temp edit\n`, 'utf8');
    execFileSync('git', ['-C', work, 'add', 'docs/spec/00-overview.md']);
    execFileSync('git', ['-C', work, 'commit', '-m', 'commit 1 touches spec']);
    writeFileSync(join(work, 'docs/spec/00-overview.md'), origSpec, 'utf8');
    execFileSync('git', ['-C', work, 'add', 'docs/spec/00-overview.md']);
    execFileSync('git', ['-C', work, 'commit', '-m', 'commit 2 reverts spec']);
    const revertCheck = verifyMechanicalPushSafe(work);
    assert.equal(revertCheck.ok, false);
    assert.ok(revertCheck.forbidden.includes('docs/spec/00-overview.md'));

    // Case C: Unreviewed merge commit MUST be rejected
    execFileSync('git', ['-C', work, 'reset', '--hard', 'origin/main']);
    execFileSync('git', ['-C', work, 'checkout', '-b', 'side']);
    writeFileSync(join(work, 'README.md'), '# side\n', 'utf8');
    execFileSync('git', ['-C', work, 'add', 'README.md']);
    execFileSync('git', ['-C', work, 'commit', '-m', 'side commit']);
    execFileSync('git', ['-C', work, 'checkout', 'main']);
    writeFileSync(join(work, 'upstream/state.json'), '{"schema_version":1,"sources":{"m":{}}}\n', 'utf8');
    execFileSync('git', ['-C', work, 'add', 'upstream/state.json']);
    execFileSync('git', ['-C', work, 'commit', '-m', 'main commit']);
    execFileSync('git', ['-C', work, 'merge', '--no-ff', 'side', '-m', 'merge side']);
    const mergeCheck = verifyMechanicalPushSafe(work);
    assert.equal(mergeCheck.ok, false);
    assert.ok(mergeCheck.reason.includes('合并提交'));

    // Case D (#11): rev-list --count returning exit 128 MUST throw (never silently report ahead:0 / pushed:false)
    execFileSync('git', ['-C', work, 'reset', '--hard', 'origin/main']);
    writeFileSync(join(work, 'upstream/state.json'), '{"schema_version":1,"sources":{"b":{}}}\n', 'utf8');
    execFileSync('git', ['-C', work, 'add', 'upstream/state.json']);
    execFileSync('git', ['-C', work, 'commit', '-m', 'mechanical commit']);

    const failAheadSpawner = (cmd, args, opts) => {
      if (cmd === 'git' && args[0] === 'rev-list' && args[1] === '--count') {
        return { status: 128, stdout: '', stderr: 'fatal: simulated rev-list failure' };
      }
      return spawnSync(cmd, args, opts);
    };
    assert.throws(
      () => pushWithAppToken(work, 'chore: test', { token: 'ghs_test', spawner: failAheadSpawner }),
      /复核待推提交计数 失败/,
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('#8 round-2 atomic inbox publish & incomplete item preservation', () => {
  const tmp = makeTempDir();
  try {
    const fakeHome = join(tmp, 'home');
    const localInbox = join(fakeHome, 'AI-Agent/Claude/projects/Project Iris/inbox');
    const workRoot = join(tmp, 'work');
    mkdirSync(join(localInbox, 'partial-writing-item'), { recursive: true });
    // Only image present, entry.json not written yet
    writeFileSync(join(localInbox, 'partial-writing-item/output.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    // Hidden staging dir from concurrent intake.mjs
    mkdirSync(join(localInbox, '.staging-in-progress'), { recursive: true });
    writeFileSync(join(localInbox, '.staging-in-progress/output.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));

    assert.equal(isCompleteInboxItem(join(localInbox, 'partial-writing-item')).ok, false);

    const inbox = collectInboxes({ rootDir: workRoot, skipRemote: true, homeDir: fakeHome });
    assert.equal(inbox.collected.length, 0);
    assert.ok(inbox.warnings.some((w) => w.includes('partial-writing-item') && w.includes('不完整')));
    // Original incomplete item and hidden staging dir MUST remain untouched on source!
    assert.equal(existsSync(join(localInbox, 'partial-writing-item/output.jpg')), true);
    assert.equal(existsSync(join(localInbox, '.staging-in-progress/output.jpg')), true);

    // Atomic createInboxEntry leaves zero staging leftovers (enumerate real inbox entries, not a guess path)
    const img = join(tmp, 'ok.jpg');
    writeFileSync(img, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    const created = createInboxEntry({ confirmed: true, sourceKind: 'native', channel: 'mj-web', engine: '9', mjJobUrl: 'https://www.midjourney.com/jobs/00000000-0000-0000-0000-000000000001', prompt: 'clean v9 --v 9', imagePath: img, device: 'm4' }, { rootDir: workRoot });
    assert.equal(isCompleteInboxItem(created.entryDir).ok, true);
    const workInboxEntries = readdirSync(join(workRoot, 'inbox'));
    assert.deepEqual(workInboxEntries.filter((n) => n.includes('staging')), []);
    assert.deepEqual(workInboxEntries, [created.folderName]);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('#9 round-2 previous_filename: moving a file OUT of matched directory triggers sync', () => {
  const tmp = makeTempDir();
  try {
    mkdirSync(join(tmp, 'upstream'), { recursive: true });
    writeFileSync(join(tmp, 'upstream/manifest.json'), JSON.stringify({
      sources: [
        { id: 'seosoyoung-blog', repo: 'eiaserinnys/seosoyoung-blog', include: ['content/gallery/mj-*.md'], sync: 'daily', default_branch: 'main' },
      ],
    }));
    writeFileSync(join(tmp, 'upstream/state.json'), JSON.stringify({
      sources: { 'seosoyoung-blog': { sha: '1111111111111111111111111111111111111111' } },
    }));

    const res = checkDailyUpstreamChanges({
      rootDir: tmp,
      apiFetcher: (endpoint) => {
        if (endpoint.includes('/git/ref/')) return { object: { sha: '2222222222222222222222222222222222222222' } };
        if (endpoint.includes('/compare/')) {
          return {
            files: [{
              status: 'renamed',
              filename: 'content/archive/old-mj-v9-test.md',
              previous_filename: 'content/gallery/mj-v9-test.md',
            }],
            total_commits: 1,
            commits: [{}],
          };
        }
        throw new Error(endpoint);
      },
    });
    assert.deepEqual(res.errors, []);
    assert.deepEqual(res.changed.map((c) => c.id), ['seosoyoung-blog']);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('#10 round-2 batch atomicity, independent pending-media rebuild detection, and pre-push consistency check', async () => {
  const tmp = makeTempDir();
  try {
    mkdirSync(join(tmp, 'upstream'), { recursive: true });
    writeFileSync(join(tmp, 'upstream/manifest.json'), JSON.stringify({
      sources: [
        { id: 'src-ok', repo: 'o/ok', include: ['a.md'], sync: 'daily', license: 'MIT', private_only: false, kind: 'prompt', image_hosts: [], preview_quota: 0, notes: '' },
        { id: 'src-fail', repo: 'o/fail', include: ['b.md'], sync: 'daily', license: 'MIT', private_only: false, kind: 'prompt', image_hosts: [], preview_quota: 0, notes: '' },
      ],
    }));
    writeFileSync(join(tmp, 'upstream/state.json'), JSON.stringify({
      schema_version: 1,
      sources: {
        'src-ok': { sha: '1'.repeat(40), cards: 0, lexicon: 0 },
        'src-fail': { sha: '2'.repeat(40), cards: 0, lexicon: 0 },
      },
    }));

    // Source A succeeds, Source B fails -> Source A's SHA MUST NOT advance!
    const syncRes = await syncUpstreams({
      rootDir: tmp,
      onlyDaily: true,
      shaProvider: (s) => (s.id === 'src-ok' ? 'a'.repeat(40) : (() => { throw new Error('API 502'); })()),
      parsers: {
        'src-ok': async (source, sha, verifiedAt) => ({
          cards: [{
            id: 'ok-1', title: 'OK', type: 'prompt', text: 'test', params: '--v 9', model_version: 'v9',
            prompt_provenance: 'verbatim', tags_zh: [], tags_en: [], use_cases: [],
            source: { repo: source.repo, path: 'a.md', sha, url: `https://github.com/${source.repo}/blob/${sha}/a.md`, license: 'MIT' },
            preview: null, preview_note: null, verified_at: verifiedAt,
          }],
          lexicon: [],
          mediaQueue: [{ source_id: 'src-ok', source_sha: sha, card_id: 'ok-1', bucket: 'styles', filename: 'ok-1.jpg', image_index: 0, source_url: 'https://raw.githubusercontent.com/o/ok/main/a.jpg', priority: 1 }],
        }),
        'src-fail': async () => ({ cards: [], lexicon: [], mediaQueue: [] }),
      },
    });
    assert.equal(syncRes.errors.length, 1);
    const stateAfter = JSON.parse(readFileSync(join(tmp, 'upstream/state.json'), 'utf8'));
    assert.equal(stateAfter.sources['src-ok'].sha, '1'.repeat(40));
    assert.equal(existsSync(join(tmp, 'data/cards/src-ok.jsonl')), false);

    // Pending media triggers findPendingGalleryItems.needsRebuild & fails verifyGalleryConsistency
    mkdirSync(join(tmp, 'data'), { recursive: true });
    mkdirSync(join(tmp, 'media'), { recursive: true });
    writeFileSync(join(tmp, 'data/preview-queue.json'), JSON.stringify({
      items: [{ source_id: 'src-ok', source_sha: '1'.repeat(40), card_id: 'ok-1', bucket: 'styles', filename: 'ok-1.jpg', source_url: 'https://raw.githubusercontent.com/o/ok/main/a.jpg' }],
    }));
    writeFileSync(join(tmp, 'media/manifest.json'), JSON.stringify({ files: {}, pending_retries: [{ card_id: 'ok-1' }] }));
    const pending = findPendingGalleryItems(tmp);
    assert.equal(pending.needsRebuild, true);
    assert.equal(pending.pendingItems.length, 1);
    const cons = verifyGalleryConsistency(tmp);
    assert.equal(cons.ok, false);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('#13 & #14 round-2: Remix docs avoid Vary; all :: multi-prompt weight forms rejected in V9', () => {
  const rules = extractMjRules();
  // Round-2 counterexamples: space before ::, missing space after ::2, url::2, negative weight, Unicode
  for (const bad of [
    'cat ::2 dog --v 9',
    'cat::2dog --v 9',
    'cat:: 2 dog --v 9',
    'still life:: fruit::-0.5 --v 9',
    '风景::2 森林::1 --v 9',
    'https://example.com/a.jpg::2 cat --v 9',
  ]) {
    const rNormal = preflightPrompt(bad, { rules });
    const rSubmit = preflightPrompt(bad, { submit: true, rules });
    assert.equal(rNormal.ok, false, `expected normal preflight to reject: ${bad}`);
    assert.equal(rSubmit.ok, false, `expected submit preflight to reject: ${bad}`);
  }
  // Positive control: image URL + weighted --sref in params MUST pass
  const okUrlSref = preflightPrompt('https://example.com/ref.jpg editorial portrait --sref 307759394::0.2 2987169189 --v 9', { submit: true, rules });
  assert.equal(okUrlSref.ok, true);

  // #13 Remix doc assertions
  const editorMd = readFileSync(join(ROOT_DIR, 'docs/spec/05-editor.md'), 'utf8');
  const overviewMd = readFileSync(join(ROOT_DIR, 'docs/spec/00-overview.md'), 'utf8');
  assert.ok(editorMd.includes('不要点 Vary') && editorMd.includes('原提示词会自动带入 Imagine 栏'));
  assert.ok(overviewMd.includes('切勿点会立即生成的 Vary') && overviewMd.includes('Remix'));
});

test('#15, #16, #18, #23 round-2 data quality: clean video cards, split MJ/NanoBanana, Sue profile, versions, zero + URLs', () => {
  const rules = extractMjRules();
  const cards = loadAllCards(ROOT_DIR);
  const lexicon = loadAllLexicon(ROOT_DIR);

  // #15 validator rejects comment-only & ffprobe video_prompt cards, and repo has 0 of them
  const commentVid = {
    id: 'bad-comment', type: 'video_prompt', text: '# Low motion (default)', params: '',
    model_version: 'video-v1', tags_zh: [], tags_en: [], use_cases: [],
    source: { repo: 'o/r', path: 'a.md', sha: 'a'.repeat(40), url: 'https://github.com/o/r/blob/a/a.md', license: null },
    preview: null, verified_at: '2026-12-14',
  };
  assert.ok(validateCardRecord(commentVid, { rootDir: ROOT_DIR, checkPreviewExists: false, rules }).some((e) => e.includes('注释')));
  const cliVid = { ...commentVid, id: 'bad-cli', text: 'ffprobe -v error -show_streams raw.mp4' };
  assert.ok(validateCardRecord(cliVid, { rootDir: ROOT_DIR, checkPreviewExists: false, rules }).some((e) => e.includes('命令行')));

  const repoVids = cards.filter((c) => c.type === 'video_prompt');
  assert.equal(repoVids.filter((c) => /^(?:#|\/\/)/.test(c.text.trim())).length, 0);
  assert.equal(repoVids.filter((c) => /\b(?:ffprobe|ffmpeg)\s+-/i.test(c.text)).length, 0);

  // #16 seosoyoung model split + Sue profile non-empty + 100% V9 verbatim cards pass preflight
  const seo01 = cards.find((c) => c.id === 'seo-v9-01');
  assert.ok(seo01 && !/Nano Banana/i.test(`${seo01.text} ${seo01.params}`));
  assert.equal(preflightPrompt(`${seo01.text} ${seo01.params}`, { rules }).ok, true);
  assert.ok(cards.some((c) => c.id.startsWith('seo-ref-') && c.prompt_provenance === 'reference_doc' && c.model_version === 'unknown'));

  const sueProfile = cards.find((c) => c.id === 'sue-mj-v9-triple-moodboard-profile-stack');
  assert.ok(sueProfile && sueProfile.type === 'profile' && sueProfile.params.includes('--profile ceg9dcm ijhfq54 ewvpm7h'));

  const v9Verbatim = cards.filter((c) => (
    c.model_version === 'v9'
    && c.prompt_provenance !== 'reference_doc'
    && c.prompt_provenance !== 'inferred'
    && ['prompt', 'sref', 'combo', 'profile'].includes(c.type)
  ));
  assert.ok(v9Verbatim.length > 0);
  for (const c of v9Verbatim) {
    assert.equal(preflightPrompt(`${c.text} ${c.params}`.trim(), { rules }).ok, true, `V9 card failed preflight: ${c.id}`);
  }

  // #18 accurate catalog version mapping & documented <512px non-upscaling exception
  const cat002 = cards.find((c) => c.id === 'seo-cat100-002-1367659478');
  assert.equal(cat002?.model_version, 'unknown');
  assert.ok(cat002?.preview_note?.includes('V6.1'));
  const cat035 = cards.find((c) => c.id === 'seo-cat100-035-1726188841');
  assert.equal(cat035?.model_version, 'v8');
  assert.ok(cat035?.preview_note?.includes('V8.1'));
  const readmeText = readFileSync(join(ROOT_DIR, 'README.md'), 'utf8');
  assert.ok(readmeText.includes('小于 512px 的小图保持原宽不放大'));

  // #18 checkReadmeAndMedia rejects JPEG wider than 512px
  const tmpOversize = makeTempDir();
  try {
    mkdirSync(join(tmpOversize, 'media/styles'), { recursive: true });
    writeFileSync(join(tmpOversize, 'README.md'), '仅自用，按各源许可\n## 我的实测\n## 风格墙\n## 视频帧墙\n## 按需求找\n## 给 AI 的入口\n## 最近更新\n');
    // Minimal JPEG with SOF0 marker: height=512 (0x0200), width=1024 (0x0400)
    const wideJpg = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x02, 0x00, 0x04, 0x00, 0x01, 0x01, 0x11, 0x00, 0xff, 0xd9]);
    writeFileSync(join(tmpOversize, 'media/styles/wide.jpg'), wideJpg);
    writeFileSync(join(tmpOversize, 'media/manifest.json'), JSON.stringify({ files: { 'media/styles/wide.jpg': { orig_width: 1024 } } }));
    assert.ok(checkReadmeAndMedia(tmpOversize).errors.some((e) => e.includes('超过 512px')));
  } finally {
    rmSync(tmpOversize, { recursive: true, force: true });
  }

  // #23 zero + concatenated source paths or URLs across all cards and lexicon
  assert.ok(validateLexiconRecord({
    id: 'bad-lex', term_en: 'x',
    source: { repo: 'o/r', path: 'a.json+b.json', url: 'https://github.com/o/r/blob/sha/a.json+b.json' },
  }).some((e) => e.includes('+')));
  for (const entry of lexicon) {
    assert.equal(entry.source.path.includes('+'), false, `lexicon ${entry.id} has + in source.path`);
    assert.equal(entry.source.url.includes('+'), false, `lexicon ${entry.id} has + in source.url`);
  }
  const rb1 = lexicon.find((e) => e.id === 'rb-00001');
  assert.deepEqual(rb1?.source?.paths, ['src/app/data/prompt/prompt-zh.json', 'src/app/data/prompt/prompt-en.json']);
  assert.equal(rb1?.source?.urls?.length, 2);
});

test('#22 check-no-mj round-2: catches multiline curl, -Ls, docs image requests, bypassed fetch(), and precheck blocks network early', async () => {
  assert.ok(
    scanScriptContentForMjViolations('scripts/lib/common.mjs', "spawnSync('curl', [\n  '-sS',\n  '-L',\n  url,\n]);")
      .some((e) => e.includes('自动跳转')),
  );
  assert.ok(
    scanScriptContentForMjViolations('scripts/lib/common.mjs', "spawnSync('curl', ['-Ls', url]);")
      .some((e) => e.includes('自动跳转')),
  );
  assert.ok(
    scanScriptContentForMjViolations('scripts/foo.mjs', "curlText('https://docs.midjourney.com/hc/article_attachments/123.png');")
      .some((e) => e.includes('非纯文字 API')),
  );
  assert.ok(
    scanScriptContentForMjViolations('scripts/foo.mjs', "await fetch('https://example.com/a.jpg');")
      .some((e) => e.includes('统一下载入口')),
  );

  // runPrecheck MUST block all network operations BEFORE calling tokenProvider/docsFetcher if check-no-mj fails
  const tmp = makeTempDir();
  try {
    const { work } = initGitRepoWithBareOrigin(tmp);
    mkdirSync(join(work, 'scripts'), { recursive: true });
    writeFileSync(join(work, 'upstream/manifest.json'), JSON.stringify({ sources: [] }));
    writeFileSync(join(work, 'scripts/bad-bypass.mjs'), "await fetch('https://docs.midjourney.com/logo.png');\n", 'utf8');
    let tokenCalled = false;
    let docsCalled = false;
    const res = await runPrecheck({
      rootDir: work,
      skipPull: false,
      skipPush: false,
      skipRemoteInbox: true,
      homeDir: tmp,
      localInboxDir: null,
      tokenProvider: () => { tokenCalled = true; return 'ghs_x'; },
      docsFetcher: () => { docsCalled = true; return '{"articles":[]}'; },
    });
    assert.equal(res.exitCode, 0);
    assert.equal(res.report.status, 'WAKE');
    assert.equal(tokenCalled, false);
    assert.equal(docsCalled, false);
    assert.ok(res.report.wake_reasons.some((r) => r.includes('下载前 MJ 条款门禁失败')));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('#8 round-3 P1: real sh/zsh round-trip for remote safe rm (single & multi-file, unchanged deletes / changed preserves)', () => {
  const tmp = makeTempDir();
  try {
    const inboxRel = 'AI-Agent/Claude/projects/Project Iris/inbox';
    const shells = ['sh', 'zsh'];

    for (const sh of shells) {
      // 1. Single-file unchanged -> exit 0 & remote dir deleted
      const homeSingle = join(tmp, `${sh}-single`);
      const singleDir = join(homeSingle, inboxRel, '2026-12-14-m1-single');
      mkdirSync(singleDir, { recursive: true });
      writeFileSync(join(singleDir, 'entry.json'), JSON.stringify({ schema_version: 1, raw_prompt: 'solo --v 9' }), 'utf8');
      const singleDigest = computeManifestDigest(buildDirManifest(singleDir));
      const singleCmd = buildRemoteSafeRmCommand(inboxRel, '2026-12-14-m1-single', singleDigest);
      const singleRes = spawnSync(sh, ['-c', singleCmd], { env: { ...process.env, HOME: homeSingle }, encoding: 'utf8' });
      assert.equal(singleRes.status, 0, `${sh} single-file unchanged failed: ${singleRes.stderr}`);
      assert.equal(existsSync(singleDir), false);

      // 2. Multi-file (nested + case-mixed) unchanged -> exit 0 & remote dir deleted
      const homeMulti = join(tmp, `${sh}-multi`);
      const multiDir = join(homeMulti, inboxRel, '2026-12-14-m1-multi');
      mkdirSync(join(multiDir, 'sub'), { recursive: true });
      writeFileSync(join(multiDir, 'entry.json'), JSON.stringify({ schema_version: 1, raw_prompt: 'multi --v 9', image: 'output.jpg' }), 'utf8');
      writeFileSync(join(multiDir, 'output.jpg'), Buffer.from([0xff, 0xd8, 0xaa, 0xbb, 0xff, 0xd9]));
      writeFileSync(join(multiDir, 'Z-note.txt'), 'case-sensitive sort check\n', 'utf8');
      writeFileSync(join(multiDir, 'sub/a-extra.txt'), 'nested file\n', 'utf8');
      const multiDigest = computeManifestDigest(buildDirManifest(multiDir));
      const multiCmd = buildRemoteSafeRmCommand(inboxRel, '2026-12-14-m1-multi', multiDigest);
      const multiRes = spawnSync(sh, ['-c', multiCmd], { env: { ...process.env, HOME: homeMulti }, encoding: 'utf8' });
      assert.equal(multiRes.status, 0, `${sh} multi-file unchanged failed: ${multiRes.stderr}`);
      assert.equal(existsSync(multiDir), false);

      // 3. Multi-file mutated after manifest capture -> exit 43 & remote dir preserved intact
      const homeMut = join(tmp, `${sh}-mutated`);
      const mutDir = join(homeMut, inboxRel, '2026-12-14-m1-mut');
      mkdirSync(mutDir, { recursive: true });
      writeFileSync(join(mutDir, 'entry.json'), JSON.stringify({ schema_version: 1, raw_prompt: 'v1 --v 9', image: 'output.jpg' }), 'utf8');
      writeFileSync(join(mutDir, 'output.jpg'), Buffer.from([0xff, 0xd8, 0x01, 0xff, 0xd9]));
      const origDigest = computeManifestDigest(buildDirManifest(mutDir));
      // Mutate file before rm executes
      writeFileSync(join(mutDir, 'output.jpg'), Buffer.from([0xff, 0xd8, 0x02, 0x03, 0xff, 0xd9]));
      const mutCmd = buildRemoteSafeRmCommand(inboxRel, '2026-12-14-m1-mut', origDigest);
      const mutRes = spawnSync(sh, ['-c', mutCmd], { env: { ...process.env, HOME: homeMut }, encoding: 'utf8' });
      assert.equal(mutRes.status, 43, `${sh} mutated expected exit 43, got ${mutRes.status}`);
      assert.ok((mutRes.stderr || '').includes('REMOTE_CHANGED_DURING_COPY'));
      assert.equal(existsSync(join(mutDir, 'entry.json')), true);
      assert.equal(existsSync(join(mutDir, 'output.jpg')), true);
    }

    // 4. End-to-end collectInboxes over real sh -c (simulating SSH transport with fake remote HOME)
    const remoteHome = join(tmp, 'remote-home');
    const remoteItemDir = join(remoteHome, inboxRel, '2026-12-14-m2-e2e');
    mkdirSync(remoteItemDir, { recursive: true });
    writeFileSync(join(remoteItemDir, 'entry.json'), JSON.stringify({ schema_version: 1, raw_prompt: 'e2e --v 9', image: 'output.jpg' }), 'utf8');
    writeFileSync(join(remoteItemDir, 'output.jpg'), Buffer.from([0xff, 0xd8, 0x11, 0x22, 0xff, 0xd9]));

    const localWork = join(tmp, 'local-work');
    const shBridgeSpawner = (cmd, args, opts) => {
      if (cmd === 'ssh') {
        const remoteCmd = args[args.length - 1];
        return spawnSync('sh', ['-c', remoteCmd], {
          ...opts,
          env: { ...process.env, HOME: remoteHome },
        });
      }
      return spawnSync(cmd, args, opts);
    };
    const e2eRes = collectInboxes({
      rootDir: localWork,
      skipRemote: false,
      homeDir: join(tmp, 'empty-local-home'),
      remoteHosts: ['m2-air'],
      spawner: shBridgeSpawner,
    });
    assert.deepEqual(e2eRes.warnings, []);
    assert.deepEqual(e2eRes.collected, [{ host: 'm2-air', item: '2026-12-14-m2-e2e' }]);
    assert.deepEqual(e2eRes.pending, ['2026-12-14-m2-e2e']);
    assert.equal(existsSync(remoteItemDir), false);
    assert.equal(isCompleteInboxItem(join(localWork, 'inbox', '2026-12-14-m2-e2e')).ok, true);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('#8 round-3 P2: local staging dir is hidden & collectInboxes rejects incomplete leftovers from pending', () => {
  const tmp = makeTempDir();
  try {
    const workRoot = join(tmp, 'work');
    const destInbox = join(workRoot, 'inbox');
    // Simulate interrupted hidden staging dir + old-style visible half-baked dirs inside destInbox
    mkdirSync(join(destInbox, '.staging-itemA-12345-99999'), { recursive: true });
    writeFileSync(join(destInbox, '.staging-itemA-12345-99999/output.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    mkdirSync(join(destInbox, 'itemB.staging-12345-99999'), { recursive: true });
    writeFileSync(join(destInbox, 'itemB.staging-12345-99999/output.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    mkdirSync(join(destInbox, 'incomplete-visible'), { recursive: true });
    writeFileSync(join(destInbox, 'incomplete-visible/entry.json'), '{"schema_version":1,"raw_prompt":"x","image":"missing.jpg"}', 'utf8');

    // Plus one genuinely complete local item to collect
    const fakeHome = join(tmp, 'home');
    const localSrc = join(fakeHome, 'AI-Agent/Claude/projects/Project Iris/inbox/valid-item');
    mkdirSync(localSrc, { recursive: true });
    writeFileSync(join(localSrc, 'entry.json'), JSON.stringify({ schema_version: 1, raw_prompt: 'valid --v 9', image: 'output.jpg' }), 'utf8');
    writeFileSync(join(localSrc, 'output.jpg'), Buffer.from([0xff, 0xd8, 0xaa, 0xff, 0xd9]));

    const res = collectInboxes({ rootDir: workRoot, skipRemote: true, homeDir: fakeHome });
    // ONLY valid-item enters pending; hidden staging is ignored; incomplete visible leftovers are excluded & flagged!
    assert.deepEqual(res.pending, ['valid-item']);
    assert.ok(res.warnings.some((w) => w.includes('itemB.staging-12345-99999') && w.includes('不完整残留项')));
    assert.ok(res.warnings.some((w) => w.includes('incomplete-visible') && w.includes('不完整残留项')));
    assert.equal(res.warnings.some((w) => w.includes('.staging-itemA-12345-99999')), false);

    // Ensure safeCopyAndVerifyLocal left zero new staging dirs in destInbox
    const destNames = readdirSync(destInbox);
    assert.equal(destNames.some((n) => n.startsWith('valid-item.staging-')), false);
    assert.equal(destNames.some((n) => n.startsWith('.staging-valid-item-')), false);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('#10 round-3 P2: interruption after media/manifest.json replacement (before card/gallery write) is caught and recovered', async () => {
  const tmp = makeTempDir();
  try {
    mkdirSync(join(tmp, 'upstream'), { recursive: true });
    mkdirSync(join(tmp, 'data/cards'), { recursive: true });
    mkdirSync(join(tmp, 'media/styles'), { recursive: true });
    writeFileSync(join(tmp, 'upstream/manifest.json'), JSON.stringify({
      sources: [{ id: 'demo', repo: 'o/r', kind: 'prompt', sync: 'daily', image_hosts: ['raw.githubusercontent.com'] }],
    }));
    writeFileSync(join(tmp, 'upstream/state.json'), JSON.stringify({
      sources: { demo: { sha: 'a'.repeat(40), cards: 2, lexicon: 0 } },
    }));
    writeJsonl(join(tmp, 'data/cards/demo.jsonl'), [
      {
        id: 'c1', title: 'Card 1', type: 'prompt', text: 'portrait one', params: '--v 9',
        model_version: 'v9', prompt_provenance: 'verbatim',
        tags_zh: ['V9原生'], tags_en: ['v9'], use_cases: ['人像'],
        source: { repo: 'o/r', path: 'a.json', sha: 'a'.repeat(40), url: 'https://github.com/o/r/blob/main/a.json', license: 'MIT' },
        preview: null, preview_note: 'V9 样图', verified_at: '2026-12-14',
      },
      {
        id: 'c2', title: 'Card 2', type: 'prompt', text: 'portrait two', params: '--v 9',
        model_version: 'v9', prompt_provenance: 'verbatim',
        tags_zh: ['V9原生'], tags_en: ['v9'], use_cases: ['人像'],
        source: { repo: 'o/r', path: 'a.json', sha: 'a'.repeat(40), url: 'https://github.com/o/r/blob/main/a.json', license: 'MIT' },
        preview: null, preview_note: 'V9 样图', verified_at: '2026-12-14',
      },
    ]);
    writeFileSync(join(tmp, 'data/preview-queue.json'), JSON.stringify({
      items: [
        { source_id: 'demo', source_sha: 'a'.repeat(40), card_id: 'c1', bucket: 'styles', filename: 'c1.jpg', image_index: 0, source_url: 'https://raw.githubusercontent.com/o/r/main/c1.jpg', priority: 10 },
      ],
    }));

    const tinyJpg = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x02, 0x00, 0x02, 0x00, 0x01, 0x01, 0x11, 0x00, 0xff, 0xd9]);
    await buildGallery({
      rootDir: tmp,
      downloader: async (_u, dest) => { writeFileSync(dest, tinyJpg); return dest; },
      compressor: async (_s, out) => { writeFileSync(out, tinyJpg); return { bytes: tinyJpg.length, width: 512, height: 512, origWidth: 512 }; },
    });

    // After clean build: render_pending cleared, needsRebuild=false, consistency ok=true
    const mmClean = JSON.parse(readFileSync(join(tmp, 'media/manifest.json'), 'utf8'));
    assert.equal(Boolean(mmClean.render_pending), false);
    assert.equal(findPendingGalleryItems(tmp).needsRebuild, false);
    assert.equal(verifyGalleryConsistency(tmp).ok, true);

    // Simulate crash RIGHT AFTER media/manifest.json was replaced with new image c2.jpg, BEFORE cards/gallery updated
    const c2Abs = join(tmp, 'media/styles/c2.jpg');
    writeFileSync(c2Abs, tinyJpg);
    writeFileSync(join(tmp, 'data/preview-queue.json'), JSON.stringify({
      items: [
        { source_id: 'demo', source_sha: 'a'.repeat(40), card_id: 'c1', bucket: 'styles', filename: 'c1.jpg', image_index: 0, source_url: 'https://raw.githubusercontent.com/o/r/main/c1.jpg', priority: 10 },
        { source_id: 'demo', source_sha: 'a'.repeat(40), card_id: 'c2', bucket: 'styles', filename: 'c2.jpg', image_index: 0, source_url: 'https://raw.githubusercontent.com/o/r/main/c2.jpg', priority: 10 },
      ],
    }));
    mmClean.render_pending = true;
    mmClean.files['media/styles/c2.jpg'] = {
      source_id: 'demo', source_sha: 'a'.repeat(40), card_id: 'c2', image_index: 0,
      source_url: 'https://raw.githubusercontent.com/o/r/main/c2.jpg',
      bytes: tinyJpg.length, width: 512, height: 512, orig_width: 512,
      resize_mode: 'width-512', sha256: sha256File(c2Abs), updated_at: new Date().toISOString(),
    };
    writeFileSync(join(tmp, 'media/manifest.json'), JSON.stringify(mmClean, null, 2), 'utf8');

    // 1. With render_pending=true AND unpatched card c2: both detectors MUST flag rebuild & block push
    const pendingInterrupted = findPendingGalleryItems(tmp);
    assert.equal(pendingInterrupted.needsRebuild, true);
    assert.equal(pendingInterrupted.renderPending, true);
    assert.ok(pendingInterrupted.syncErrors.some((e) => e.includes('c2')));
    assert.equal(verifyGalleryConsistency(tmp).ok, false);

    // 2. Even if render_pending were absent, unpatched card c2 & missing gallery entry MUST still be caught
    delete mmClean.render_pending;
    writeFileSync(join(tmp, 'media/manifest.json'), JSON.stringify(mmClean, null, 2), 'utf8');
    const pendingNoFlag = findPendingGalleryItems(tmp);
    assert.equal(pendingNoFlag.needsRebuild, true);
    assert.ok(pendingNoFlag.syncErrors.some((e) => e.includes('c2')));
    assert.equal(verifyCardsAndGallerySync(tmp).ok, false);
    assert.equal(verifyGalleryConsistency(tmp).ok, false);

    // 3. Re-running buildGallery heals cards, gallery & README, clears render_pending, and passes consistency check
    await buildGallery({ rootDir: tmp, skipDownload: true });
    const mmRecovered = JSON.parse(readFileSync(join(tmp, 'media/manifest.json'), 'utf8'));
    assert.equal(Boolean(mmRecovered.render_pending), false);
    assert.equal(findPendingGalleryItems(tmp).needsRebuild, false);
    assert.equal(verifyGalleryConsistency(tmp).ok, true);
    const cardsAfter = loadAllCards(tmp);
    assert.equal(cardsAfter.find((c) => c.id === 'c2')?.preview, 'media/styles/c2.jpg');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('#14 round-3 P2: valid URLs with :: in path/query/IPv6 pass while trailing ::weight and all non-URL :: forms fail', () => {
  const rules = extractMjRules();
  for (const okPrompt of [
    'https://example.org/pic::front.jpg cat --v 9',
    'https://example.org/pic::front.jpg cat --sref 123::2 --v 9',
    'https://[::1]:8080/pic::front.jpg?mode=a::b cat --v 9',
    'portrait in rain --sref 307759394::0.2 123::2 --v 9',
  ]) {
    assert.equal(preflightPrompt(okPrompt, { rules }).ok, true, `should allow: ${okPrompt}`);
    assert.equal(preflightPrompt(okPrompt, { rules, submit: true }).ok, true, `should allow in submit mode: ${okPrompt}`);
  }
  for (const badPrompt of [
    'https://example.org/pic::front.jpg::2 cat --v 9',
    'https://example.org/pic.jpg::2 cat --v 9',
    'https://example.org/pic.jpg::-0.5 cat --v 9',
    'https://example.org/pic.jpg:: cat --v 9',
    'cat ::2 dog --v 9',
    'cat::2dog --v 9',
    'cat:: 2 dog --v 9',
    'still life:: fruit::-0.5 --v 9',
    '风景::2 森林::1 --v 9',
  ]) {
    assert.equal(preflightPrompt(badPrompt, { rules }).ok, false, `should reject: ${badPrompt}`);
    assert.equal(preflightPrompt(badPrompt, { rules, submit: true }).ok, false, `should reject in submit mode: ${badPrompt}`);
  }
});

test('#22 round-3 P2: lexer distinguishes strings/comments/regex/code, catches regex-then-CDN and standalone -Ls array, enforces curl arg allowlist', () => {
  // 1. No false positive on documentation strings or comments mentioning fetch()
  assert.deepEqual(
    scanScriptContentForMjViolations('scripts/helper.mjs', 'const doc = "please call fetch() here";\n// fetch("https://cdn.midjourney.com/x.png")\nexport const msg = `example: fetch()`;\n'),
    [],
  );

  // 2. No false negative when regex literal containing https?:// precedes a CDN fetch on the SAME line
  const regexThenCdn = scanScriptContentForMjViolations(
    'scripts/evil.mjs',
    "const re = /https?:\\/\\//; fetch('https://cdn.midjourney.com/x.png');\n",
  );
  assert.ok(regexThenCdn.some((e) => e.includes('统一下载入口')), `missed direct fetch: ${regexThenCdn.join('; ')}`);
  assert.ok(regexThenCdn.some((e) => e.includes('MJ 站点')), `missed MJ CDN URL: ${regexThenCdn.join('; ')}`);

  // 3. No false negative when unified download owner puts -Ls / --location / -K into a standalone array
  const standaloneArray = scanScriptContentForMjViolations(
    'scripts/lib/common.mjs',
    "const extraFlags = ['-Ls', '--max-time', '10'];\nspawnSync('curl', [...extraFlags, url]);\n",
  );
  assert.ok(standaloneArray.some((e) => e.includes('-Ls')), `missed standalone -Ls array: ${standaloneArray.join('; ')}`);

  const standaloneLoc = scanScriptContentForMjViolations(
    'scripts/lib/common.mjs',
    "const cfg = ['--location-trusted'];\nexecFileAsync('curl', [...cfg, url]);\n",
  );
  assert.ok(standaloneLoc.some((e) => e.includes('--location-trusted')));

  // 4. Runtime curl argument allowlist rejects redirect/config/unknown flags and accepts safe single-hop args
  assert.doesNotThrow(() => assertSafeCurlArgs(['-sS', '--retry', '2', '--max-time', '15', '-D', '/tmp/h', '-o', '/tmp/b', '-w', '%{http_code}', 'https://raw.githubusercontent.com/a/b/main/c']));
  for (const badArgs of [
    ['-Ls', 'https://raw.githubusercontent.com/a/b/main/c'],
    ['-sS', '-L', 'https://raw.githubusercontent.com/a/b/main/c'],
    ['-sS', '--location', 'https://raw.githubusercontent.com/a/b/main/c'],
    ['-sS', '-K', '/tmp/curl.cfg', 'https://raw.githubusercontent.com/a/b/main/c'],
    ['-sS', '--proxy', 'http://127.0.0.1:8080', 'https://raw.githubusercontent.com/a/b/main/c'],
  ]) {
    assert.throws(() => assertSafeCurlArgs(badArgs), /curl|禁止|白名单/);
  }
});

test('#23 round-3 P2: allows valid + in URL query strings (?q=light+blue) while rejecting concatenated multi-paths', () => {
  const rules = extractMjRules();
  const sampleCard = loadAllCards(ROOT_DIR)[0];
  const sampleLex = loadAllLexicon(ROOT_DIR)[0];

  // Mutate only URL query parameter to ?q=light+blue on real card and real lexicon entry -> MUST PASS
  const cardWithQueryPlus = {
    ...sampleCard,
    source: { ...sampleCard.source, url: `${sampleCard.source.url}?q=light+blue` },
  };
  assert.deepEqual(
    validateCardRecord(cardWithQueryPlus, { rootDir: ROOT_DIR, checkPreviewExists: false, rules }),
    [],
  );

  const lexWithQueryPlus = {
    ...sampleLex,
    source: {
      ...sampleLex.source,
      url: `${sampleLex.source.url}?q=light+blue`,
      ...(Array.isArray(sampleLex.source.urls)
        ? { urls: sampleLex.source.urls.map((u, idx) => (idx === 0 ? `${u}?q=light+blue` : u)) }
        : {}),
    },
  };
  assert.deepEqual(validateLexiconRecord(lexWithQueryPlus), []);

  // Concatenated paths in source.path or URL pathname -> MUST FAIL
  assert.equal(hasConcatenatedSourcePath('src/app/data/prompt/prompt-zh.json+prompt-en.json'), true);
  assert.equal(hasConcatenatedSourcePath('notes/c++/README.md'), false);
  const badCard = {
    ...sampleCard,
    source: {
      ...sampleCard.source,
      path: 'a.json+b.json',
      url: 'https://github.com/o/r/blob/sha/a.json+b.json',
    },
  };
  const badCardErrs = validateCardRecord(badCard, { rootDir: ROOT_DIR, checkPreviewExists: false, rules });
  assert.ok(badCardErrs.some((e) => e.includes('source.path')));
  assert.ok(badCardErrs.some((e) => e.includes('source.url')));

  // Mismatched source.paths vs source.urls -> MUST FAIL
  const badMultiLex = {
    id: 'bad-multi',
    term_en: 'test',
    source: {
      repo: 'o/r',
      path: 'a.json',
      paths: ['a.json', 'b.json'],
      url: 'https://github.com/o/r/blob/sha/a.json',
      urls: ['https://github.com/o/r/blob/sha/a.json', 'https://github.com/o/r/blob/sha/wrong.json'],
    },
  };
  assert.ok(validateLexiconRecord(badMultiLex).some((e) => e.includes('不匹配')));
});

test('#10 round-4 P2: reverse orphan check catches orphan entries in manifest, preview-queue, and media/ disk', async () => {
  const tmp = makeTempDir();
  try {
    mkdirSync(join(tmp, 'upstream'), { recursive: true });
    mkdirSync(join(tmp, 'data/cards'), { recursive: true });
    mkdirSync(join(tmp, 'media/styles'), { recursive: true });
    writeFileSync(join(tmp, 'upstream/manifest.json'), JSON.stringify({
      sources: [{ id: 'demo', repo: 'o/r', kind: 'prompt', sync: 'daily', image_hosts: ['raw.githubusercontent.com'] }],
    }));
    writeFileSync(join(tmp, 'upstream/state.json'), JSON.stringify({
      sources: { demo: { sha: 'a'.repeat(40), cards: 1, lexicon: 0 } },
    }));
    writeJsonl(join(tmp, 'data/cards/demo.jsonl'), [
      {
        id: 'c1', title: 'Card 1', type: 'prompt', text: 'portrait one', params: '--v 9',
        model_version: 'v9', prompt_provenance: 'verbatim',
        tags_zh: ['V9原生'], tags_en: ['v9'], use_cases: ['人像'],
        source: { repo: 'o/r', path: 'a.json', sha: 'a'.repeat(40), url: 'https://github.com/o/r/blob/main/a.json', license: 'MIT' },
        preview: null, preview_note: 'V9 样图', verified_at: '2026-12-14',
      },
    ]);
    writeFileSync(join(tmp, 'data/preview-queue.json'), JSON.stringify({
      items: [
        { source_id: 'demo', source_sha: 'a'.repeat(40), card_id: 'c1', bucket: 'styles', filename: 'c1.jpg', image_index: 0, source_url: 'https://raw.githubusercontent.com/o/r/main/c1.jpg', priority: 10 },
      ],
    }));

    const tinyJpg = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x02, 0x00, 0x02, 0x00, 0x01, 0x01, 0x11, 0x00, 0xff, 0xd9]);
    await buildGallery({
      rootDir: tmp,
      downloader: async (_u, dest) => { writeFileSync(dest, tinyJpg); return dest; },
      compressor: async (_s, out) => { writeFileSync(out, tinyJpg); return { bytes: tinyJpg.length, width: 512, height: 512, origWidth: 512 }; },
    });
    assert.equal(findPendingGalleryItems(tmp).needsRebuild, false);
    assert.equal(verifyCardsAndGallerySync(tmp).ok, true);
    assert.equal(verifyGalleryConsistency(tmp).ok, true);

    // Case A: orphan card_id in media/manifest.json + data/preview-queue.json + disk (valid sha & source_sha)
    const orphanAbs = join(tmp, 'media/styles/orphan.jpg');
    writeFileSync(orphanAbs, tinyJpg);
    const mm = JSON.parse(readFileSync(join(tmp, 'media/manifest.json'), 'utf8'));
    mm.files['media/styles/orphan.jpg'] = {
      source_id: 'demo', source_sha: 'a'.repeat(40), card_id: 'orphan', image_index: 0,
      source_url: 'https://raw.githubusercontent.com/o/r/main/orphan.jpg',
      bytes: tinyJpg.length, width: 512, height: 512, orig_width: 512,
      resize_mode: 'width-512', sha256: sha256File(orphanAbs), updated_at: new Date().toISOString(),
    };
    writeFileSync(join(tmp, 'media/manifest.json'), JSON.stringify(mm, null, 2), 'utf8');
    const q = JSON.parse(readFileSync(join(tmp, 'data/preview-queue.json'), 'utf8'));
    q.items.push({
      source_id: 'demo', source_sha: 'a'.repeat(40), card_id: 'orphan', bucket: 'styles',
      filename: 'orphan.jpg', image_index: 0, source_url: 'https://raw.githubusercontent.com/o/r/main/orphan.jpg', priority: 5,
    });
    writeFileSync(join(tmp, 'data/preview-queue.json'), JSON.stringify(q, null, 2), 'utf8');

    const pendingOrphan = findPendingGalleryItems(tmp);
    assert.equal(pendingOrphan.needsRebuild, true);
    assert.ok(pendingOrphan.syncErrors.some((e) => e.includes('orphan')));
    const syncOrphan = verifyCardsAndGallerySync(tmp);
    assert.equal(syncOrphan.ok, false);
    assert.ok(syncOrphan.errors.some((e) => e.includes('media/manifest.json') && e.includes('orphan')));
    assert.ok(syncOrphan.errors.some((e) => e.includes('preview-queue.json') && e.includes('orphan')));
    const consOrphan = verifyGalleryConsistency(tmp);
    assert.equal(consOrphan.ok, false);

    // Case B: unregistered stray file on disk under media/styles/stray.jpg
    delete mm.files['media/styles/orphan.jpg'];
    writeFileSync(join(tmp, 'media/manifest.json'), JSON.stringify(mm, null, 2), 'utf8');
    rmSync(orphanAbs, { force: true });
    q.items = q.items.filter((it) => it.card_id !== 'orphan');
    writeFileSync(join(tmp, 'data/preview-queue.json'), JSON.stringify(q, null, 2), 'utf8');
    writeFileSync(join(tmp, 'media/styles/stray.jpg'), tinyJpg);

    assert.equal(findPendingGalleryItems(tmp).needsRebuild, true);
    const syncStray = verifyCardsAndGallerySync(tmp);
    assert.equal(syncStray.ok, false);
    assert.ok(syncStray.errors.some((e) => e.includes('stray.jpg') && e.includes('孤儿')));
    assert.equal(verifyGalleryConsistency(tmp).ok, false);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('#14 round-4 P2: valid URLs with ::digits in path or query pass while trailing extension ::weight and non-URL :: fail', () => {
  const rules = extractMjRules();
  for (const okPrompt of [
    'https://example.org/ref.jpg?range=01::03 cat --v 9',
    'https://example.org/pic::123 cat --v 9',
    'https://example.org/pic::front.jpg cat --v 9',
    'https://example.org/pic::123 cat --sref 123::2 --v 9',
    'https://[::1]:8080/pic::123?range=01::03#sec::2 cat --v 9',
  ]) {
    assert.equal(preflightPrompt(okPrompt, { rules }).ok, true, `should allow: ${okPrompt}`);
    assert.equal(preflightPrompt(okPrompt, { rules, submit: true }).ok, true, `should allow in submit mode: ${okPrompt}`);
  }
  for (const badPrompt of [
    'https://example.org/pic.jpg::2 cat --v 9',
    'https://example.org/pic::front.jpg::2 cat --v 9',
    'https://example.org/pic.png::-0.5 cat --v 9',
    'https://example.org/pic.jpg:: cat --v 9',
    'https://example.org/pic::123 ::2 cat --v 9',
    'https://example.org/ref.jpg?range=01::03 ::2 cat --v 9',
    'cat ::2 dog --v 9',
    'cat::2dog --v 9',
    'cat:: 2 dog --v 9',
    'still life:: fruit::-0.5 --v 9',
    '风景::2 森林::1 --v 9',
  ]) {
    assert.equal(preflightPrompt(badPrompt, { rules }).ok, false, `should reject: ${badPrompt}`);
    assert.equal(preflightPrompt(badPrompt, { rules, submit: true }).ok, false, `should reject in submit mode: ${badPrompt}`);
  }
});

test('#22 round-4 P2: catches promisify(execFile) and child_process alias bypasses without false positives on non-network tools', () => {
  // 1. Exact Astra sample: promisify(execFile) without explicit imports
  const sample1 = scanScriptContentForMjViolations(
    'scripts/foo.mjs',
    'const execFileAsync = promisify(execFile);\nawait execFileAsync("curl", ["-sS", item.source_url]);\n',
  );
  assert.ok(sample1.some((e) => e.includes('统一下载入口')), `missed promisify(execFile): ${sample1.join('; ')}`);

  // 2. Renamed ESM imports for both child_process and util.promisify
  const sample2 = scanScriptContentForMjViolations(
    'scripts/foo.mjs',
    "import { execFile as ef } from 'node:child_process';\nimport { promisify as pify } from 'node:util';\nconst run = pify(ef);\nawait run('curl', ['-sS', url]);\n",
  );
  assert.ok(sample2.some((e) => e.includes('统一下载入口') || e.includes('child_process')), `missed aliased import: ${sample2.join('; ')}`);

  // 3. Namespace import + util.promisify + indirect command variable
  const sample3 = scanScriptContentForMjViolations(
    'scripts/foo.mjs',
    "import * as cp from 'node:child_process';\nimport util from 'node:util';\nconst bin = 'curl';\nconst run = util.promisify(cp.execFile);\nawait run(bin, ['-sS', url]);\n",
  );
  assert.ok(sample3.length > 0, 'missed namespace + indirect curl variable');

  // 4. Unified owner still catches redirect flag passed through promisified execFile alias
  const sample4 = scanScriptContentForMjViolations(
    'scripts/lib/common.mjs',
    "const execFileAsync = promisify(execFile);\nawait execFileAsync('curl', ['-Ls', url]);\n",
  );
  assert.ok(sample4.some((e) => e.includes('自动跳转') || e.includes('-Ls')), `missed -Ls on promisified curl: ${sample4.join('; ')}`);

  // 5. Legitimate non-network child_process usage (e.g. sips/ffmpeg in build-gallery.mjs) produces zero violations
  assert.deepEqual(
    scanScriptContentForMjViolations(
      'scripts/build-gallery.mjs',
      "import { execFile } from 'node:child_process';\nimport { promisify } from 'node:util';\nconst execFileAsync = promisify(execFile);\nawait execFileAsync('sips', ['-Z', '512', out]);\n",
    ),
    [],
  );
});

const MIVO_ABILITY_FIXTURE_PATH = join(ROOT_DIR, 'tests/fixtures/mivo-mj-ability-2026-12-14.json');
const MIVO_ABILITY_WRAPPED_FIXTURE_PATH = join(ROOT_DIR, 'tests/fixtures/mivo-mj-ability-2026-12-14.wrapped.json');

test('preflight mivo: sv4 block, 8.2 pass, V9 block, deny params, invalid ratio, URL sref, --repeat, --sv 4, CLI round-trip', () => {
  const rules = extractMjRules();
  const ability = JSON.parse(readFileSync(MIVO_ABILITY_FIXTURE_PATH, 'utf8'));
  const cardsIndex = buildCardsSrefIndex([
    { id: 'jf-sref-3888887470', type: 'sref', params: '--sref 3888887470', sref_version: '4' },
    { id: 'jf-sref-10000', type: 'sref', params: '--sref 10000 --v 8.2', sref_version: '8.2' },
    { id: 'combo-multi', type: 'combo', params: '--sref 111222 333444', sref_version: '4' },
  ]);

  // 1. sv4 card rejected with sv4 and card ID
  assert.equal(preflightForMivo('pattern --tile', { ability, rules, cardsIndex }).ok, true);
  for (const direction of ['x', 'y']) {
    const result = preflightForMivo(`pattern --tile ${direction}`, { ability, rules, cardsIndex });
    assert.equal(result.ok, false);
    assert.match(result.errors.join(' '), /方向值/);
  }

  const sv4Res = preflightForMivo('portrait --sref 3888887470', { ability, rules, cardsIndex });
  assert.equal(sv4Res.ok, false);
  assert.equal(sv4Res.exitCode, 1);
  assert.ok(sv4Res.errors.some((e) => e.includes('sv4') && e.includes('jf-sref-3888887470')));

  // Multi-code card registers every individual code
  const multiRes = preflightForMivo('portrait --sref 333444', { ability, rules, cardsIndex });
  assert.equal(multiRes.ok, false);
  assert.ok(multiRes.errors.some((e) => e.includes('sv4') && e.includes('combo-multi')));

  // 2. 8.2 code passes and produces aigc_run call with stripped --ar and smarted=false
  const okRes = preflightForMivo('a lighthouse at dusk --sref 10000 --ar 2:3', { ability, rules, cardsIndex });
  assert.equal(okRes.ok, true, `unexpected errors: ${okRes.errors.join('; ')}`);
  assert.equal(okRes.exitCode, 0);
  assert.equal(okRes.target, 'mivo');
  assert.equal(okRes.version, '8.2');
  assert.equal(okRes.mivo_call.tool, 'aigc_run');
  assert.equal(okRes.mivo_call.args.capability, 'mivo.image.midjourney');
  assert.equal(okRes.mivo_call.args.mediaType, 'image');
  assert.ok(okRes.mivo_call.args.extra.includes('MJ 8.2'));
  assert.ok(okRes.mivo_call.args.extra.includes('比例 2:3'));
  assert.ok(okRes.mivo_call.args.extra.includes('smarted=false'));
  assert.equal(okRes.mivo_call.args.prompt.includes('--ar'), false);
  assert.ok(okRes.mivo_call.args.prompt.includes('--sref 10000'));

  // Default ratio 1:1 when --ar omitted
  const defRatioRes = preflightForMivo('a lighthouse at dusk --sref 10000', { ability, rules, cardsIndex });
  assert.equal(defRatioRes.ok, true);
  assert.ok(defRatioRes.mivo_call.args.extra.includes('比例 1:1'));

  // 3. V9 blocked in Mivo, still allowed in default preflight
  const v9Mivo = preflightForMivo('a cat --v 9', { ability, rules, cardsIndex });
  assert.equal(v9Mivo.ok, false);
  assert.equal(v9Mivo.exitCode, 1);
  assert.ok(v9Mivo.errors.some((e) => e.includes('Mivo 当前未开放')));
  assert.equal(preflightPrompt('a cat --v 9', { rules }).ok, true);

  // Niji 7 enabled in Mivo ability but not in Iris mj-rules.versions
  const niji7Res = preflightForMivo('a cat --niji 7', { ability, rules, cardsIndex });
  assert.equal(niji7Res.ok, false);
  assert.ok(niji7Res.errors.some((e) => e.includes('资源库未收录该版本规则')));

  // 4. deny params (--q / --quality / --cref / dynamic deny /modelFormat/s)
  const qRes = preflightForMivo('a cat --quality 2', { ability, rules, cardsIndex });
  assert.equal(qRes.ok, false);
  assert.ok(qRes.errors.some((e) => e.includes('--quality')));
  const customAbility = structuredClone(ability);
  customAbility.request.variants['--v 8.2'].deny.push('/modelFormat/s');
  const dynDenyRes = preflightForMivo('a cat --s 500', { ability: customAbility, rules, cardsIndex });
  assert.equal(dynDenyRes.ok, false);
  assert.ok(dynDenyRes.errors.some((e) => e.includes('--s')));

  // 5. Ratio outside /payload/imgRatio enum
  const badRatioRes = preflightForMivo('a cat --ar 5:4', { ability, rules, cardsIndex });
  assert.equal(badRatioRes.ok, false);
  assert.ok(badRatioRes.errors.some((e) => e.includes('5:4') && e.includes('16:9')));

  // 6. Image URL style reference blocked
  const urlSrefRes = preflightForMivo('a cat --sref https://example.com/style.jpg', { ability, rules, cardsIndex });
  assert.equal(urlSrefRes.ok, false);
  assert.ok(urlSrefRes.errors.some((e) => e.includes('暂不支持图片风格参考')));

  // 7. --repeat & {a,b} blocked via submit=true reuse
  const repRes = preflightForMivo('a cat --repeat 4', { ability, rules, cardsIndex });
  assert.equal(repRes.ok, false);
  assert.ok(repRes.errors.some((e) => e.includes('--repeat')));
  const permRes = preflightForMivo('{red, blue} cat', { ability, rules, cardsIndex });
  assert.equal(permRes.ok, false);
  assert.ok(permRes.errors.some((e) => e.includes('排列组合')));

  // 8. --sv 4 blocked directly
  const svFlagRes = preflightForMivo('a cat --sref 10000 --sv 4', { ability, rules, cardsIndex });
  assert.equal(svFlagRes.ok, false);
  assert.ok(svFlagRes.errors.some((e) => e.includes('--sv 4')));

  // 9. Unknown code & random produce warnings only
  const unkRes = preflightForMivo('a cat --sref 999999999', { ability, rules, cardsIndex });
  assert.equal(unkRes.ok, true);
  assert.ok(unkRes.warnings.some((w) => w.includes('未验证')));
  const randRes = preflightForMivo('a cat --sref random', { ability, rules, cardsIndex });
  assert.equal(randRes.ok, true);
  assert.ok(randRes.warnings.some((w) => w.includes('random')));

  // 10. CLI exit codes 0 and 1 on real repo data
  const cliFail = spawnSync('node', [
    join(ROOT_DIR, 'scripts/preflight.mjs'),
    '--target', 'mivo',
    '--ability', MIVO_ABILITY_FIXTURE_PATH,
    '--json',
    'portrait --sref 3888887470',
  ], { encoding: 'utf8' });
  assert.equal(cliFail.status, 1);
  const cliFailJson = JSON.parse(cliFail.stdout);
  assert.equal(cliFailJson.ok, false);
  assert.ok(cliFailJson.errors.some((e) => e.includes('sv4')));

  const cliPass = spawnSync('node', [
    join(ROOT_DIR, 'scripts/preflight.mjs'),
    '--target', 'mivo',
    '--ability', MIVO_ABILITY_FIXTURE_PATH,
    '--json',
    'a lighthouse at dusk --sref 10000 --ar 2:3',
  ], { encoding: 'utf8' });
  assert.equal(cliPass.status, 0);
  const cliPassJson = JSON.parse(cliPass.stdout);
  assert.equal(cliPassJson.ok, true);
  assert.equal(cliPassJson.mivo_call.args.prompt.includes('--ar'), false);
});

test('preflight mivo bad ability: missing file, invalid JSON, wrong capability id, or missing variants returns exit code 2', () => {
  const tmp = makeTempDir();
  try {
    const missingCli = spawnSync('node', [
      join(ROOT_DIR, 'scripts/preflight.mjs'),
      '--target', 'mivo',
      '--ability', join(tmp, 'does-not-exist.json'),
      '--json',
      'a cat',
    ], { encoding: 'utf8' });
    assert.equal(missingCli.status, 2);

    const badJsonPath = join(tmp, 'bad.json');
    writeFileSync(badJsonPath, '{not json', 'utf8');
    const badJsonCli = spawnSync('node', [
      join(ROOT_DIR, 'scripts/preflight.mjs'),
      '--target', 'mivo',
      '--ability', badJsonPath,
      '--json',
      'a cat',
    ], { encoding: 'utf8' });
    assert.equal(badJsonCli.status, 2);

    const ability = JSON.parse(readFileSync(MIVO_ABILITY_FIXTURE_PATH, 'utf8'));
    const wrongIdPath = join(tmp, 'wrong-id.json');
    writeFileSync(wrongIdPath, JSON.stringify({ ...ability, id: 'mivo.video.seedance' }), 'utf8');
    const wrongIdCli = spawnSync('node', [
      join(ROOT_DIR, 'scripts/preflight.mjs'),
      '--target', 'mivo',
      '--ability', wrongIdPath,
      '--json',
      'a cat',
    ], { encoding: 'utf8' });
    assert.equal(wrongIdCli.status, 2);

    const noVariants = structuredClone(ability);
    delete noVariants.request.variants;
    const noVariantsRes = preflightForMivo('a cat', { ability: noVariants, cardsIndex: new Map() });
    assert.equal(noVariantsRes.ok, false);
    assert.equal(noVariantsRes.exitCode, 2);
    assert.ok(noVariantsRes.errors.some((e) => e.includes('variants')));

    // 3 accepted shapes: bare schema, {id, schema}, and {ok:true, result:{id, schema}}
    const cardsIndex = buildCardsSrefIndex([
      { id: 'jf-sref-10000', type: 'sref', params: '--sref 10000 --v 8.2', sref_version: '8.2' },
    ]);
    const bareOk = preflightForMivo('a lighthouse --sref 10000 --ar 2:3', { ability, cardsIndex });
    assert.equal(bareOk.ok, true);

    const toolWrapped = { id: 'mivo.image.midjourney', schema: ability };
    const toolWrappedOk = preflightForMivo('a lighthouse --sref 10000 --ar 2:3', { ability: toolWrapped, cardsIndex });
    assert.equal(toolWrappedOk.ok, true);
    assert.equal(toolWrappedOk.mivo_call.args.capability, 'mivo.image.midjourney');

    const ghostWrapped = JSON.parse(readFileSync(MIVO_ABILITY_WRAPPED_FIXTURE_PATH, 'utf8'));
    const ghostWrappedOk = preflightForMivo('a lighthouse --sref 10000 --ar 2:3', { ability: ghostWrapped, cardsIndex });
    assert.equal(ghostWrappedOk.ok, true);
    assert.equal(ghostWrappedOk.mivo_call.args.capability, 'mivo.image.midjourney');

    const cliWrappedPass = spawnSync('node', [
      join(ROOT_DIR, 'scripts/preflight.mjs'),
      '--target', 'mivo',
      '--ability', MIVO_ABILITY_WRAPPED_FIXTURE_PATH,
      '--json',
      'a lighthouse at dusk --sref 10000 --ar 2:3',
    ], { encoding: 'utf8' });
    assert.equal(cliWrappedPass.status, 0);
    assert.equal(JSON.parse(cliWrappedPass.stdout).ok, true);

    // Rejected envelope cases MUST exit 2: ok:false, wrong outer id in both envelopes, wrong inner schema.id, unrecognized shape
    const okFalsePath = join(tmp, 'ok-false.json');
    writeFileSync(okFalsePath, JSON.stringify({
      ok: false,
      result: { id: 'mivo.image.midjourney', schema: ability },
    }), 'utf8');
    const okFalseCli = spawnSync('node', [
      join(ROOT_DIR, 'scripts/preflight.mjs'),
      '--target', 'mivo',
      '--ability', okFalsePath,
      '--json',
      'a cat',
    ], { encoding: 'utf8' });
    assert.equal(okFalseCli.status, 2);

    const badOuterToolId = preflightForMivo('a cat', {
      ability: { id: 'mivo.video.seedance', schema: ability },
      cardsIndex,
    });
    assert.equal(badOuterToolId.exitCode, 2);

    const badOuterResultIdPath = join(tmp, 'bad-outer-result-id.json');
    writeFileSync(badOuterResultIdPath, JSON.stringify({
      ok: true,
      result: { id: 'mivo.video.seedance', schema: ability },
    }), 'utf8');
    const badOuterResultCli = spawnSync('node', [
      join(ROOT_DIR, 'scripts/preflight.mjs'),
      '--target', 'mivo',
      '--ability', badOuterResultIdPath,
      '--json',
      'a cat',
    ], { encoding: 'utf8' });
    assert.equal(badOuterResultCli.status, 2);

    const badInnerSchemaId = preflightForMivo('a cat', {
      ability: { ok: true, result: { id: 'mivo.image.midjourney', schema: { ...ability, id: 'mivo.other' } } },
      cardsIndex,
    });
    assert.equal(badInnerSchemaId.exitCode, 2);

    const unknownShape = preflightForMivo('a cat', { ability: { foo: 'bar' }, cardsIndex });
    assert.equal(unknownShape.exitCode, 2);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('query target: filters sv4, scores verified and same-version cards, and preserves behavior without --target', () => {
  const tmp = makeTempDir();
  try {
    mkdirSync(join(tmp, 'docs/spec'), { recursive: true });
    writeFileSync(
      join(tmp, 'docs/spec/00-overview.md'),
      readFileSync(join(ROOT_DIR, 'docs/spec/00-overview.md'), 'utf8'),
      'utf8',
    );
    const baseSrc = { repo: 'o/r', path: 'a.json', sha: 'a'.repeat(40), url: 'https://github.com/o/r', license: null };
    writeJsonl(join(tmp, 'data/cards/demo.jsonl'), [
      {
        id: 'card-sv4', title: 'Portrait SV4', type: 'sref', text: 'portrait', params: '--sref 111',
        model_version: 'unknown', sref_version: '4', prompt_provenance: 'verbatim',
        tags_zh: ['人像'], tags_en: ['portrait'], use_cases: ['人像'],
        source: baseSrc, preview: null, preview_note: null, verified_at: '2026-12-14', favs: 5000,
      },
      {
        id: 'card-v82', title: 'Portrait V82', type: 'sref', text: 'portrait', params: '--sref 222',
        model_version: 'v8', sref_version: '8.2', prompt_provenance: 'verbatim',
        tags_zh: ['人像'], tags_en: ['portrait'], use_cases: ['人像'],
        source: baseSrc, preview: null, preview_note: null, verified_at: '2026-12-14', favs: 0,
      },
      {
        id: 'card-unverified', title: 'Portrait Unknown', type: 'sref', text: 'portrait', params: '--sref 333',
        model_version: 'unknown', sref_version: null, prompt_provenance: 'verbatim',
        tags_zh: ['人像'], tags_en: ['portrait'], use_cases: ['人像'],
        source: baseSrc, preview: null, preview_note: null, verified_at: '2026-12-14', favs: 0,
      },
      {
        id: 'card-verified', title: 'Portrait Verified', type: 'sref', text: 'portrait', params: '--sref 444',
        model_version: 'unknown', sref_version: null, prompt_provenance: 'verbatim',
        tags_zh: ['人像'], tags_en: ['portrait'], use_cases: ['人像'],
        source: baseSrc, preview: null, preview_note: null, verified_at: '2026-12-14', favs: 0,
      },
    ]);
    writeJsonl(join(tmp, 'data/mine/2026-12.jsonl'), [
      {
        id: 'mine-1', title: 'Mine Run', type: 'prompt', text: 'sunset coast', params: '--sref 444',
        model_version: 'v8', tags_zh: [], tags_en: [], use_cases: [],
        source: baseSrc, preview: null, preview_note: null, verified_at: '2026-12-14',
        channel: 'mivo', engine_version: '8.2', card_id: 'card-verified', confirmed: true, source_kind: 'native',
      },
    ]);

    // 1. With --target mivo-8.2: sv4 excluded; verified (+8) > same-version (+5) > unverified (+0)
    const filtered = queryResources('portrait', { type: 'sref', target: 'mivo-8.2', limit: 20, rootDir: tmp });
    assert.deepEqual(filtered.results.map((r) => r.id), ['card-verified', 'card-v82', 'card-unverified']);
    assert.deepEqual(filtered.results.map((r) => r.compat), ['已实测', '同版本样图', '未验证']);

    // 2. With --include-blocked: sv4 appears with compat='不可用'
    const withBlocked = queryResources('portrait', {
      type: 'sref', target: 'mivo-8.2', includeBlocked: true, limit: 20, rootDir: tmp,
    });
    const sv4Item = withBlocked.results.find((r) => r.id === 'card-sv4');
    assert.ok(sv4Item);
    assert.equal(sv4Item.compat, '不可用');

    // 3. Without --target: sv4 included, no compat field, favs ranking preserved
    const plain = queryResources('portrait', { type: 'sref', limit: 20, rootDir: tmp });
    assert.equal(plain.results.length, 4);
    assert.equal(plain.results[0].id, 'card-sv4');
    assert.equal('compat' in plain.results[0], false);

    // 4. CLI text output prepends [兼容:...] only when --target is passed
    const cliTarget = spawnSync('node', [
      join(ROOT_DIR, 'scripts/query.mjs'),
      'portrait', '--type', 'sref', '--target', 'mivo-8.2', '--limit', '3',
    ], { encoding: 'utf8' });
    assert.equal(cliTarget.status, 0);
    assert.ok(/^\[兼容:(已实测|同版本样图|未验证)\]\s+1\./m.test(cliTarget.stdout));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('intake mivo: records mivo metadata fields, infers model_version, and rejects unknown card ID', () => {
  const tmp = makeTempDir();
  try {
    const baseSrc = { repo: 'o/r', path: 'a.json', sha: 'a'.repeat(40), url: 'https://github.com/o/r', license: null };
    writeJsonl(join(tmp, 'data/cards/demo.jsonl'), [
      {
        id: 'jf-sref-10000', title: 'Operatic Mosaic', type: 'sref', text: 'portrait', params: '--sref 10000 --v 8.2',
        model_version: 'v8', sref_version: '8.2', prompt_provenance: 'verbatim',
        tags_zh: [], tags_en: [], use_cases: [], source: baseSrc, preview: null, preview_note: null, verified_at: '2026-12-14',
      },
    ]);
    const img = join(tmp, 'out.jpg');
    writeFileSync(img, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));

    const taskUuid = '11111111-2222-3333-4444-555555555555';
    const created = createInboxEntry({
      prompt: 'a lighthouse at dusk --sref 10000 --ar 2:3',
      confirmed: true, sourceKind: 'native', imagePath: img,
      rating: 5,
      note: '风格一致',
      tags: ['写实', 'coast'],
      device: 'm4-pro',
      channel: 'mivo',
      engine: '8.2',
      mivoTask: taskUuid,
      mivoAsset: 'ast_abc123',
      card: 'jf-sref-10000',
    }, { rootDir: tmp });

    assert.equal(created.entry.schema_version, 1);
    assert.equal(created.entry.channel, 'mivo');
    assert.equal(created.entry.engine_version, '8.2');
    assert.equal(created.entry.mivo_task_id, taskUuid);
    assert.equal(created.entry.mivo_asset_id, 'ast_abc123');
    assert.equal(created.entry.card_id, 'jf-sref-10000');
    assert.equal(created.entry.model_version, 'v8');
    assert.equal(isCompleteInboxItem(created.entryDir).ok, true);

    // Unknown --card ID fails (unit + CLI exit 1)
    assert.throws(() => createInboxEntry({
      prompt: 'a lighthouse --sref 10000',
      channel: 'mivo',
      engine: '8.2',
      mivoTask: taskUuid,
      card: 'no-such-id',
    }, { rootDir: tmp }), /找不到资源卡 ID/);

    const badCardCli = spawnSync('node', [
      join(ROOT_DIR, 'scripts/intake.mjs'),
      '--prompt', 'a lighthouse --sref 10000',
      '--channel', 'mivo',
      '--engine', '8.2',
      '--mivo-task', taskUuid,
      '--card', 'no-such-id',
    ], { encoding: 'utf8' });
    assert.equal(badCardCli.status, 1);

    // Missing required --engine or --mivo-task when --channel mivo
    assert.throws(() => createInboxEntry({
      prompt: 'a lighthouse',
      channel: 'mivo',
      mivoTask: taskUuid,
    }, { rootDir: tmp }), /--engine/);
    assert.throws(() => createInboxEntry({
      prompt: 'a lighthouse',
      channel: 'mivo',
      engine: '8.2',
    }, { rootDir: tmp }), /--mivo-task/);

    // Invalid --engine formats (v8.2, --v 8.2, niji 8) MUST exit 1 with pure-version guidance
    for (const badEngine of ['v8.2', '--v 8.2', 'niji 8', 'V8.2']) {
      assert.throws(() => createInboxEntry({
        prompt: 'a lighthouse',
        channel: 'mivo',
        engine: badEngine,
        mivoTask: taskUuid,
      }, { rootDir: tmp }), /填纯版本号，如 8\.2/);

      const badEngineCli = spawnSync('node', [
        join(ROOT_DIR, 'scripts/intake.mjs'),
        '--prompt', 'a lighthouse',
        '--channel', 'mivo',
        '--engine', badEngine,
        '--mivo-task', taskUuid,
      ], { encoding: 'utf8' });
      assert.equal(badEngineCli.status, 1);
      assert.ok(badEngineCli.stderr.includes('填纯版本号，如 8.2'));
    }

    // Valid niji8 pure version passes
    const nijiEntry = createInboxEntry({
      confirmed: true, sourceKind: 'native', prompt: 'anime girl',
      channel: 'mivo',
      engine: 'niji8',
      mivoTask: taskUuid,
    }, { rootDir: tmp });
    assert.equal(nijiEntry.entry.engine_version, 'niji8');
    assert.equal(nijiEntry.entry.model_version, 'niji8');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('readme wall sv4: README style wall excludes sv4 cards and check-readme blocks sv4 leaks', () => {
  const tmp = makeTempDir();
  try {
    mkdirSync(join(tmp, 'upstream'), { recursive: true });
    mkdirSync(join(tmp, 'docs/spec'), { recursive: true });
    mkdirSync(join(tmp, 'media/styles'), { recursive: true });
    writeFileSync(
      join(tmp, 'docs/spec/00-overview.md'),
      readFileSync(join(ROOT_DIR, 'docs/spec/00-overview.md'), 'utf8'),
      'utf8',
    );
    writeFileSync(join(tmp, 'upstream/manifest.json'), JSON.stringify({
      sources: [{
        id: 'jokerfree-sref', repo: 'jokerfree/Midjourney-SREF', include: ['data/srefs.json'],
        sync: 'once', pinned_sha: 'a'.repeat(40), license: null, private_only: true,
        kind: 'sref', image_hosts: [], preview_quota: 10, preview_quota_v82: 10, notes: 'test',
      }],
    }));
    writeFileSync(join(tmp, 'upstream/state.json'), JSON.stringify({ schema_version: 1, sources: {} }));

    const tinyJpg = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x01, 0x00, 0x01, 0x00, 0x01, 0x01, 0x11, 0x00, 0xff, 0xd9]);
    writeFileSync(join(tmp, 'media/styles/jf-sref-10000.jpg'), tinyJpg);
    writeFileSync(join(tmp, 'media/styles/jf-sref-3888887470.jpg'), tinyJpg);
    writeFileSync(join(tmp, 'media/manifest.json'), JSON.stringify({
      schema_version: 1,
      files: {
        'media/styles/jf-sref-10000.jpg': { bytes: tinyJpg.length, orig_width: 256, width: 256 },
        'media/styles/jf-sref-3888887470.jpg': { bytes: tinyJpg.length, orig_width: 256, width: 256 },
      },
    }));

    const baseSrc = { repo: 'jokerfree/Midjourney-SREF', path: 'data/srefs.json', sha: 'a'.repeat(40), url: 'https://github.com/jokerfree/Midjourney-SREF', license: null };
    writeJsonl(join(tmp, 'data/cards/jokerfree-sref.jsonl'), [
      {
        id: 'jf-sref-3888887470', title: 'Old SV4 High Favs', type: 'sref', text: 'portrait', params: '--sref 3888887470',
        model_version: 'unknown', sref_version: '4', prompt_provenance: 'verbatim',
        tags_zh: [], tags_en: [], use_cases: ['风格码'], source: baseSrc,
        preview: 'media/styles/jf-sref-3888887470.jpg', preview_note: '旧版码样图（sv4，MJ 8.2 不可复现）',
        verified_at: '2026-12-14', favs: 99999,
      },
      {
        id: 'jf-sref-10000', title: 'Fresh V82', type: 'sref', text: 'portrait', params: '--sref 10000 --v 8.2',
        model_version: 'v8', sref_version: '8.2', prompt_provenance: 'verbatim',
        tags_zh: [], tags_en: [], use_cases: ['风格码'], source: baseSrc,
        preview: 'media/styles/jf-sref-10000.jpg', preview_note: 'V8.2 样图',
        verified_at: '2026-12-14', favs: 0,
      },
    ]);

    renderGalleryAndReadme({ rootDir: tmp });
    const readmeText = readFileSync(join(tmp, 'README.md'), 'utf8');
    assert.ok(readmeText.includes('jf-sref-10000.jpg'));
    assert.equal(readmeText.includes('jf-sref-3888887470'), false);

    const page1 = readFileSync(join(tmp, 'docs/gallery/styles-sref-p1.md'), 'utf8');
    assert.ok(page1.includes('样图版本：'));
    assert.ok(page1.includes('jf-sref-3888887470') && page1.includes('旧版码·Mivo 不可用'));
    assert.deepEqual(checkReadmeAndMedia(tmp).errors, []);

    // Injecting an sv4 image into README style wall MUST fail checkReadmeAndMedia
    const tainted = readmeText.replace('jf-sref-10000.jpg', 'jf-sref-3888887470.jpg');
    writeFileSync(join(tmp, 'README.md'), tainted, 'utf8');
    assert.ok(checkReadmeAndMedia(tmp).errors.some((e) => e.includes('sv4') && e.includes('jf-sref-3888887470')));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }

  // Real repo check
  assert.deepEqual(checkReadmeAndMedia(ROOT_DIR).errors, []);
});

test('jokerfree mapping: offline fixture verifies sref_version mapping, midlibrary 8.2 inclusion, separate quotas, and validator guard', async () => {
  const fixtureData = {
    meta: { category_zh: { portrait: '人像' } },
    items: [
      {
        code: '101', title: 'Old SV4 Top', sources: ['sref-midjourney'], version: '4',
        favs: 500, likes: 10, category: 'portrait', thumb: 'assets/101.jpg', prompt: 'portrait --sref 101',
      },
      {
        code: '102', title: 'Old SV4 Low', sources: ['sref-midjourney'], version: '4',
        favs: 10, likes: 1, category: 'portrait', thumb: 'assets/102.jpg', prompt: 'portrait --sref 102',
      },
      {
        code: '103', title: 'Srefhunt Unknown', sources: ['srefhunt'], version: '',
        favs: 100, likes: 0, category: 'portrait', thumb: 'assets/103.jpg', prompt: 'portrait --sref 103',
      },
      {
        code: '104', title: 'V7 Card', sources: ['sref-midjourney'], version: '7',
        favs: 5, likes: 0, category: 'portrait', thumb: 'assets/104.jpg', prompt: 'portrait --sref 104',
      },
      {
        code: '201', title: 'Midlib 8.2 First', sources: ['midlibrary'], version: '8.2', pick: false,
        favs: 0, likes: 0, category: 'portrait', thumb: 'assets/201.jpg', prompt: 'portrait --sref 201 --v 8.2',
      },
      {
        code: '202', title: 'Midlib 8.2 Picked', sources: ['midlibrary'], version: '8.2', pick: true,
        favs: 0, likes: 0, category: 'portrait', thumb: 'assets/202.jpg', prompt: 'portrait --sref 202 --v 8.2',
      },
      {
        code: '203', title: 'Midlib 8.2 Third', sources: ['midlibrary'], version: '8.2', pick: false,
        favs: 0, likes: 0, category: 'portrait', thumb: 'assets/203.jpg', prompt: 'portrait --sref 203 --v 8.2',
      },
      {
        code: '204', title: 'Midlib V4 Excluded', sources: ['midlibrary'], version: '4', pick: true,
        favs: 999, likes: 0, category: 'portrait', thumb: 'assets/204.jpg', prompt: 'portrait --sref 204',
      },
    ],
  };

  const source = {
    id: 'jokerfree-sref',
    repo: 'jokerfree/Midjourney-SREF',
    license: null,
    preview_quota: 1,
    preview_quota_v82: 2,
  };
  const sha = 'a'.repeat(40);
  const { cards, mediaQueue } = await parseJokerfree(source, sha, '2026-12-14', {}, { rawJson: fixtureData });

  // midlibrary version 4 excluded; all other 7 included
  assert.equal(cards.length, 7);
  assert.equal(cards.some((c) => c.id === 'jf-sref-204'), false);

  const byId = new Map(cards.map((c) => [c.id, c]));
  assert.equal(byId.get('jf-sref-101').sref_version, '4');
  assert.equal(byId.get('jf-sref-101').model_version, 'unknown');
  assert.equal(byId.get('jf-sref-101').preview_note, '旧版码样图（sv4，MJ 8.2 不可复现）');

  assert.equal(byId.get('jf-sref-103').sref_version, null);
  assert.equal(byId.get('jf-sref-103').model_version, 'unknown');
  assert.equal(byId.get('jf-sref-103').preview_note, null);

  assert.equal(byId.get('jf-sref-104').sref_version, '7');
  assert.equal(byId.get('jf-sref-104').model_version, 'v7');

  assert.equal(byId.get('jf-sref-202').sref_version, '8.2');
  assert.equal(byId.get('jf-sref-202').model_version, 'v8');
  assert.equal(byId.get('jf-sref-202').preview_note, 'V8.2 样图');

  // Separate quotas: non-8.2 gets top 1 by favs (101); 8.2 gets pick=true (202) + first in file order (201)
  const queuedIds = new Set(mediaQueue.map((m) => m.card_id));
  assert.deepEqual([...queuedIds].sort(), ['jf-sref-101', 'jf-sref-201', 'jf-sref-202']);

  // Every generated card passes validateCardRecord
  for (const card of cards) {
    assert.deepEqual(validateCardRecord(card, { checkPreviewExists: false }), []);
  }

  // Anti-regression guard in validateCardRecord
  const badSv4Model = { ...byId.get('jf-sref-101'), model_version: 'v8' };
  assert.ok(validateCardRecord(badSv4Model, { checkPreviewExists: false }).some((e) => e.includes('unknown')));
  const badSv4Note = { ...byId.get('jf-sref-101'), preview_note: 'V8 样图' };
  assert.ok(validateCardRecord(badSv4Note, { checkPreviewExists: false }).some((e) => e.includes('旧版')));
  const badPromptSrefVer = { ...byId.get('jf-sref-202'), type: 'prompt', sref_version: '8.2' };
  assert.ok(validateCardRecord(badPromptSrefVer, { checkPreviewExists: false }).some((e) => e.includes('sref_version')));
  const badFormatSrefVer = { ...byId.get('jf-sref-202'), sref_version: 'v8.2' };
  assert.ok(validateCardRecord(badFormatSrefVer, { checkPreviewExists: false }).some((e) => e.includes('sref_version')));
});

test('sharded manifest & preview-queue: content-addressed shards (>1000), stable names, hash/missing/duplicate guards, mechanical allowlist', () => {
  const tmp = makeTempDir();
  try {
    // 1. Default >1000 threshold: 1001 entries for big-src shard into p01-<sha12> (1000) + p02-<sha12> (1); small-src & mine stay in primary
    const filesObj = {
      'media/mine/my-shot.jpg': { source_id: 'mine', card_id: 'mine-1', source_url: 'local-inbox', bytes: 100 },
      'media/styles/small-1.jpg': { source_id: 'small-src', card_id: 'sm-1', source_url: 'https://raw.githubusercontent.com/o/r/main/s1.jpg', bytes: 100 },
    };
    const queueItems = [
      { source_id: 'small-src', card_id: 'sm-1', bucket: 'styles', filename: 'small-1.jpg', source_url: 'https://raw.githubusercontent.com/o/r/main/s1.jpg', priority: 10 },
    ];
    for (let i = 1001; i >= 1; i -= 1) {
      const num = String(i).padStart(4, '0');
      const rel = `media/styles/big-${num}.jpg`;
      filesObj[rel] = { source_id: 'big-src', card_id: `big-${num}`, source_url: `https://raw.githubusercontent.com/o/r/main/big-${num}.jpg`, bytes: 100 };
      queueItems.push({ source_id: 'big-src', card_id: `big-${num}`, bucket: 'styles', filename: `big-${num}.jpg`, source_url: `https://raw.githubusercontent.com/o/r/main/big-${num}.jpg`, priority: i });
    }

    writeMediaManifest(tmp, { schema_version: 1, updated_at: '2026-12-14T00:00:00.000Z', pending_retries: [], files: filesObj });
    writePreviewQueue(tmp, queueItems, { updatedAt: '2026-12-14T00:00:00.000Z' });

    const primaryMm = JSON.parse(readFileSync(join(tmp, 'media/manifest.json'), 'utf8'));
    assert.deepEqual(Object.keys(primaryMm.files).sort(), ['media/mine/my-shot.jpg', 'media/styles/small-1.jpg']);
    assert.equal(primaryMm.schema_version, 1);
    assert.deepEqual(primaryMm.pending_retries, []);
    assert.equal(primaryMm.shards.length, 2);
    assert.match(primaryMm.shards[0], /^media\/manifest\.d\/big-src-p01-[0-9a-f]{12}\.json$/);
    assert.match(primaryMm.shards[1], /^media\/manifest\.d\/big-src-p02-[0-9a-f]{12}\.json$/);

    const mmP1 = JSON.parse(readFileSync(join(tmp, primaryMm.shards[0]), 'utf8'));
    const mmP2 = JSON.parse(readFileSync(join(tmp, primaryMm.shards[1]), 'utf8'));
    assert.equal(Object.keys(mmP1.files).length, 1000);
    assert.equal(Object.keys(mmP2.files).length, 1);
    assert.equal(Object.keys(mmP1.files)[0], 'media/styles/big-0001.jpg');
    assert.equal(Object.keys(mmP2.files)[0], 'media/styles/big-1001.jpg');

    const primaryQ = JSON.parse(readFileSync(join(tmp, 'data/preview-queue.json'), 'utf8'));
    assert.equal(primaryQ.items.length, 1);
    assert.equal(primaryQ.shards.length, 2);
    assert.match(primaryQ.shards[0], /^data\/preview-queue\.d\/big-src-p01-[0-9a-f]{12}\.json$/);
    assert.match(primaryQ.shards[1], /^data\/preview-queue\.d\/big-src-p02-[0-9a-f]{12}\.json$/);
    const qP1 = JSON.parse(readFileSync(join(tmp, primaryQ.shards[0]), 'utf8'));
    const qP2 = JSON.parse(readFileSync(join(tmp, primaryQ.shards[1]), 'utf8'));
    assert.equal(qP1.items.length, 1000);
    assert.equal(qP2.items.length, 1);
    assert.equal(qP1.items[0].filename, 'big-0001.jpg');
    assert.equal(qP2.items[0].filename, 'big-1001.jpg');

    // Re-writing unchanged content keeps EXACT same shard filenames (no spurious renames)
    writeMediaManifest(tmp, { schema_version: 1, updated_at: '2026-12-15T00:00:00.000Z', pending_retries: [], files: filesObj });
    writePreviewQueue(tmp, [...queueItems].reverse(), { updatedAt: '2026-12-15T00:00:00.000Z' });
    assert.deepEqual(JSON.parse(readFileSync(join(tmp, 'media/manifest.json'), 'utf8')).shards, primaryMm.shards);
    assert.deepEqual(JSON.parse(readFileSync(join(tmp, 'data/preview-queue.json'), 'utf8')).shards, primaryQ.shards);

    // Merged loads equal full count
    assert.equal(Object.keys(loadMediaManifest(tmp).files).length, 1003);
    assert.equal(loadPreviewQueue(tmp).items.length, 1002);

    // Duplicate key across primary & listed shard MUST throw
    const dupMm = structuredClone(primaryMm);
    dupMm.files['media/styles/big-0001.jpg'] = mmP1.files['media/styles/big-0001.jpg'];
    writeFileSync(join(tmp, 'media/manifest.json'), JSON.stringify(dupMm, null, 2), 'utf8');
    assert.throws(() => loadMediaManifest(tmp), /键冲突/);
    writeFileSync(join(tmp, 'media/manifest.json'), JSON.stringify(primaryMm, null, 2), 'utf8');

    const dupQ = structuredClone(primaryQ);
    dupQ.items.push(qP1.items[0]);
    writeFileSync(join(tmp, 'data/preview-queue.json'), JSON.stringify(dupQ, null, 2), 'utf8');
    assert.throws(() => loadPreviewQueue(tmp), /键冲突/);
    writeFileSync(join(tmp, 'data/preview-queue.json'), JSON.stringify(primaryQ, null, 2), 'utf8');

    // Tampered shard content (hash mismatch) and missing listed shard MUST throw explicit errors
    const shard2Abs = join(tmp, primaryMm.shards[1]);
    const shard2Orig = readFileSync(shard2Abs, 'utf8');
    writeFileSync(shard2Abs, `${shard2Orig}\n`, 'utf8');
    assert.throws(() => loadMediaManifest(tmp), /哈希校验失败/);
    rmSync(shard2Abs, { force: true });
    assert.throws(() => loadMediaManifest(tmp), /缺失分片文件/);

    const qShard2Abs = join(tmp, primaryQ.shards[1]);
    const qShard2Orig = readFileSync(qShard2Abs, 'utf8');
    writeFileSync(qShard2Abs, `${qShard2Orig}\n`, 'utf8');
    assert.throws(() => loadPreviewQueue(tmp), /哈希校验失败/);
    rmSync(qShard2Abs, { force: true });
    assert.throws(() => loadPreviewQueue(tmp), /缺失分片文件/);

    // Strict manifest/queue recognition: only primary + <source_id>-pNN-<sha12>.json (never .tmp/subdirs/non-json)
    assert.equal(isMediaManifestFile('media/manifest.json'), true);
    assert.equal(isMediaManifestFile(primaryMm.shards[0]), true);
    assert.equal(isMediaManifestFile('media/manifest.d/x.jpg'), false);
    assert.equal(isMediaManifestFile('media/manifest.d/sub/y.jpg'), false);
    assert.equal(isMediaManifestFile('media/manifest.d/.demo-p01-0123456789ab.json.1.tmp'), false);
    assert.equal(isMediaManifestFile('media/manifest.json.1.tmp'), false);
    assert.equal(isPreviewQueueFile('data/preview-queue.json'), true);
    assert.equal(isPreviewQueueFile(primaryQ.shards[0]), true);
    assert.equal(isPreviewQueueFile('data/preview-queue.d/x.jpg'), false);
    assert.equal(isPreviewQueueFile('data/preview-queue.d/sub/y.jpg'), false);
    assert.equal(isPreviewQueueFile('data/preview-queue.d/.demo-p01-0123456789ab.json.1.tmp'), false);
    assert.equal(isPreviewQueueFile('data/preview-queue.json.1.tmp'), false);

    // Precheck mechanical allowlist accepts ONLY primary files and shards explicitly listed in primary `shards`
    assert.equal(isMechanicalAllowedPath('media/manifest.json'), true);
    assert.equal(isMechanicalAllowedPath('data/preview-queue.json'), true);
    assert.equal(isMechanicalAllowedPath(primaryMm.shards[0], { rootDir: tmp }), true);
    assert.equal(isMechanicalAllowedPath(primaryQ.shards[0], { rootDir: tmp }), true);
    assert.equal(isMechanicalAllowedPath(primaryMm.shards[0]), false);
    assert.equal(isMechanicalAllowedPath('media/manifest.d/big-src-p99-deadbeef1234.json', { rootDir: tmp }), false);
    assert.equal(isMechanicalAllowedPath('media/manifest.d/x.jpg', { rootDir: tmp }), false);
    assert.equal(isMechanicalAllowedPath('media/manifest.d/sub/y.jpg', { rootDir: tmp }), false);
    assert.equal(isMechanicalAllowedPath('data/preview-queue.d/big-src-p99-deadbeef1234.json', { rootDir: tmp }), false);
    assert.equal(isMechanicalAllowedPath('data/preview-queue.d/.leftover.tmp', { rootDir: tmp }), false);
    assert.equal(isMechanicalAllowedPath('media/mine/my-shot.jpg'), false);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('P1-1 preview-queue mid-write crash & sync-upstream write order: unreferenced shards ignored, zero uncaught crashes, garbage swept on next write', async () => {
  const tmp = makeTempDir();
  try {
    const { work } = initGitRepoWithBareOrigin(tmp);
    const sha1 = 'a'.repeat(40);
    const sha2 = 'b'.repeat(40);
    mkdirSync(join(work, 'data/cards'), { recursive: true });
    mkdirSync(join(work, 'media/styles'), { recursive: true });
    mkdirSync(join(work, 'docs/official'), { recursive: true });
    writeFileSync(join(work, 'docs/official/snapshot.json'), JSON.stringify({
      schema_version: 1, fetched_at: new Date().toISOString(), status: 'ok', articles: [],
    }));
    writeFileSync(join(work, 'upstream/manifest.json'), JSON.stringify({
      sources: [{
        id: 'demo', repo: 'o/r', include: ['a.json'], sync: 'once', pinned_sha: sha2,
        license: 'MIT', private_only: false, kind: 'prompt',
        image_hosts: ['raw.githubusercontent.com'], preview_quota: 10, notes: 'test',
      }],
    }));
    writeFileSync(join(work, 'upstream/state.json'), JSON.stringify({
      sources: { demo: { sha: sha1, cards: 2, lexicon: 0 } },
    }));
    const mkCard = (id, s = sha1) => ({
      id, title: `Card ${id}`, type: 'prompt', text: `portrait ${id}`, params: '--v 9',
      model_version: 'v9', prompt_provenance: 'verbatim',
      tags_zh: ['V9原生'], tags_en: ['v9'], use_cases: ['人像'],
      source: { repo: 'o/r', path: 'a.json', sha: s, url: 'https://github.com/o/r/blob/main/a.json', license: 'MIT' },
      preview: null, preview_note: 'V9 样图', verified_at: '2026-12-14',
    });
    const mkQ = (id, s = sha1) => ({
      source_id: 'demo', source_sha: s, card_id: id, bucket: 'styles',
      filename: `${id}.jpg`, image_index: 0,
      source_url: `https://raw.githubusercontent.com/o/r/main/${id}.jpg`, priority: 10,
    });
    writeJsonl(join(work, 'data/cards/demo.jsonl'), [mkCard('c1'), mkCard('c2')]);
    writePreviewQueue(work, [mkQ('c1'), mkQ('c2')], { shardLimit: 2 });

    const tinyJpg = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x02, 0x00, 0x02, 0x00, 0x01, 0x01, 0x11, 0x00, 0xff, 0xd9]);
    const dl = async (_u, dest) => { writeFileSync(dest, tinyJpg); return dest; };
    const comp = async (_s, out) => { writeFileSync(out, tinyJpg); return { bytes: tinyJpg.length, width: 512, height: 512, origWidth: 512 }; };
    await buildGallery({ rootDir: work, shardLimit: 2, downloader: dl, compressor: comp });
    assert.equal(verifyGalleryConsistency(work).ok, true);
    execFileSync('git', ['add', '-A'], { cwd: work, stdio: 'pipe' });
    execFileSync('git', ['commit', '-m', 'seed baseline'], { cwd: work, stdio: 'pipe' });
    execFileSync('git', ['push', 'origin', 'main'], { cwd: work, stdio: 'pipe' });

    // Simulate crash during preview-queue expansion (2 -> 3 items): new content-addressed shards + own .tmp written,
    // BEFORE primary data/preview-queue.json is replaced!
    mkdirSync(join(work, 'data/preview-queue.d'), { recursive: true });
    const fakeP1 = JSON.stringify({ source_id: 'demo', part: 1, items: [mkQ('c1'), mkQ('c2')] });
    const fakeP2 = JSON.stringify({ source_id: 'demo', part: 2, items: [mkQ('c3')] });
    const garbage1 = `demo-p01-${sha256Text(fakeP1).slice(0, 12)}.json`;
    const garbage2 = `demo-p02-${sha256Text(fakeP2).slice(0, 12)}.json`;
    const ownTmp = `.${garbage2}.999.tmp`;
    writeFileSync(join(work, 'data/preview-queue.d', garbage1), fakeP1, 'utf8');
    writeFileSync(join(work, 'data/preview-queue.d', garbage2), fakeP2, 'utf8');
    writeFileSync(join(work, 'data/preview-queue.d', ownTmp), '{', 'utf8');

    // Reader still returns primary shards:[] (2 items) cleanly without crashing; strict gate flags unlisted files until swept
    assert.equal(loadPreviewQueue(work).items.length, 2);
    assert.equal(verifyGalleryConsistency(work).ok, false);
    await buildGallery({ rootDir: work, skipDownload: true, shardLimit: 2 });
    assert.equal(verifyGalleryConsistency(work).ok, true);

    // Write-order guard (withdraw-fix fails): if writePreviewQueue throws before commit, upstream/state.json MUST NOT advance to sha2
    rmSync(join(work, 'data/preview-queue.d'), { recursive: true, force: true });
    writeFileSync(join(work, 'data/preview-queue.d'), 'blocker-file', 'utf8');
    await assert.rejects(
      () => syncUpstreams({
        rootDir: work,
        force: true,
        shardLimit: 2,
        shaProvider: () => sha2,
        parsers: {
          demo: async () => ({
            cards: [mkCard('c1', sha2), mkCard('c2', sha2), mkCard('c3', sha2)],
            lexicon: [],
            mediaQueue: [mkQ('c1', sha2), mkQ('c2', sha2), mkQ('c3', sha2)],
          }),
        },
      }),
    );
    assert.equal(
      JSON.parse(readFileSync(join(work, 'upstream/state.json'), 'utf8')).sources.demo.sha,
      sha1,
      'state.json must not advance when writePreviewQueue fails',
    );
    // Restore garbage files in data/preview-queue.d and verify normal syncUpstreams succeeds & sweeps them
    rmSync(join(work, 'data/preview-queue.d'), { force: true });
    mkdirSync(join(work, 'data/preview-queue.d'), { recursive: true });
    writeFileSync(join(work, 'data/preview-queue.d', garbage1), fakeP1, 'utf8');
    writeFileSync(join(work, 'data/preview-queue.d', garbage2), fakeP2, 'utf8');
    writeFileSync(join(work, 'data/preview-queue.d', ownTmp), '{', 'utf8');

    // syncUpstreams(--force) succeeds, writes new queue shards + commits primary, sweeps old garbage, and writes state.json AFTER queue
    const syncRes = await syncUpstreams({
      rootDir: work,
      force: true,
      shardLimit: 2,
      shaProvider: () => sha2,
      parsers: {
        demo: async () => ({
          cards: [mkCard('c1', sha2), mkCard('c2', sha2), mkCard('c3', sha2)],
          lexicon: [],
          mediaQueue: [mkQ('c1', sha2), mkQ('c2', sha2), mkQ('c3', sha2)],
        }),
      },
    });
    assert.deepEqual(syncRes.errors, []);
    assert.equal(loadPreviewQueue(work).items.length, 3);
    const qDirFiles = readdirSync(join(work, 'data/preview-queue.d')).sort();
    assert.equal(qDirFiles.includes(ownTmp), false);
    assert.equal(qDirFiles.includes(garbage1), false);
    assert.equal(qDirFiles.length, 2);
    assert.equal(JSON.parse(readFileSync(join(work, 'upstream/state.json'), 'utf8')).sources.demo.sha, sha2);

    // runPrecheck completes cleanly without uncaught exception
    const preRes = await runPrecheck({
      rootDir: work,
      skipPull: true,
      skipRemoteInbox: true,
      skipPush: true,
      homeDir: tmp,
      localInboxDir: null,
      docsFetcher: () => '{"articles":[]}',
      galleryBuilder: (opts) => buildGallery({ ...opts, shardLimit: 2, downloader: dl, compressor: comp }),
      testRunner: () => ({ status: 0, stdout: '', stderr: '' }),
    });
    assert.equal(preRes.report.status, 'SILENT_OK', `unexpected wake: ${preRes.report.wake_reasons.join('; ')}`);
    assert.equal(verifyGalleryConsistency(work).ok, true);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('P1-2 manifest shrink, cross-shard reshuffle, and expansion runPrecheck self-healing without old-over-new overwrite', async () => {
  const tinyJpg1 = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x02, 0x00, 0x02, 0x00, 0x01, 0x01, 0x11, 0x00, 0xff, 0xd9]);
  const tinyJpg2 = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x02, 0x00, 0x02, 0x00, 0x01, 0x01, 0x22, 0x00, 0xff, 0xd9]);
  const sha1 = 'a'.repeat(40);
  const sha2 = 'b'.repeat(40);
  const mkCard = (id, s = sha1) => ({
    id, title: `Card ${id}`, type: 'prompt', text: `portrait ${id}`, params: '--v 9',
    model_version: 'v9', prompt_provenance: 'verbatim',
    tags_zh: ['V9原生'], tags_en: ['v9'], use_cases: ['人像'],
    source: { repo: 'o/r', path: 'a.json', sha: s, url: 'https://github.com/o/r/blob/main/a.json', license: 'MIT' },
    preview: null, preview_note: 'V9 样图', verified_at: '2026-12-14',
  });
  const mkQ = (id, s = sha1) => ({
    source_id: 'demo', source_sha: s, card_id: id, bucket: 'styles',
    filename: `${id}.jpg`, image_index: 0,
    source_url: `https://raw.githubusercontent.com/o/r/main/${id}.jpg`, priority: 10,
  });

  // Case 1: Shrink crash (3 -> 2, primary already replaced with new sha2 & shards:[], old p01/p02 shards with sha1 + c3 left behind)
  const tmpShrink = makeTempDir();
  try {
    mkdirSync(join(tmpShrink, 'upstream'), { recursive: true });
    mkdirSync(join(tmpShrink, 'data/cards'), { recursive: true });
    mkdirSync(join(tmpShrink, 'media/styles'), { recursive: true });
    writeFileSync(join(tmpShrink, 'upstream/manifest.json'), JSON.stringify({
      sources: [{ id: 'demo', repo: 'o/r', kind: 'prompt', sync: 'daily', image_hosts: ['raw.githubusercontent.com'] }],
    }));
    writeFileSync(join(tmpShrink, 'upstream/state.json'), JSON.stringify({
      sources: { demo: { sha: sha1, cards: 3, lexicon: 0 } },
    }));
    writeJsonl(join(tmpShrink, 'data/cards/demo.jsonl'), [mkCard('c1'), mkCard('c2'), mkCard('c3')]);
    writePreviewQueue(tmpShrink, [mkQ('c1'), mkQ('c2'), mkQ('c3')], { shardLimit: 2 });
    await buildGallery({
      rootDir: tmpShrink,
      shardLimit: 2,
      downloader: async (_u, dest) => { writeFileSync(dest, tinyJpg1); return dest; },
      compressor: async (_s, out) => { writeFileSync(out, tinyJpg1); return { bytes: tinyJpg1.length, width: 512, height: 512, origWidth: 512 }; },
    });
    const oldShardFiles = readdirSync(join(tmpShrink, 'media/manifest.d')).map((f) => ({
      name: f,
      content: readFileSync(join(tmpShrink, 'media/manifest.d', f), 'utf8'),
    }));
    assert.equal(oldShardFiles.length, 2);

    // Shrink to 2 items with sha2 + tinyJpg2 and delete c3.jpg, then re-plant old shards as crash garbage BEFORE Step 3 cleanup
    writeFileSync(join(tmpShrink, 'upstream/state.json'), JSON.stringify({
      sources: { demo: { sha: sha2, cards: 2, lexicon: 0 } },
    }));
    writeJsonl(join(tmpShrink, 'data/cards/demo.jsonl'), [mkCard('c1', sha2), mkCard('c2', sha2)]);
    writePreviewQueue(tmpShrink, [mkQ('c1', sha2), mkQ('c2', sha2)], { shardLimit: 2 });
    await buildGallery({
      rootDir: tmpShrink,
      shardLimit: 2,
      downloader: async (_u, dest) => { writeFileSync(dest, tinyJpg2); return dest; },
      compressor: async (_s, out) => { writeFileSync(out, tinyJpg2); return { bytes: tinyJpg2.length, width: 512, height: 512, origWidth: 512 }; },
    });
    // Plant old stale shards back into media/manifest.d/ (simulating crash right before Step 3 delete)
    mkdirSync(join(tmpShrink, 'media/manifest.d'), { recursive: true });
    for (const sf of oldShardFiles) {
      writeFileSync(join(tmpShrink, 'media/manifest.d', sf.name), sf.content, 'utf8');
    }

    // Old shards MUST NOT overwrite sha2 with sha1 or resurrect deleted c3!
    const mmNow = loadMediaManifest(tmpShrink);
    assert.deepEqual(Object.keys(mmNow.files).sort(), ['media/styles/c1.jpg', 'media/styles/c2.jpg']);
    assert.equal(mmNow.files['media/styles/c1.jpg'].source_sha, sha2);

    await buildGallery({ rootDir: tmpShrink, skipDownload: true, shardLimit: 2 });
    assert.deepEqual(readdirSync(join(tmpShrink, 'media/manifest.d')), []);
    assert.equal(loadMediaManifest(tmpShrink).files['media/styles/c1.jpg'].source_sha, sha2);
    assert.equal(verifyGalleryConsistency(tmpShrink).ok, true);
  } finally {
    rmSync(tmpShrink, { recursive: true, force: true });
  }

  // Case 2: Cross-shard reshuffle crash (5 items across 3 shards -> 4 items across 2 shards with shifted keys)
  const tmpReshuffle = makeTempDir();
  try {
    mkdirSync(join(tmpReshuffle, 'upstream'), { recursive: true });
    mkdirSync(join(tmpReshuffle, 'data/cards'), { recursive: true });
    mkdirSync(join(tmpReshuffle, 'media/styles'), { recursive: true });
    writeFileSync(join(tmpReshuffle, 'upstream/manifest.json'), JSON.stringify({
      sources: [{ id: 'demo', repo: 'o/r', kind: 'prompt', sync: 'daily', image_hosts: ['raw.githubusercontent.com'] }],
    }));
    writeFileSync(join(tmpReshuffle, 'upstream/state.json'), JSON.stringify({
      sources: { demo: { sha: sha1, cards: 5, lexicon: 0 } },
    }));
    const ids5 = ['c1', 'c2', 'c3', 'c4', 'c5'];
    writeJsonl(join(tmpReshuffle, 'data/cards/demo.jsonl'), ids5.map((id) => mkCard(id)));
    writePreviewQueue(tmpReshuffle, ids5.map((id) => mkQ(id)), { shardLimit: 2 });
    await buildGallery({
      rootDir: tmpReshuffle,
      shardLimit: 2,
      downloader: async (_u, dest) => { writeFileSync(dest, tinyJpg1); return dest; },
      compressor: async (_s, out) => { writeFileSync(out, tinyJpg1); return { bytes: tinyJpg1.length, width: 512, height: 512, origWidth: 512 }; },
    });
    const old3Shards = JSON.parse(readFileSync(join(tmpReshuffle, 'media/manifest.json'), 'utf8')).shards;
    assert.equal(old3Shards.length, 3);

    // Reshuffle to 4 items (drop c1 -> c2..c5 shift across 2 new shards), keep old 3 shards on disk as crash garbage
    const old3Contents = old3Shards.map((rel) => ({ rel, text: readFileSync(join(tmpReshuffle, rel), 'utf8') }));
    const ids4 = ['c2', 'c3', 'c4', 'c5'];
    writeJsonl(join(tmpReshuffle, 'data/cards/demo.jsonl'), ids4.map((id) => mkCard(id)));
    writePreviewQueue(tmpReshuffle, ids4.map((id) => mkQ(id)), { shardLimit: 2 });
    await buildGallery({
      rootDir: tmpReshuffle,
      shardLimit: 2,
      downloader: async (_u, dest) => { writeFileSync(dest, tinyJpg1); return dest; },
      compressor: async (_s, out) => { writeFileSync(out, tinyJpg1); return { bytes: tinyJpg1.length, width: 512, height: 512, origWidth: 512 }; },
    });
    const new2Shards = JSON.parse(readFileSync(join(tmpReshuffle, 'media/manifest.json'), 'utf8')).shards;
    assert.equal(new2Shards.length, 2);
    for (const s of old3Contents) writeFileSync(join(tmpReshuffle, s.rel), s.text, 'utf8');

    // Primary points ONLY to new 2 shards -> c1 stays deleted, 4 items intact, buildGallery sweeps stale 3 shards
    assert.deepEqual(Object.keys(loadMediaManifest(tmpReshuffle).files).sort(), ['media/styles/c2.jpg', 'media/styles/c3.jpg', 'media/styles/c4.jpg', 'media/styles/c5.jpg']);
    await buildGallery({ rootDir: tmpReshuffle, skipDownload: true, shardLimit: 2 });
    assert.equal(readdirSync(join(tmpReshuffle, 'media/manifest.d')).length, 2);
    assert.equal(verifyGalleryConsistency(tmpReshuffle).ok, true);
  } finally {
    rmSync(tmpReshuffle, { recursive: true, force: true });
  }

  // Case 3: Expansion crash (2 -> 3, c3.jpg on disk + unreferenced shards + .tmp written BEFORE primary rename) -> runPrecheck self-heals!
  const tmpExpand = makeTempDir();
  try {
    const { work } = initGitRepoWithBareOrigin(tmpExpand);
    mkdirSync(join(work, 'data/cards'), { recursive: true });
    mkdirSync(join(work, 'media/styles'), { recursive: true });
    mkdirSync(join(work, 'docs/official'), { recursive: true });
    writeFileSync(join(work, 'docs/official/snapshot.json'), JSON.stringify({
      schema_version: 1, fetched_at: new Date().toISOString(), status: 'ok', articles: [],
    }));
    writeFileSync(join(work, 'upstream/manifest.json'), JSON.stringify({
      sources: [{
        id: 'demo', repo: 'o/r', include: ['a.json'], sync: 'once', pinned_sha: sha1,
        license: 'MIT', private_only: false, kind: 'prompt',
        image_hosts: ['raw.githubusercontent.com'], preview_quota: 10, notes: 'test',
      }],
    }));
    writeFileSync(join(work, 'upstream/state.json'), JSON.stringify({
      sources: { demo: { sha: sha1, cards: 2, lexicon: 0 } },
    }));
    writeJsonl(join(work, 'data/cards/demo.jsonl'), [mkCard('c1'), mkCard('c2')]);
    writePreviewQueue(work, [mkQ('c1'), mkQ('c2')], { shardLimit: 2 });
    const dl = async (_u, dest) => { writeFileSync(dest, tinyJpg1); return dest; };
    const comp = async (_s, out) => { writeFileSync(out, tinyJpg1); return { bytes: tinyJpg1.length, width: 512, height: 512, origWidth: 512 }; };
    await buildGallery({ rootDir: work, shardLimit: 2, downloader: dl, compressor: comp });
    execFileSync('git', ['add', '-A'], { cwd: work, stdio: 'pipe' });
    execFileSync('git', ['commit', '-m', 'seed baseline'], { cwd: work, stdio: 'pipe' });
    execFileSync('git', ['push', 'origin', 'main'], { cwd: work, stdio: 'pipe' });

    // Simulate expansion crash: c3 added to cards & queue, c3.jpg written, new shards + .tmp written, primary NOT replaced yet
    writeFileSync(join(work, 'upstream/state.json'), JSON.stringify({
      sources: { demo: { sha: sha1, cards: 3, lexicon: 0 } },
    }));
    writeJsonl(join(work, 'data/cards/demo.jsonl'), [mkCard('c1'), mkCard('c2'), mkCard('c3')]);
    writePreviewQueue(work, [mkQ('c1'), mkQ('c2'), mkQ('c3')], { shardLimit: 2 });
    writeFileSync(join(work, 'media/styles/c3.jpg'), tinyJpg1);
    mkdirSync(join(work, 'media/manifest.d'), { recursive: true });
    writeFileSync(join(work, 'media/manifest.d/demo-p01-deadbeef1234.json'), '{"garbage":true}\n', 'utf8');
    writeFileSync(join(work, 'media/manifest.d/.demo-p02-deadbeef1234.json.999.tmp'), '{', 'utf8');

    // Daily runPrecheck MUST NOT set networkBlockedByCompliance=true; it self-heals via Step 5 buildGallery!
    const preRes = await runPrecheck({
      rootDir: work,
      skipPull: true,
      skipRemoteInbox: true,
      skipPush: true,
      homeDir: tmpExpand,
      localInboxDir: null,
      docsFetcher: () => '{"articles":[]}',
      galleryBuilder: (opts) => buildGallery({ ...opts, shardLimit: 2, downloader: dl, compressor: comp }),
      testRunner: () => ({ status: 0, stdout: '', stderr: '' }),
    });
    assert.equal(preRes.report.status, 'SILENT_OK', `precheck failed to self-heal: ${preRes.report.wake_reasons.join('; ')}`);
    assert.equal(preRes.report.wake_reasons.some((r) => r.includes('下载前 MJ 条款门禁失败')), false);
    assert.equal(Object.keys(loadMediaManifest(work).files).length, 3);
    assert.equal(readdirSync(join(work, 'media/manifest.d')).includes('demo-p01-deadbeef1234.json'), false);
    assert.equal(readdirSync(join(work, 'media/manifest.d')).includes('.demo-p02-deadbeef1234.json.999.tmp'), false);
    assert.equal(loadAllCards(work).find((c) => c.id === 'c3')?.preview, 'media/styles/c3.jpg');
    assert.equal(verifyGalleryConsistency(work).ok, true);

    // Tampering with a listed shard MUST halt writes & wake (never silently overwrite!)
    const activeShard = JSON.parse(readFileSync(join(work, 'media/manifest.json'), 'utf8')).shards[0];
    writeFileSync(join(work, activeShard), '{"tampered":true}\n', 'utf8');
    const tamperedRes = await runPrecheck({
      rootDir: work,
      skipPull: true,
      skipRemoteInbox: true,
      skipPush: true,
      homeDir: tmpExpand,
      localInboxDir: null,
      docsFetcher: () => '{"articles":[]}',
      galleryBuilder: (opts) => buildGallery({ ...opts, shardLimit: 2, downloader: dl, compressor: comp }),
      testRunner: () => ({ status: 0, stdout: '', stderr: '' }),
    });
    assert.equal(tamperedRes.report.status, 'WAKE');
    assert.ok(tamperedRes.report.wake_reasons.some((r) => r.includes('哈希校验失败')));
  } finally {
    rmSync(tmpExpand, { recursive: true, force: true });
  }
});

test('P1-1 & P1-2 r2: strict shard dir gates, Step-6 allowPendingQueuedMedia pin, and runPrecheck(skipPush:false) bare origin push guard', async () => {
  const tmp = makeTempDir();
  try {
    const { bare, work } = initGitRepoWithBareOrigin(tmp);
    const sha1 = 'a'.repeat(40);
    const tinyJpg = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x02, 0x00, 0x02, 0x00, 0x01, 0x01, 0x11, 0x00, 0xff, 0xd9]);
    const mkCard = (id) => ({
      id, title: `Card ${id}`, type: 'prompt', text: `portrait ${id}`, params: '--v 9',
      model_version: 'v9', prompt_provenance: 'verbatim',
      tags_zh: ['V9原生'], tags_en: ['v9'], use_cases: ['人像'],
      source: { repo: 'o/r', path: 'a.json', sha: sha1, url: 'https://github.com/o/r/blob/main/a.json', license: 'MIT' },
      preview: null, preview_note: 'V9 样图', verified_at: '2026-12-14',
    });
    const mkQ = (id) => ({
      source_id: 'demo', source_sha: sha1, card_id: id, bucket: 'styles',
      filename: `${id}.jpg`, image_index: 0,
      source_url: `https://raw.githubusercontent.com/o/r/main/${id}.jpg`, priority: 10,
    });
    const dl = async (_u, dest) => { writeFileSync(dest, tinyJpg); return dest; };
    const comp = async (_s, out) => { writeFileSync(out, tinyJpg); return { bytes: tinyJpg.length, width: 512, height: 512, origWidth: 512 }; };
    const bareHead = () => execFileSync('git', ['--git-dir', bare, 'rev-parse', 'refs/heads/main'], { encoding: 'utf8' }).trim();
    const bareTreeFiles = () => execFileSync('git', ['--git-dir', bare, 'ls-tree', '-r', '--name-only', 'refs/heads/main'], { encoding: 'utf8' })
      .trim().split(/\r?\n/).filter(Boolean);

    mkdirSync(join(work, 'data/cards'), { recursive: true });
    mkdirSync(join(work, 'media/styles'), { recursive: true });
    mkdirSync(join(work, 'docs/official'), { recursive: true });
    writeFileSync(join(work, 'docs/official/snapshot.json'), JSON.stringify({
      schema_version: 1, fetched_at: new Date().toISOString(), status: 'ok', articles: [],
    }));
    writeFileSync(join(work, 'upstream/manifest.json'), JSON.stringify({
      sources: [{
        id: 'demo', repo: 'o/r', include: ['a.json'], sync: 'once', pinned_sha: sha1,
        license: 'MIT', private_only: false, kind: 'prompt',
        image_hosts: ['raw.githubusercontent.com'], preview_quota: 10, notes: 'test',
      }],
    }));
    writeFileSync(join(work, 'upstream/state.json'), JSON.stringify({
      sources: { demo: { sha: sha1, cards: 2, lexicon: 0 } },
    }));
    writeJsonl(join(work, 'data/cards/demo.jsonl'), [mkCard('c1'), mkCard('c2')]);
    writePreviewQueue(work, [mkQ('c1'), mkQ('c2')], { shardLimit: 2 });
    await buildGallery({ rootDir: work, shardLimit: 2, downloader: dl, compressor: comp });
    execFileSync('git', ['add', '-A'], { cwd: work, stdio: 'pipe' });
    execFileSync('git', ['commit', '-m', 'seed baseline'], { cwd: work, stdio: 'pipe' });
    execFileSync('git', ['push', 'origin', 'main'], { cwd: work, stdio: 'pipe' });
    const baseHead = bareHead();

    // Case 1 (P1-1): media/manifest.d/x.jpg & media/manifest.d/sub/y.jpg MUST fail all strict gates,
    // return WAKE with NO push to bare origin, and preserve files untouched on disk!
    mkdirSync(join(work, 'media/manifest.d/sub'), { recursive: true });
    writeFileSync(join(work, 'media/manifest.d/x.jpg'), Buffer.alloc(160 * 1024, 0xaa));
    writeFileSync(join(work, 'media/manifest.d/sub/y.jpg'), tinyJpg);

    assert.equal(isMechanicalAllowedPath('media/manifest.d/x.jpg', { rootDir: work }), false);
    assert.equal(isMechanicalAllowedPath('media/manifest.d/sub/y.jpg', { rootDir: work }), false);
    assert.ok(checkNoMjViolations(work).errors.length > 0);
    assert.ok(checkReadmeAndMedia(work).errors.length > 0);
    assert.equal(verifyGalleryConsistency(work).ok, false);

    const jpgRes = await runPrecheck({
      rootDir: work,
      skipPull: true,
      skipRemoteInbox: true,
      skipPush: false,
      homeDir: tmp,
      localInboxDir: null,
      tokenProvider: () => 'local-bare-test-token',
      docsFetcher: () => '{"articles":[]}',
      galleryBuilder: (opts) => buildGallery({ ...opts, shardLimit: 2, downloader: dl, compressor: comp }),
      testRunner: () => ({ status: 0, stdout: '', stderr: '' }),
    });
    assert.equal(jpgRes.report.status, 'WAKE');
    assert.equal(jpgRes.exitCode, 0);
    assert.equal(jpgRes.report.push.pushed, false);
    assert.equal(bareHead(), baseHead, 'bare origin MUST NOT receive any commit when x.jpg/sub/y.jpg exist');
    assert.equal(existsSync(join(work, 'media/manifest.d/x.jpg')), true, 'unrecognized x.jpg must be preserved');
    assert.equal(existsSync(join(work, 'media/manifest.d/sub/y.jpg')), true, 'unrecognized sub/y.jpg must be preserved');
    rmSync(join(work, 'media/manifest.d/x.jpg'), { force: true });
    rmSync(join(work, 'media/manifest.d/sub'), { recursive: true, force: true });

    // Same strict rejection for data/preview-queue.d/x.jpg
    mkdirSync(join(work, 'data/preview-queue.d'), { recursive: true });
    writeFileSync(join(work, 'data/preview-queue.d/x.jpg'), tinyJpg);
    assert.ok(checkNoMjViolations(work).errors.length > 0);
    assert.ok(checkReadmeAndMedia(work).errors.length > 0);
    assert.equal(verifyGalleryConsistency(work).ok, false);
    const qJpgRes = await runPrecheck({
      rootDir: work,
      skipPull: true,
      skipRemoteInbox: true,
      skipPush: false,
      homeDir: tmp,
      localInboxDir: null,
      tokenProvider: () => 'local-bare-test-token',
      docsFetcher: () => '{"articles":[]}',
      galleryBuilder: (opts) => buildGallery({ ...opts, shardLimit: 2, downloader: dl, compressor: comp }),
      testRunner: () => ({ status: 0, stdout: '', stderr: '' }),
    });
    assert.equal(qJpgRes.report.status, 'WAKE');
    assert.equal(qJpgRes.report.push.pushed, false);
    assert.equal(bareHead(), baseHead);
    assert.equal(existsSync(join(work, 'data/preview-queue.d/x.jpg')), true);
    rmSync(join(work, 'data/preview-queue.d/x.jpg'), { force: true });

    // Case 2 (P1-2): Unreferenced valid shards + own .tmp with NO upstream change (needsRebuild=false)
    // MUST be swept BEFORE commit/push; bare origin MUST NOT contain any of these garbage files!
    mkdirSync(join(work, 'media/manifest.d'), { recursive: true });
    mkdirSync(join(work, 'data/preview-queue.d'), { recursive: true });
    const mmGarbage = 'media/manifest.d/demo-p01-deadbeef1234.json';
    const mmTmp = 'media/manifest.d/.demo-p02-deadbeef1234.json.999.tmp';
    const mmPrimaryTmp = 'media/manifest.json.999.tmp';
    const qGarbage = 'data/preview-queue.d/demo-p01-deadbeef1234.json';
    const qTmp = 'data/preview-queue.d/.demo-p02-deadbeef1234.json.999.tmp';
    const qPrimaryTmp = 'data/preview-queue.json.999.tmp';
    for (const rel of [mmGarbage, mmTmp, mmPrimaryTmp, qGarbage, qTmp, qPrimaryTmp]) {
      writeFileSync(join(work, rel), '{}\n', 'utf8');
    }
    // Strict Step 6 gates reject them before cleanup
    assert.ok(checkNoMjViolations(work).errors.length > 0);
    assert.ok(checkReadmeAndMedia(work).errors.length > 0);
    assert.equal(verifyGalleryConsistency(work).ok, false);

    const gcRes = await runPrecheck({
      rootDir: work,
      skipPull: true,
      skipRemoteInbox: true,
      skipPush: false,
      homeDir: tmp,
      localInboxDir: null,
      tokenProvider: () => 'local-bare-test-token',
      docsFetcher: () => '{"articles":[]}',
      galleryBuilder: (opts) => buildGallery({ ...opts, shardLimit: 2, downloader: dl, compressor: comp }),
      testRunner: () => ({ status: 0, stdout: '', stderr: '' }),
    });
    assert.equal(gcRes.report.status, 'SILENT_OK', `unexpected wake: ${gcRes.report.wake_reasons.join('; ')}`);
    assert.equal(gcRes.exitCode, 2);
    assert.equal(gcRes.report.push.pushed, false);
    assert.equal(bareHead(), baseHead, 'garbage-only cleanup must not push a garbage commit to bare origin');
    for (const rel of [mmGarbage, mmTmp, mmPrimaryTmp, qGarbage, qTmp, qPrimaryTmp]) {
      assert.equal(existsSync(join(work, rel)), false, `garbage should have been swept: ${rel}`);
    }
    const bareFilesAfterGc = bareTreeFiles();
    for (const rel of [mmGarbage, mmTmp, mmPrimaryTmp, qGarbage, qTmp, qPrimaryTmp]) {
      assert.equal(bareFilesAfterGc.includes(rel), false);
    }

    // Case 3: Normal expansion (2 -> 3 items, creating sharded manifest & queue) with skipPush:false
    // MUST succeed SILENT_OK and push primary + listed shards to bare origin (without any leftover garbage)!
    writeFileSync(join(work, 'upstream/state.json'), JSON.stringify({
      sources: { demo: { sha: sha1, cards: 3, lexicon: 0 } },
    }));
    writeJsonl(join(work, 'data/cards/demo.jsonl'), [mkCard('c1'), mkCard('c2'), mkCard('c3')]);
    writePreviewQueue(work, [mkQ('c1'), mkQ('c2'), mkQ('c3')], { shardLimit: 2 });
    writeFileSync(join(work, mmGarbage), '{}\n', 'utf8');
    writeFileSync(join(work, mmTmp), '{}\n', 'utf8');

    const expandRes = await runPrecheck({
      rootDir: work,
      skipPull: true,
      skipRemoteInbox: true,
      skipPush: false,
      homeDir: tmp,
      localInboxDir: null,
      tokenProvider: () => 'local-bare-test-token',
      docsFetcher: () => '{"articles":[]}',
      galleryBuilder: (opts) => buildGallery({ ...opts, shardLimit: 2, downloader: dl, compressor: comp }),
      testRunner: () => ({ status: 0, stdout: '', stderr: '' }),
    });
    assert.equal(expandRes.report.status, 'SILENT_OK', `expansion failed: ${expandRes.report.wake_reasons.join('; ')}`);
    assert.equal(expandRes.exitCode, 2);
    assert.equal(expandRes.report.push.pushed, true);
    const expandedHead = bareHead();
    assert.notEqual(expandedHead, baseHead, 'normal expansion must push a new commit to bare origin');
    const bareFilesExpanded = bareTreeFiles();
    const activeMmShards = JSON.parse(readFileSync(join(work, 'media/manifest.json'), 'utf8')).shards;
    const activeQShards = JSON.parse(readFileSync(join(work, 'data/preview-queue.json'), 'utf8')).shards;
    assert.equal(activeMmShards.length, 2);
    assert.equal(activeQShards.length, 2);
    for (const s of [...activeMmShards, ...activeQShards]) {
      assert.equal(bareFilesExpanded.includes(s), true, `bare origin missing active shard: ${s}`);
    }
    assert.equal(bareFilesExpanded.includes('media/styles/c3.jpg'), true);
    assert.equal(bareFilesExpanded.includes(mmGarbage), false);
    assert.equal(bareFilesExpanded.includes(mmTmp), false);

    // Case 4: Pin allowPendingQueuedMedia to Step 0a ONLY; Step 6 MUST remain strict!
    // Unregistered c4.jpg matches a valid non-MJ queue entry: Step 0a tolerates it so Step 5 runs,
    // but if Step 5 fails to register c4.jpg, Step 6 strict checkNoMjViolations MUST block commit & push.
    writeJsonl(join(work, 'data/cards/demo.jsonl'), [mkCard('c1'), mkCard('c2'), mkCard('c3'), mkCard('c4')]);
    writePreviewQueue(work, [mkQ('c1'), mkQ('c2'), mkQ('c3'), mkQ('c4')], { shardLimit: 2 });
    writeFileSync(join(work, 'media/styles/c4.jpg'), tinyJpg);

    assert.deepEqual(checkNoMjViolations(work, { allowPendingQueuedMedia: true }).errors, []);
    assert.ok(
      checkNoMjViolations(work).errors.some((e) => e.includes('media/styles/c4.jpg')),
      'strict default checkNoMjViolations must reject unregistered c4.jpg',
    );
    let galleryCalled = false;
    const step6StrictRes = await runPrecheck({
      rootDir: work,
      skipPull: true,
      skipRemoteInbox: true,
      skipPush: false,
      homeDir: tmp,
      localInboxDir: null,
      tokenProvider: () => 'local-bare-test-token',
      docsFetcher: () => '{"articles":[]}',
      galleryBuilder: async () => {
        galleryCalled = true;
        return { downloaded: 0, skipped: 3, failed: 0, failedBySource: {}, totalMediaCount: 3, totalMediaMB: '0.01' };
      },
      testRunner: () => ({ status: 0, stdout: '', stderr: '' }),
    });
    assert.equal(galleryCalled, true, 'Step 0a allowPendingQueuedMedia should allow Step 5 recovery attempt');
    assert.equal(step6StrictRes.report.status, 'WAKE');
    assert.equal(step6StrictRes.exitCode, 0);
    assert.ok(
      step6StrictRes.report.wake_reasons.some((r) => r.includes('MJ 条款门禁失败') && r.includes('media/styles/c4.jpg')),
      `Step 6 strict MJ check must report c4.jpg, got: ${step6StrictRes.report.wake_reasons.join('; ')}`,
    );
    assert.equal(step6StrictRes.report.push.pushed, false);
    assert.equal(bareHead(), expandedHead, 'Step 6 strict failure must prevent pushing to bare origin');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('P2-1 preflight mivo multi-card sref three-stage rule: allows 8.2+sv4 and null-only, blocks null+sv4 and pure sv4', () => {
  const rules = extractMjRules();
  const ability = JSON.parse(readFileSync(MIVO_ABILITY_FIXTURE_PATH, 'utf8'));
  const repoIdx = buildCardsSrefIndex(ROOT_DIR);

  // 1. 8.2 + sv4: MUST pass (real repo cards jf-sref-3173356426, jf-sref-2997587406, jf-sref-2820473532)
  for (const code of ['3173356426', '2997587406', '2820473532']) {
    const res = preflightForMivo(`a lighthouse at dusk --sref ${code} --ar 2:3`, {
      ability,
      rules,
      cardsIndex: repoIdx,
    });
    assert.equal(res.ok, true, `V8.2+sv4 code ${code} should pass but failed: ${res.errors.join('; ')}`);
    assert.equal(res.exitCode, 0);
  }

  // 2. null + sv4 (no 8.2): MUST block with exitCode 1 and version info (real repo codes from 47-code audit)
  for (const code of ['2063895279', '296159611']) {
    const res = preflightForMivo(`portrait --sref ${code}`, {
      ability,
      rules,
      cardsIndex: repoIdx,
    });
    assert.equal(res.ok, false, `null+sv4 code ${code} must be blocked`);
    assert.equal(res.exitCode, 1);
    assert.ok(res.errors.some((e) => e.includes('sv4')), `error must mention sv4: ${res.errors.join('; ')}`);
  }

  // 3. null only: MUST preserve original single-null-card pass behavior (real repo code blg-sref-3681152159)
  const nullOnly = preflightForMivo('portrait --sref 3681152159', { ability, rules, cardsIndex: repoIdx });
  assert.equal(nullOnly.ok, true);
  assert.equal(nullOnly.exitCode, 0);

  // 4. pure sv4: MUST still be blocked
  const pureSv4 = preflightForMivo('portrait --sref 3888887470', { ability, rules, cardsIndex: repoIdx });
  assert.equal(pureSv4.ok, false);
  assert.equal(pureSv4.exitCode, 1);
  assert.ok(pureSv4.errors.some((e) => e.includes('sv4')));

  // Synthetic offline index verifying all four combinations
  const synIdx = buildCardsSrefIndex([
    { id: 'sv4-a', type: 'sref', params: '--sref 555001', sref_version: '4' },
    { id: 'v82-a', type: 'sref', params: '--sref 555001', sref_version: '8.2' },
    { id: 'sv4-b', type: 'sref', params: '--sref 555002', sref_version: '4' },
    { id: 'null-b', type: 'sref', params: '--sref 555002', sref_version: null },
    { id: 'sv4-c1', type: 'sref', params: '--sref 555003', sref_version: '4' },
    { id: 'sv4-c2', type: 'sref', params: '--sref 555003', sref_version: '4' },
    { id: 'null-d1', type: 'sref', params: '--sref 555004', sref_version: null },
    { id: 'null-d2', type: 'sref', params: '--sref 555004', sref_version: null },
  ]);
  const r82 = preflightForMivo('portrait --sref 555001', { ability, rules, cardsIndex: synIdx });
  assert.equal(r82.ok, true);
  assert.equal(r82.exitCode, 0);
  assert.equal(r82.warnings.length, 0);

  const rNullSv4 = preflightForMivo('portrait --sref 555002', { ability, rules, cardsIndex: synIdx });
  assert.equal(rNullSv4.ok, false);
  assert.equal(rNullSv4.exitCode, 1);
  assert.ok(rNullSv4.errors.some((e) => e.includes('sv4')));

  const rAllSv4 = preflightForMivo('portrait --sref 555003', { ability, rules, cardsIndex: synIdx });
  assert.equal(rAllSv4.ok, false);
  assert.equal(rAllSv4.exitCode, 1);
  assert.ok(rAllSv4.errors.some((e) => e.includes('sv4')));

  const rAllNull = preflightForMivo('portrait --sref 555004', { ability, rules, cardsIndex: synIdx });
  assert.equal(rAllNull.ok, true);
  assert.equal(rAllNull.exitCode, 0);
});

test('P2-2 readme wall excludes sv4 even when data/mine references it, and requires channel=mivo & matching engine_version', () => {
  const tmp = makeTempDir();
  try {
    mkdirSync(join(tmp, 'upstream'), { recursive: true });
    mkdirSync(join(tmp, 'docs/spec'), { recursive: true });
    mkdirSync(join(tmp, 'media/styles'), { recursive: true });
    writeFileSync(
      join(tmp, 'docs/spec/00-overview.md'),
      readFileSync(join(ROOT_DIR, 'docs/spec/00-overview.md'), 'utf8'),
      'utf8',
    );
    writeFileSync(join(tmp, 'upstream/manifest.json'), JSON.stringify({
      sources: [{
        id: 'jokerfree-sref', repo: 'jokerfree/Midjourney-SREF', include: ['data/srefs.json'],
        sync: 'once', pinned_sha: 'a'.repeat(40), license: null, private_only: true,
        kind: 'sref', image_hosts: [], preview_quota: 10, preview_quota_v82: 10, notes: 'test',
      }],
    }));
    writeFileSync(join(tmp, 'upstream/state.json'), JSON.stringify({ schema_version: 1, sources: {} }));

    const tinyJpg = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x01, 0x00, 0x01, 0x00, 0x01, 0x01, 0x11, 0x00, 0xff, 0xd9]);
    for (const f of ['jf-sref-3888887470.jpg', 'jf-sref-wrongver.jpg', 'jf-sref-verified-ok.jpg', 'jf-sref-10000.jpg']) {
      writeFileSync(join(tmp, 'media/styles', f), tinyJpg);
    }
    writeMediaManifest(tmp, {
      schema_version: 1,
      files: {
        'media/styles/jf-sref-3888887470.jpg': { source_id: 'jokerfree-sref', card_id: 'jf-sref-3888887470', bytes: tinyJpg.length, orig_width: 256, width: 256 },
        'media/styles/jf-sref-wrongver.jpg': { source_id: 'jokerfree-sref', card_id: 'jf-sref-wrongver', bytes: tinyJpg.length, orig_width: 256, width: 256 },
        'media/styles/jf-sref-verified-ok.jpg': { source_id: 'jokerfree-sref', card_id: 'jf-sref-verified-ok', bytes: tinyJpg.length, orig_width: 256, width: 256 },
        'media/styles/jf-sref-10000.jpg': { source_id: 'jokerfree-sref', card_id: 'jf-sref-10000', bytes: tinyJpg.length, orig_width: 256, width: 256 },
      },
    });

    const baseSrc = { repo: 'jokerfree/Midjourney-SREF', path: 'data/srefs.json', sha: 'a'.repeat(40), url: 'https://github.com/jokerfree/Midjourney-SREF', license: null };
    writeJsonl(join(tmp, 'data/cards/jokerfree-sref.jsonl'), [
      {
        id: 'jf-sref-3888887470', title: 'SV4 Card', type: 'sref', text: 'portrait', params: '--sref 3888887470',
        model_version: 'unknown', sref_version: '4', prompt_provenance: 'verbatim',
        tags_zh: [], tags_en: [], use_cases: ['风格码'], source: baseSrc,
        preview: 'media/styles/jf-sref-3888887470.jpg', preview_note: '旧版码样图（sv4，MJ 8.2 不可复现）', verified_at: '2026-12-14', favs: 99999,
      },
      {
        id: 'jf-sref-wrongver', title: 'Verified on 7 Only', type: 'sref', text: 'portrait', params: '--sref 777',
        model_version: 'unknown', sref_version: null, prompt_provenance: 'verbatim',
        tags_zh: [], tags_en: [], use_cases: ['风格码'], source: baseSrc,
        preview: 'media/styles/jf-sref-wrongver.jpg', preview_note: '版本未知样图', verified_at: '2026-12-14', favs: 500,
      },
      {
        id: 'jf-sref-verified-ok', title: 'Verified on 8.2', type: 'sref', text: 'portrait', params: '--sref 888',
        model_version: 'unknown', sref_version: null, prompt_provenance: 'verbatim',
        tags_zh: [], tags_en: [], use_cases: ['风格码'], source: baseSrc,
        preview: 'media/styles/jf-sref-verified-ok.jpg', preview_note: '版本未知样图', verified_at: '2026-12-14', favs: 10,
      },
      {
        id: 'jf-sref-10000', title: 'Fresh V82', type: 'sref', text: 'portrait', params: '--sref 10000 --v 8.2',
        model_version: 'v8', sref_version: '8.2', prompt_provenance: 'verbatim',
        tags_zh: [], tags_en: [], use_cases: ['风格码'], source: baseSrc,
        preview: 'media/styles/jf-sref-10000.jpg', preview_note: 'V8.2 样图', verified_at: '2026-12-14', favs: 0,
      },
    ]);
    // data/mine references sv4 card (MUST still be excluded from README wall!), wrong engine_version (excluded), and valid 8.2 verified (included)
    writeJsonl(join(tmp, 'data/mine/2026-12.jsonl'), [
      {
        id: 'mine-sv4', title: 'Mine SV4', type: 'prompt', text: 'portrait', params: '--sref 3888887470',
        model_version: 'v8', tags_zh: [], tags_en: [], use_cases: [], source: baseSrc,
        preview: 'media/styles/jf-sref-10000.jpg', verified_at: '2026-12-14',
        channel: 'mivo', engine_version: '8.2', card_id: 'jf-sref-3888887470',
      },
      {
        id: 'mine-v7', title: 'Mine V7', type: 'prompt', text: 'portrait', params: '--sref 777',
        model_version: 'v7', tags_zh: [], tags_en: [], use_cases: [], source: baseSrc,
        preview: 'media/styles/jf-sref-10000.jpg', verified_at: '2026-12-14',
        channel: 'mivo', engine_version: '7', card_id: 'jf-sref-wrongver',
      },
      {
        id: 'mine-ok', title: 'Mine OK', type: 'prompt', text: 'portrait', params: '--sref 888',
        model_version: 'v8', tags_zh: [], tags_en: [], use_cases: [], source: baseSrc,
        preview: 'media/styles/jf-sref-10000.jpg', verified_at: '2026-12-14',
        channel: 'mivo', engine_version: '8.2', card_id: 'jf-sref-verified-ok',
      },
    ]);

    renderGalleryAndReadme({ rootDir: tmp });
    const readmeText = readFileSync(join(tmp, 'README.md'), 'utf8');
    const wallStart = readmeText.indexOf('## 2. 风格墙');
    const wallEnd = readmeText.indexOf('## 3. 视频帧墙');
    const wallText = readmeText.slice(wallStart, wallEnd);

    assert.equal(wallText.includes('jf-sref-3888887470'), false);
    assert.equal(wallText.includes('jf-sref-wrongver'), false);
    assert.ok(wallText.includes('jf-sref-verified-ok'));
    assert.ok(wallText.includes('jf-sref-10000'));
    assert.deepEqual(checkReadmeAndMedia(tmp).errors, []);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('P2-3 preflight mivo rejects --video/--video-mode and duplicate version flags (--v 8.2 --v 9)', () => {
  const ability = JSON.parse(readFileSync(MIVO_ABILITY_FIXTURE_PATH, 'utf8'));
  const cardsIndex = new Map();

  // 1. CLI --video and --video-mode with --target mivo MUST exit 1 with Mivo video unavailable message
  for (const flag of ['--video', '--video-mode']) {
    const cliVid = spawnSync('node', [
      join(ROOT_DIR, 'scripts/preflight.mjs'),
      flag,
      '--target', 'mivo',
      '--ability', MIVO_ABILITY_FIXTURE_PATH,
      '--json',
      'a cat',
    ], { encoding: 'utf8' });
    assert.equal(cliVid.status, 1, `${flag} should exit 1`);
    const parsed = JSON.parse(cliVid.stdout);
    assert.equal(parsed.ok, false);
    assert.ok(parsed.errors.some((e) => e.includes('Mivo 的 MJ 视频当前不可用')));
  }

  // Programmatic video=true and in-prompt video flag (--motion low)
  const progVid = preflightForMivo('a cat', { ability, cardsIndex, video: true });
  assert.equal(progVid.ok, false);
  assert.equal(progVid.exitCode, 1);
  assert.ok(progVid.errors.some((e) => e.includes('Mivo 的 MJ 视频当前不可用')));

  const promptVid = preflightForMivo('a cat --motion low', { ability, cardsIndex });
  assert.equal(promptVid.ok, false);
  assert.ok(promptVid.errors.some((e) => e.includes('Mivo 的 MJ 视频当前不可用')));

  // 2. Duplicate version flags MUST exit 1
  for (const dupPrompt of ['a cat --v 8.2 --v 9', 'a cat --v 8.2 --version 8.2', 'a cat --v 8.2 --niji 7']) {
    const res = preflightForMivo(dupPrompt, { ability, cardsIndex });
    assert.equal(res.ok, false, `${dupPrompt} should fail`);
    assert.equal(res.exitCode, 1);

    const cliDup = spawnSync('node', [
      join(ROOT_DIR, 'scripts/preflight.mjs'),
      '--target', 'mivo',
      '--ability', MIVO_ABILITY_FIXTURE_PATH,
      '--json',
      dupPrompt,
    ], { encoding: 'utf8' });
    assert.equal(cliDup.status, 1);
  }
});

test('P2-4 query parseTarget splits on last hyphen for mj-web and rejects unknown channels or empty versions', () => {
  assert.deepEqual(parseTarget('mivo-8.2'), { channel: 'mivo', version: '8.2' });
  assert.deepEqual(parseTarget('mj-web-9'), { channel: 'mj-web', version: '9' });
  assert.deepEqual(parseTarget('mj-web-8.2'), { channel: 'mj-web', version: '8.2' });

  for (const bad of ['other-8.2', 'mivo-', 'mj-web-', '-8.2', 'bare']) {
    assert.throws(() => parseTarget(bad), /非法 --target/);
    const cliBad = spawnSync('node', [
      join(ROOT_DIR, 'scripts/query.mjs'),
      'portrait', '--target', bad,
    ], { encoding: 'utf8' });
    assert.equal(cliBad.status, 1, `bad target ${bad} should exit 1`);
  }

  // Verify mj-web-9 matches data/mine record with channel='mj-web', engine_version='9'
  const tmp = makeTempDir();
  try {
    mkdirSync(join(tmp, 'docs/spec'), { recursive: true });
    writeFileSync(
      join(tmp, 'docs/spec/00-overview.md'),
      readFileSync(join(ROOT_DIR, 'docs/spec/00-overview.md'), 'utf8'),
      'utf8',
    );
    const baseSrc = { repo: 'o/r', path: 'a.json', sha: 'a'.repeat(40), url: 'https://github.com/o/r', license: null };
    writeJsonl(join(tmp, 'data/cards/demo.jsonl'), [
      {
        id: 'c-web-verified', title: 'Portrait Web', type: 'sref', text: 'portrait', params: '--sref 999',
        model_version: 'v8', sref_version: '8.2', prompt_provenance: 'verbatim',
        tags_zh: ['人像'], tags_en: ['portrait'], use_cases: ['人像'],
        source: baseSrc, preview: null, preview_note: null, verified_at: '2026-12-14', favs: 0,
      },
    ]);
    writeJsonl(join(tmp, 'data/mine/2026-12.jsonl'), [
      {
        id: 'mine-web-1', title: 'Mine Web', type: 'prompt', text: 'coast', params: '--sref 999 --v 9',
        model_version: 'v9', tags_zh: [], tags_en: [], use_cases: [],
        source: baseSrc, preview: null, preview_note: null, verified_at: '2026-12-14',
        channel: 'mj-web', engine_version: '9', card_id: 'c-web-verified', confirmed: true, source_kind: 'native',
      },
    ]);
    const res = queryResources('portrait', { type: 'sref', target: 'mj-web-9', rootDir: tmp });
    assert.equal(res.results[0].id, 'c-web-verified');
    assert.equal(res.results[0].compat, '已实测');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('SC12 受管文件 ≤1,000,000 B: all managed data/** and media/**/*.json files stay within 1,000,000 bytes', () => {
  const MAX_BYTES = 1_000_000;
  const oversized = [];
  for (const file of walkFiles(join(ROOT_DIR, 'data'))) {
    const sz = statSync(file).size;
    if (sz > MAX_BYTES) oversized.push(`${file} (${sz} B)`);
  }
  for (const file of walkFiles(join(ROOT_DIR, 'media')).filter((f) => f.endsWith('.json'))) {
    const sz = statSync(file).size;
    if (sz > MAX_BYTES) oversized.push(`${file} (${sz} B)`);
  }
  assert.deepEqual(oversized, [], `发现超过 1,000,000 B 的受管文件：${oversized.join(', ')}`);

  // Real repo sharded manifest & queue pass full consistency check
  const cons = verifyGalleryConsistency(ROOT_DIR, { checkHashes: false });
  assert.equal(cons.ok, true, `real repo gallery consistency failed: ${cons.errors.join('; ')}`);
});

test('r3 P2: verifyCardsAndGallerySync(rootDir) 1-arg call passes on sharded repo', () => {
  const realSync = verifyCardsAndGallerySync(ROOT_DIR);
  assert.equal(realSync.ok, true, `1-arg verifyCardsAndGallerySync(ROOT_DIR) failed: ${realSync.errors.join('; ')}`);
  assert.deepEqual(realSync.errors, []);
});

test('#33 Nereo isolates invalid verbatim prompts before queuing media and restores corrected cases', async () => {
  const rootDir = makeTempDir();
  const source = { id: 'nereo-v9-prompts', repo: 'demo/nereo', sync: 'daily' };
  const bad = { id: '055', prompt: 'A harbor --v 9\nStep 2: animate the waves', media_local: 'assets/55.jpg' };
  const good = { id: '059', prompt: 'A mountain --v 9', media_local: 'assets/59.jpg' };
  const run = (revision, cases, sourceId = source.id) => syncUpstreams({
    rootDir, sourceId, shaProvider: () => revision.repeat(40),
    parsers: {
      [source.id]: (src, sha, date, manifest) => parseNereo(src, sha, date, manifest, { rawJson: { cases } }),
      other: () => { throw new Error('other failed'); },
    },
  });
  const checkIds = (ids) => {
    assert.deepEqual(loadAllCards(rootDir).map(c => c.id), ids);
    assert.deepEqual(loadPreviewQueue(rootDir).items.map(m => m.card_id), ids);
  };
  try {
    mkdirSync(join(rootDir, 'upstream'));
    writeFileSync(join(rootDir, 'upstream/manifest.json'), JSON.stringify({ sources: [source, { id: 'other', repo: 'demo/other' }] }));
    const mixed = await run('a', [bad, good]);
    assert.deepEqual(mixed.errors, []);
    checkIds(['nereo-059']);
    assert.equal(mixed.summary[0].rejected[0].id, 'nereo-055');
    assert.match(mixed.summary[0].rejected[0].reason, /--v/);
    const fixed = { ...bad, prompt: 'A harbor --v 9' };
    const aborted = await run('b', [fixed, good], null);
    assert.deepEqual(aborted.errors, ['other: other failed']);
    checkIds(['nereo-059']);
    assert.deepEqual((await run('b', [fixed, good])).errors, []);
    checkIds(['nereo-055', 'nereo-059']);
    assert.equal((await run('c', [bad])).errors.length, 1);
    checkIds(['nereo-055', 'nereo-059']);
    assert.deepEqual((await run('d', [bad, good])).errors, []);
    checkIds(['nereo-059']);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});
