#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import {
  cpSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ROOT_DIR, buildGhAuthEnv, buildGitAuthEnv, getIrisAppToken, ghApiJson,
  loadManifest, loadState, matchIncludeGlob, saveState, sha256File, walkFiles,
} from './lib/common.mjs';
import { fetchOfficialDocsSnapshot } from './fetch-official-docs.mjs';
import { syncUpstreams } from './sync-upstream.mjs';
import { buildGallery } from './build-gallery.mjs';
import { checkNoMjViolations } from './check-no-mj.mjs';
import { checkReadmeAndMedia } from './check-readme.mjs';
import { validateManifestObject } from './validate-manifest.mjs';
import { validateDataDir } from './validate-cards.mjs';

const REMOTE_HOSTS = ['m1-max', 'm2-air', 'm3max'];
const REMOTE_INBOX_REL = 'AI-Agent/Claude/projects/Project Iris/inbox';

export const MECHANICAL_ALLOWED_PREFIXES = Object.freeze([
  'data/cards/',
  'data/lexicon/',
  'data/preview-queue.json',
  'media/styles/',
  'media/frames/',
  'media/manifest.json',
  'docs/gallery/',
  'docs/official/',
  'upstream/state.json',
  'README.md',
]);

export const NEVER_AUTO_PUSH_PREFIXES = Object.freeze([
  'docs/spec/',
  'scripts/',
  'tests/',
  'AGENTS.md',
  'CLAUDE.md',
  'package.json',
  'upstream/manifest.json',
  '.github/',
]);

export function isMechanicalAllowedPath(relPath) {
  const norm = String(relPath || '').replace(/\\/g, '/').replace(/^\.\//, '');
  if (!norm) return false;
  for (const denied of NEVER_AUTO_PUSH_PREFIXES) {
    if (denied.endsWith('/')) {
      if (norm.startsWith(denied)) return false;
    } else if (norm === denied) {
      return false;
    }
  }
  return MECHANICAL_ALLOWED_PREFIXES.some((allowed) => (
    allowed.endsWith('/') ? norm.startsWith(allowed) : norm === allowed
  ));
}

function runGit(args, { cwd = ROOT_DIR, env = process.env, timeout = 60_000, spawner = spawnSync } = {}) {
  return spawner('git', args, { cwd, env, encoding: 'utf8', timeout });
}

function parsePorcelainPaths(stdout) {
  const paths = [];
  for (const rawLine of String(stdout || '').split(/\r?\n/)) {
    if (!rawLine.trim()) continue;
    let pathPart = rawLine.slice(3).trim();
    if (pathPart.includes(' -> ')) {
      const [from, to] = pathPart.split(' -> ');
      paths.push(from.replace(/^"|"$/g, ''), to.replace(/^"|"$/g, ''));
    } else {
      paths.push(pathPart.replace(/^"|"$/g, ''));
    }
  }
  return [...new Set(paths.filter(Boolean))];
}

/**
 * 校验当前仓库是否满足自动推送 main 的安全门槛：
 * 1. 当前分支必须为 main；
 * 2. 不能落后 origin/main；
 * 3. 工作区脏改动 + 尚未推送的 origin/main..HEAD 提交改动，必须 100% 落在机械更新白名单内，
 *    绝不允许推送 docs/spec、mj-rules 或脚本/清单改动。
 */
export function verifyMechanicalPushSafe(rootDir = ROOT_DIR, { spawner = spawnSync } = {}) {
  const branchRes = runGit(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: rootDir, spawner });
  if (branchRes.error || branchRes.status !== 0) {
    return { ok: false, reason: `无法识别当前分支：${(branchRes.stderr || branchRes.error?.message || '').trim()}` };
  }
  const branch = branchRes.stdout.trim();
  if (branch !== 'main') {
    return {
      ok: false,
      branch,
      reason: `当前分支为「${branch}」而非 main，拒绝自动推送（规范/功能 PR 必须在独立工作区处理）`,
    };
  }

  let behind = 0;
  let ahead = 0;
  const lrRes = runGit(['rev-list', '--left-right', '--count', 'origin/main...HEAD'], { cwd: rootDir, spawner });
  if (lrRes.status === 0) {
    const parts = lrRes.stdout.trim().split(/\s+/).map(Number);
    behind = parts[0] || 0;
    ahead = parts[1] || 0;
  } else {
    return {
      ok: false,
      branch,
      reason: `无法对比 origin/main 基线：${(lrRes.stderr || '').trim().slice(0, 140)}`,
    };
  }
  if (behind > 0) {
    return {
      ok: false,
      branch,
      behind,
      ahead,
      reason: `本地 main 落后 origin/main ${behind} 个提交，拒绝自动推送`,
    };
  }

  const statusRes = runGit(['status', '--porcelain', '-uall'], { cwd: rootDir, spawner });
  if (statusRes.status !== 0) {
    return { ok: false, branch, reason: `git status 失败：${(statusRes.stderr || '').trim()}` };
  }
  const dirtyFiles = parsePorcelainPaths(statusRes.stdout);

  let committedUnpushedFiles = [];
  if (ahead > 0) {
    const diffRes = runGit(['diff', '--name-only', 'origin/main..HEAD'], { cwd: rootDir, spawner });
    if (diffRes.status !== 0) {
      return { ok: false, branch, reason: `无法读取待推提交差异：${(diffRes.stderr || '').trim()}` };
    }
    committedUnpushedFiles = diffRes.stdout.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
  }

  const allTouched = [...new Set([...dirtyFiles, ...committedUnpushedFiles])];
  const forbidden = allTouched.filter((p) => !isMechanicalAllowedPath(p));
  if (forbidden.length > 0) {
    return {
      ok: false,
      branch,
      behind,
      ahead,
      dirtyFiles,
      committedUnpushedFiles,
      forbidden,
      reason: `检测到非机械更新路径改动（禁止自动推 main）：${forbidden.slice(0, 8).join(', ')}`,
    };
  }

  return {
    ok: true,
    branch,
    behind,
    ahead,
    dirtyFiles,
    committedUnpushedFiles,
    forbidden: [],
  };
}

