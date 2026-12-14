import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  ROOT_DIR, assertSafeCurlArgs, buildGitAuthEnv, clearIrisAppTokenCache, curlDownload, curlText,
  detectModelVersion, downloadFileSafeAsync, extractMjRules,
  extractParamsFromPrompt, fetchTextSafeAsync, getIrisAppToken,
  isAllowedAssetUrl, isAllowedOfficialDocsUrl, isBlockedMjHost,
  loadAllCards, loadAllLexicon, matchIncludeGlob, sha256File, walkFiles, writeJsonl,
} from '../scripts/lib/common.mjs';
import { validateManifestObject } from '../scripts/validate-manifest.mjs';
import {
  hasConcatenatedSourcePath, validateCardRecord, validateDataDir, validateLexiconRecord,
} from '../scripts/validate-cards.mjs';
import { checkNoMjViolations, scanScriptContentForMjViolations } from '../scripts/check-no-mj.mjs';
import { checkReadmeAndMedia } from '../scripts/check-readme.mjs';
import { hasPermutationSyntax, preflightPrompt } from '../scripts/preflight.mjs';
import { queryResources } from '../scripts/query.mjs';
import { createInboxEntry } from '../scripts/intake.mjs';
import {
  buildGallery, findPendingGalleryItems, renderGalleryAndReadme,
  verifyCardsAndGallerySync, verifyGalleryConsistency,
} from '../scripts/build-gallery.mjs';
import { fetchOfficialDocsSnapshot, htmlToPlainText } from '../scripts/fetch-official-docs.mjs';
import { syncUpstreams } from '../scripts/sync-upstream.mjs';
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

  // #14: --tile x only valid on V9, rejected on V8.2
  assert.equal(preflightPrompt('pattern --v 9 --tile x', { rules }).ok, true);
  assert.equal(preflightPrompt('pattern --v 8.2 --tile x', { rules }).ok, false);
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
      imagePath: sampleImg,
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
    const created = createInboxEntry({ prompt: 'clean v9 --v 9', imagePath: img, device: 'm4' }, { rootDir: workRoot });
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
  assert.ok(editorMd.includes('不要点 Vary') && editorMd.includes('"Remix"'));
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
