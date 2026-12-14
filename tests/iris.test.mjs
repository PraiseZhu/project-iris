import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  ROOT_DIR, buildGitAuthEnv, clearIrisAppTokenCache, curlDownload, curlText,
  detectModelVersion, downloadFileSafeAsync, extractMjRules,
  extractParamsFromPrompt, fetchTextSafeAsync, getIrisAppToken,
  isAllowedAssetUrl, isAllowedOfficialDocsUrl, isBlockedMjHost,
  loadAllCards, loadAllLexicon, matchIncludeGlob, walkFiles, writeJsonl,
} from '../scripts/lib/common.mjs';
import { validateManifestObject } from '../scripts/validate-manifest.mjs';
import { validateCardRecord, validateDataDir } from '../scripts/validate-cards.mjs';
import { checkNoMjViolations } from '../scripts/check-no-mj.mjs';
import { checkReadmeAndMedia } from '../scripts/check-readme.mjs';
import { hasPermutationSyntax, preflightPrompt } from '../scripts/preflight.mjs';
import { queryResources } from '../scripts/query.mjs';
import { createInboxEntry } from '../scripts/intake.mjs';
import { buildGallery, renderGalleryAndReadme } from '../scripts/build-gallery.mjs';
import { fetchOfficialDocsSnapshot, htmlToPlainText } from '../scripts/fetch-official-docs.mjs';
import { syncUpstreams } from '../scripts/sync-upstream.mjs';
import {
  checkDailyUpstreamChanges, classifySshFailure, collectInboxes,
  isMechanicalAllowedPath, pushWithAppToken, runPrecheck,
  verifyMechanicalPushSafe,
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
    writeFileSync(join(fakeLocalInbox, 'item-from-fake-home/entry.json'), '{"ok":true}\n');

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