export function checkDailyUpstreamChanges({
  rootDir = ROOT_DIR,
  apiFetcher = ghApiJson,
  ghEnv = process.env,
} = {}) {
  const manifest = loadManifest(join(rootDir, 'upstream/manifest.json'));
  const state = loadState(join(rootDir, 'upstream/state.json'));
  const changed = [];
  const errors = [];

  for (const s of manifest.sources.filter((x) => x.sync === 'daily')) {
    try {
      const branch = s.default_branch || 'main';
      const prevSha = state.sources?.[s.id]?.sha || null;
      const ref = apiFetcher(`repos/${s.repo}/git/ref/heads/${branch}`, { env: ghEnv });
      const headSha = ref?.object?.sha || null;
      if (!headSha || headSha === prevSha) continue;

      const patterns = (s.include || []).filter(Boolean);
      if (!prevSha || patterns.length === 0) {
        changed.push({ id: s.id, repo: s.repo, prevSha, latestSha: headSha });
        continue;
      }

      // Compare prevSha...headSha using real glob matching; treat truncated/failed compares conservatively as changed
      let touched = true;
      try {
        const cmp = apiFetcher(`repos/${s.repo}/compare/${prevSha}...${headSha}`, { env: ghEnv });
        const files = Array.isArray(cmp?.files) ? cmp.files : null;
        const truncated = !files
          || files.length >= 300
          || (Number.isFinite(cmp?.total_commits) && Array.isArray(cmp?.commits) && cmp.total_commits > cmp.commits.length);
        if (truncated) {
          touched = true;
        } else {
          const names = files.map((f) => f.filename || '').filter(Boolean);
          touched = names.some((f) => patterns.some((pat) => matchIncludeGlob(f, pat)));
        }
      } catch {
        touched = true;
      }

      if (touched) {
        changed.push({ id: s.id, repo: s.repo, prevSha, latestSha: headSha });
      }
    } catch (e) {
      errors.push(`检查上游 ${s.id} 失败：${e.message.slice(0, 140)}`);
    }
  }
  return { changed, errors };
}

function buildDirManifest(dirPath) {
  const entries = new Map();
  const st = statSync(dirPath);
  if (!st.isDirectory()) {
    entries.set('.', { size: st.size, sha256: sha256File(dirPath) });
    return entries;
  }
  for (const abs of walkFiles(dirPath)) {
    const rel = relative(dirPath, abs).replace(/\\/g, '/');
    entries.set(rel, { size: statSync(abs).size, sha256: sha256File(abs) });
  }
  return entries;
}

function manifestsEqual(a, b) {
  if (a.size !== b.size) return false;
  for (const [k, v] of a.entries()) {
    const other = b.get(k);
    if (!other || other.size !== v.size || other.sha256 !== v.sha256) return false;
  }
  return true;
}

export function classifySshFailure(stderr = '', errorMsg = '') {
  const text = `${stderr} ${errorMsg}`;
  if (/permission denied|host key verification failed|authentication failed|publickey/i.test(text)) {
    return 'auth_error';
  }
  if (/operation timed out|connection timed out|connection refused|could not resolve hostname|no route to host|network is unreachable|host is down|timed out/i.test(text)) {
    return 'offline';
  }
  return 'error';
}

function parseRemoteManifestOutput(stdout) {
  const entries = new Map();
  for (const line of String(stdout || '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    const parts = line.split('\t');
    if (parts.length < 3) return null;
    const size = Number(parts[0]);
    const sha256 = parts[1].trim().toLowerCase();
    const rel = parts.slice(2).join('\t').replace(/^\.\//, '');
    if (!Number.isFinite(size) || !/^[0-9a-f]{64}$/.test(sha256) || !rel) return null;
    entries.set(rel, { size, sha256 });
  }
  return entries;
}

function safeCopyAndVerifyLocal(src, dst) {
  const srcManifest = buildDirManifest(src);
  if (srcManifest.size === 0) {
    throw new Error(`源目录为空，拒绝搬运并删除：${src}`);
  }
  const staging = `${dst}.staging-${process.pid}-${Date.now()}`;
  try {
    rmSync(staging, { recursive: true, force: true });
    cpSync(src, staging, { recursive: true });
    const dstManifest = buildDirManifest(staging);
    if (!manifestsEqual(srcManifest, dstManifest)) {
      throw new Error(`本地复制校验不一致：${src}`);
    }
    rmSync(dst, { recursive: true, force: true });
    renameSync(staging, dst);
    return srcManifest.size;
  } catch (e) {
    rmSync(staging, { recursive: true, force: true });
    throw e;
  }
}

export function collectInboxes({
  rootDir = ROOT_DIR,
  skipRemote = false,
  homeDir = homedir(),
  localInboxDir = undefined,
  remoteHosts = REMOTE_HOSTS,
  spawner = spawnSync,
} = {}) {
  const destInbox = resolve(join(rootDir, 'inbox'));
  mkdirSync(destInbox, { recursive: true });
  const collected = [];
  const warnings = [];
  const hosts = [];

  // 1. Local host clone inbox (explicitly injectable so tests NEVER touch real homeDir)
  const resolvedLocalInbox = localInboxDir === undefined
    ? resolve(join(homeDir, REMOTE_INBOX_REL))
    : (localInboxDir ? resolve(localInboxDir) : null);

  if (resolvedLocalInbox && existsSync(resolvedLocalInbox) && resolvedLocalInbox !== destInbox) {
    const localCollected = [];
    for (const name of readdirSync(resolvedLocalInbox)) {
      if (name.startsWith('.')) continue;
      const src = join(resolvedLocalInbox, name);
      const dst = join(destInbox, name);
      try {
        safeCopyAndVerifyLocal(src, dst);
        rmSync(src, { recursive: true, force: true });
        collected.push({ host: 'local-host', item: name });
        localCollected.push(name);
      } catch (e) {
        warnings.push(`收取本机收件 ${name} 失败（已保留原件）：${e.message.slice(0, 140)}`);
      }
    }
    hosts.push({ host: 'local-host', status: 'ok', collected: localCollected });
  }

  // 2. Remote Macs via SSH (verify full file manifest + sha256 before deleting remote source)
  if (!skipRemote) {
    for (const host of remoteHosts) {
      const listRes = spawner(
        'ssh',
        ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', host,
          `d="$HOME/${REMOTE_INBOX_REL}"; if [ -d "$d" ]; then ls -1A "$d"; fi`],
        { encoding: 'utf8', timeout: 15_000 },
      );
      if (listRes.error || listRes.status !== 0) {
        const kind = classifySshFailure(listRes.stderr || '', listRes.error?.message || '');
        const errMsg = (listRes.stderr || listRes.error?.message || `exit ${listRes.status}`).trim().slice(0, 140);
        hosts.push({ host, status: kind, collected: [], error: errMsg });
        if (kind !== 'offline') {
          warnings.push(`收件访问 ${host} 异常（${kind}）：${errMsg}`);
        }
        continue;
      }

      const items = (listRes.stdout || '').split(/\r?\n/).map((x) => x.trim()).filter((x) => x && !x.startsWith('.'));
      const hostCollected = [];
      let hostHadError = false;

      for (const item of items) {
        if (!/^[a-zA-Z0-9._-]+$/.test(item)) {
          warnings.push(`跳过异常名称的远端收件项 ${host}/${item}`);
          hostHadError = true;
          continue;
        }
        const dst = join(destInbox, item);
        const stagingDir = join(destInbox, `.staging-${item}-${process.pid}-${Date.now()}`);
        const tarTmp = join(destInbox, `.tmp-${item}-${process.pid}-${Date.now()}.tar`);
        try {
          // Step A: read remote manifest (size + sha256 + relpath)
          const manifestCmd = `python3 -c 'import hashlib,os,sys
root=os.path.join(os.environ["HOME"], sys.argv[1], sys.argv[2])
if os.path.isfile(root):
    h=hashlib.sha256(open(root,"rb").read()).hexdigest()
    print(f"{os.path.getsize(root)}\\t{h}\\t.")
else:
    for dp,_,fns in sorted(os.walk(root)):
        for fn in sorted(fns):
            p=os.path.join(dp,fn)
            rel=os.path.relpath(p,root).replace(os.sep,"/")
            h=hashlib.sha256(open(p,"rb").read()).hexdigest()
            print(f"{os.path.getsize(p)}\\t{h}\\t{rel}")
' ${JSON.stringify(REMOTE_INBOX_REL)} ${JSON.stringify(item)}`;
          const manRes = spawner(
            'ssh',
            ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', host, manifestCmd],
            { encoding: 'utf8', timeout: 25_000 },
          );
          if (manRes.error || manRes.status !== 0) {
            throw new Error(`读取远端清单失败：${(manRes.stderr || manRes.error?.message || '').trim().slice(0, 120)}`);
          }
          const remoteManifest = parseRemoteManifestOutput(manRes.stdout);
          if (!remoteManifest || remoteManifest.size === 0) {
            throw new Error('远端清单为空或格式异常');
          }

          // Step B: stream tar directly without shell pipe so ssh exit status is verified directly
          const tarFetch = spawner(
            'ssh',
            ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', host,
              `tar -C "$HOME/${REMOTE_INBOX_REL}" -cf - -- ${JSON.stringify(item)}`],
            { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024, timeout: 45_000 },
          );
          if (tarFetch.error || tarFetch.status !== 0 || !tarFetch.stdout?.length) {
            throw new Error(`SSH tar 传输失败 (exit=${tarFetch.status})`);
          }
          writeFileSync(tarTmp, tarFetch.stdout);
          mkdirSync(stagingDir, { recursive: true });
          const extractRes = spawner('tar', ['-C', stagingDir, '-xf', tarTmp], { encoding: 'utf8', timeout: 30_000 });
          if (extractRes.error || extractRes.status !== 0) {
            throw new Error(`本地解包失败：${(extractRes.stderr || extractRes.error?.message || '').trim().slice(0, 120)}`);
          }

          // Step C: verify extracted files match remote manifest byte-for-byte
          const stagedItem = join(stagingDir, item);
          if (!existsSync(stagedItem)) {
            throw new Error('解包后缺少目标目录');
          }
          const localManifest = buildDirManifest(stagedItem);
          if (!manifestsEqual(remoteManifest, localManifest)) {
            throw new Error(`校验不通过（远端 ${remoteManifest.size} 文件，本地 ${localManifest.size} 文件）`);
          }

          // Step D: promote to destInbox, then delete remote source
          rmSync(dst, { recursive: true, force: true });
          renameSync(stagedItem, dst);

          const rmRes = spawner(
            'ssh',
            ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', host,
              `rm -rf -- "$HOME/${REMOTE_INBOX_REL}/${item}"`],
            { encoding: 'utf8', timeout: 15_000 },
          );
          if (rmRes.error || rmRes.status !== 0) {
            warnings.push(`已校验并收取 ${host}/${item}，但远端清理失败`);
            hostHadError = true;
          }
          collected.push({ host, item });
          hostCollected.push(item);
        } catch (e) {
          hostHadError = true;
          warnings.push(`收取 ${host}/${item} 失败（已保留远端原件）：${e.message.slice(0, 140)}`);
        } finally {
          rmSync(stagingDir, { recursive: true, force: true });
          rmSync(tarTmp, { force: true });
        }
      }
      hosts.push({ host, status: hostHadError ? 'partial_error' : 'ok', collected: hostCollected });
    }
  }

  // Count all pending items currently sitting in destInbox (ignore hidden temp files)
  const pending = readdirSync(destInbox).filter((n) => !n.startsWith('.'));
  return { collected, pending, warnings, hosts };
}

export function pushWithAppToken(
  rootDir,
  commitMessage,
  {
    token = null,
    tokenProvider = () => getIrisAppToken({ owner: 'PraiseZhu', repo: 'project-iris' }),
    spawner = spawnSync,
  } = {},
) {
  const safety = verifyMechanicalPushSafe(rootDir, { spawner });
  if (!safety.ok) {
    throw new Error(safety.reason);
  }

  if (safety.dirtyFiles.length === 0 && safety.ahead === 0) {
    return { pushed: false, sha: null, ahead: 0 };
  }

  if (safety.dirtyFiles.length > 0) {
    // Stage ONLY explicitly verified mechanical files (never blind git add -A)
    const addRes = runGit(['add', '--', ...safety.dirtyFiles], { cwd: rootDir, spawner });
    if (addRes.status !== 0) throw new Error(`git add 失败：${addRes.stderr}`);

    // Re-verify staged diff stays strictly within mechanical allowlist
    const stagedRes = runGit(['diff', '--cached', '--name-only'], { cwd: rootDir, spawner });
    const stagedFiles = stagedRes.stdout.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
    const badStaged = stagedFiles.filter((p) => !isMechanicalAllowedPath(p));
    if (badStaged.length > 0) {
      throw new Error(`暂存区包含非机械路径，已中止提交：${badStaged.join(', ')}`);
    }

    if (stagedFiles.length > 0) {
      const commitRes = runGit(
        ['-c', 'user.name=PraiseBuild[bot]', '-c', 'user.email=290989140+PraiseZhu@users.noreply.github.com',
          'commit', '-m', commitMessage],
        { cwd: rootDir, spawner },
      );
      if (commitRes.status !== 0) throw new Error(`git commit 失败：${commitRes.stderr}`);
    }
  }

  // Re-check ahead count after optional commit (also covers #11: previously committed but unpushed commits!)
  const aheadRes = runGit(['rev-list', '--count', 'origin/main..HEAD'], { cwd: rootDir, spawner });
  const aheadAfter = aheadRes.status === 0 ? Number(aheadRes.stdout.trim()) || 0 : 0;
  if (aheadAfter === 0) {
    return { pushed: false, sha: null, ahead: 0 };
  }

  const sha = runGit(['rev-parse', '--short', 'HEAD'], { cwd: rootDir, spawner }).stdout.trim();
  const resolvedToken = token || tokenProvider();
  const gitAuthEnv = buildGitAuthEnv(resolvedToken);

  // Never pass credentials in command-line args; always push refs/heads/main explicitly
  const pushRes = runGit(
    ['push', 'origin', 'refs/heads/main:refs/heads/main'],
    { cwd: rootDir, env: gitAuthEnv, timeout: 90_000, spawner },
  );
  if (pushRes.status !== 0) {
    throw new Error(`App token 推送失败（仍有 ${aheadAfter} 个未推提交）：${(pushRes.stderr || '').slice(0, 200)}`);
  }
  return { pushed: true, sha, ahead: aheadAfter };
}

export async function runPrecheck({
  rootDir = ROOT_DIR,
  skipPull = false,
  skipRemoteInbox = false,
  skipPush = false,
  homeDir = homedir(),
  localInboxDir = undefined,
  reportPath = null,
  tokenProvider = () => getIrisAppToken({ owner: 'PraiseZhu', repo: 'project-iris' }),
  docsFetcher = undefined,
} = {}) {
  const startedAt = new Date().toISOString();
  const wakeReasons = [];
  const actions = [];

  // Mint PraiseBuild App token once in memory; if mint fails, STOP all GitHub operations immediately (#3)
  let appToken = null;
  let githubDisabled = false;
  const needGithub = !skipPull || !skipPush;
  if (needGithub) {
    try {
      appToken = tokenProvider();
    } catch (e) {
      githubDisabled = true;
      wakeReasons.push(`PraiseBuild App 令牌获取失败，已停止全部 GitHub 操作：${e.message.slice(0, 160)}`);
    }
  }

  const gitAuthEnv = appToken ? buildGitAuthEnv(appToken) : process.env;
  const ghAuthEnv = appToken ? buildGhAuthEnv(appToken) : process.env;

  // 0. Guard current branch before pull/push (#7)
  if (!githubDisabled && (!skipPull || !skipPush)) {
    const branchRes = runGit(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: rootDir });
    const branch = (branchRes.stdout || '').trim();
    if (branch !== 'main') {
      githubDisabled = true;
      wakeReasons.push(`当前分支为「${branch || 'unknown'}」而非 main，已停止自动拉取与推送（规范 PR 请使用独立工作区）`);
    }
  }

  // 1. ff-only pull (using env-only git auth, never argv)
  if (!skipPull && !githubDisabled && appToken) {
    const pull = runGit(['pull', '--ff-only', 'origin', 'main'], { cwd: rootDir, env: gitAuthEnv });
    if (pull.status !== 0) {
      wakeReasons.push(`git pull --ff-only 失败：${(pull.stderr || '').trim().slice(0, 160)}`);
    } else {
      actions.push('ff-only pull 正常');
    }
  }

  // 2. Check daily upstream changes (only when GitHub is available)
  let upstreamCheck = { changed: [], errors: [] };
  if (!githubDisabled) {
    upstreamCheck = checkDailyUpstreamChanges({ rootDir, ghEnv: ghAuthEnv });
    for (const err of upstreamCheck.errors) wakeReasons.push(err);
  }

  // 3. Check docs.midjourney.com text snapshot (max 1/day, atomic lock)
  let docsResult = { skipped: false, changed: false, changed_articles: [] };
  try {
    docsResult = fetchOfficialDocsSnapshot({ rootDir, ...(docsFetcher ? { fetcher: docsFetcher } : {}) });
    if (docsResult.failed_earlier_today) {
      wakeReasons.push(docsResult.reason);
    } else if (docsResult.changed) {
      const titles = (docsResult.changed_articles || []).slice(0, 8).map((a) => a.title).join('、');
      wakeReasons.push(`官方文档变更（${docsResult.changed_articles.length} 篇：${titles}），请在独立工作区评估更新 docs/spec 并开 PR`);
    }
  } catch (e) {
    wakeReasons.push(`官方文档快照拉取失败：${e.message.slice(0, 160)}`);
  }

  // 4. Collect inbox across Macs (with manifest verification and warning propagation)
  const inboxResult = collectInboxes({
    rootDir,
    skipRemote: skipRemoteInbox,
    homeDir,
    localInboxDir,
  });
  for (const w of inboxResult.warnings) wakeReasons.push(w);
  if (inboxResult.pending.length > 0) {
    wakeReasons.push(`inbox 有 ${inboxResult.pending.length} 条待整理实测件（${inboxResult.pending.slice(0, 5).join(', ')}），需打标、写评语并决定是否上「我的实测」`);
  }

  // 5. Sync upstream & rebuild gallery when daily upstream changed (with failure rollback #10)
  let galleryFailures = [];
  if (!githubDisabled && upstreamCheck.changed.length > 0) {
    const ids = upstreamCheck.changed.map((c) => c.id);
    actions.push(`检测到 ${ids.length} 个日常上游变更：${ids.join(', ')}`);
    const statePath = join(rootDir, 'upstream/state.json');
    const prevStateSnapshot = loadState(statePath);
    const syncRes = await syncUpstreams({ onlyDaily: true, rootDir, ghEnv: ghAuthEnv });
    if (syncRes.errors.length > 0) {
      wakeReasons.push(`上游解析失败（结构可能变化）：${syncRes.errors.join('；')}`);
    } else {
      const galRes = await buildGallery({ rootDir });
      actions.push(`画廊刷新完成：新增下载 ${galRes.downloaded} 张，总计 ${galRes.totalMediaCount} 张（${galRes.totalMediaMB} MB）`);
      if (galRes.failed > 0) {
        galleryFailures = galRes.failures || [];
        // Roll back state SHA for sources that had media failures so next run retries them (#10)
        const curState = loadState(statePath);
        const failedSources = Object.keys(galRes.failedBySource || {});
        for (const sid of failedSources) {
          if (prevStateSnapshot.sources?.[sid]) {
            curState.sources[sid] = {
              ...prevStateSnapshot.sources[sid],
              pending_media_failures: galRes.failedBySource[sid],
            };
          } else if (curState.sources?.[sid]) {
            curState.sources[sid].sha = null;
            curState.sources[sid].pending_media_failures = galRes.failedBySource[sid];
          }
        }
        saveState(curState, statePath);
        wakeReasons.push(`画廊媒体有 ${galRes.failed} 项下载/压缩失败（已回退对应源版本并保留待重试）：${galleryFailures.slice(0, 3).join('；')}`);
      }
    }
  }

  // 6. Run validations & tests (isolated HOME for tests)
  const manifest = loadManifest(join(rootDir, 'upstream/manifest.json'));
  const mErrs = validateManifestObject(manifest);
  const cRes = validateDataDir(rootDir);
  const mjRes = checkNoMjViolations(rootDir);
  const rdRes = checkReadmeAndMedia(rootDir);

  if (mErrs.length > 0) wakeReasons.push(`清单校验失败：${mErrs[0]}`);
  if (cRes.errors.length > 0) wakeReasons.push(`资源卡校验失败：${cRes.errors[0]}`);
  if (mjRes.errors.length > 0) wakeReasons.push(`MJ 条款门禁失败：${mjRes.errors[0]}`);
  if (rdRes.errors.length > 0) wakeReasons.push(`README / 媒体上限校验失败：${rdRes.errors[0]}`);

  if (wakeReasons.length === 0) {
    const testRes = spawnSync('npm', ['test'], { cwd: rootDir, encoding: 'utf8', timeout: 120_000 });
    if (testRes.status !== 0) {
      wakeReasons.push(`npm test 未通过：${(testRes.stderr || testRes.stdout || '').trim().slice(-240)}`);
    }
  }

  // 7. Mechanical commit & push with App token if clean & no wake reasons (#7 + #11)
  let pushResult = { pushed: false, sha: null, ahead: 0 };
  if (wakeReasons.length === 0 && !skipPush && !githubDisabled) {
    try {
      pushResult = pushWithAppToken(rootDir, 'chore(iris): daily upstream sync & gallery rebuild', {
        token: appToken,
        tokenProvider,
      });
      if (pushResult.pushed) actions.push(`已用 PraiseBuild App 推送 main (${pushResult.sha})`);
    } catch (e) {
      wakeReasons.push(e.message);
    }
  } else if (wakeReasons.length === 0 && !githubDisabled) {
    // Even if skipPush, check whether unpushed commits remain so we never falsely report SILENT_OK
    const safety = verifyMechanicalPushSafe(rootDir);
    if (!safety.ok) {
      wakeReasons.push(safety.reason);
    } else if (safety.ahead > 0 && !skipPush) {
      wakeReasons.push(`存在 ${safety.ahead} 个未推送到 origin/main 的本地提交`);
    }
  }

  const status = wakeReasons.length > 0 ? 'WAKE' : 'SILENT_OK';
  const report = {
    schema_version: 2,
    status,
    started_at: startedAt,
    finished_at: new Date().toISOString(),
    upstream_changed: upstreamCheck.changed,
    docs_changed: docsResult.changed,
    inbox_collected: inboxResult.collected,
    inbox_pending: inboxResult.pending,
    inbox_hosts: inboxResult.hosts,
    inbox_warnings: inboxResult.warnings,
    gallery_failures: galleryFailures,
    push: pushResult,
    actions,
    wake_reasons: wakeReasons,
  };

  if (reportPath) {
    mkdirSync(join(reportPath, '..'), { recursive: true });
    writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  }

  return { exitCode: wakeReasons.length > 0 ? 0 : 2, report };
}

async function main() {
  const args = process.argv.slice(2);
  const skipPull = args.includes('--skip-pull');
  const skipRemoteInbox = args.includes('--skip-remote-inbox');
  const skipPush = args.includes('--skip-push');
  const rpIdx = args.indexOf('--report');
  const reportPath = rpIdx >= 0 ? args[rpIdx + 1] : null;

  const { exitCode, report } = await runPrecheck({
    skipPull,
    skipRemoteInbox,
    skipPush,
    reportPath,
  });

  if (exitCode === 2) {
    console.log(`Project Iris 每日预检通过（${report.actions.join('；') || '无上游变动'}）`);
    console.log('CINDY_PRECHECK_OK');
  } else {
    console.log('Project Iris 每日预检需要伙伴处理，原因如下：');
    for (const r of report.wake_reasons) console.log(`- ${r}`);
  }
  process.exit(exitCode);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main();
}
