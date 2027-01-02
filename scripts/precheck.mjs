#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MEDIA_MANIFEST_SHARD_RE, PREVIEW_QUEUE_SHARD_RE, ROOT_DIR, buildGhAuthEnv, buildGitAuthEnv,
  isDownloadRetry, isOwnManifestTmpFile, isOwnPreviewQueueTmpFile,
  cleanupShardGarbage, getIrisAppToken, ghApiJson, loadManifest, loadState, matchIncludeGlob,
  readPrimaryShardSet, saveState, sha256File, walkFiles,
} from './lib/common.mjs';
import { fetchOfficialDocsSnapshot } from './fetch-official-docs.mjs';
import { syncUpstreams } from './sync-upstream.mjs';
import { buildGallery, findPendingGalleryItems, verifyGalleryConsistency } from './build-gallery.mjs';
import { checkNoMjViolations } from './check-no-mj.mjs';
import { checkReadmeAndMedia } from './check-readme.mjs';
import { validateManifestObject } from './validate-manifest.mjs';
import { summarize } from './lib/knowledge/maintenance.mjs';
import { validateDataDir } from './validate-cards.mjs';

const REMOTE_HOSTS = ['m1-max', 'm2-air', 'm3max'];
const REMOTE_INBOX_REL = 'AI-Agent/Claude/projects/Project Iris/inbox';

export const MECHANICAL_ALLOWED_PREFIXES = Object.freeze([
  'data/cards/',
  'data/lexicon/',
  'data/ai-prompts/',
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

export function isMechanicalAllowedPath(relPath, { allowedShards = null, rootDir = null } = {}) {
  const norm = String(relPath || '').replace(/\\/g, '/').replace(/^\.\//, '');
  if (!norm) return false;
  for (const denied of NEVER_AUTO_PUSH_PREFIXES) {
    if (denied.endsWith('/')) {
      if (norm.startsWith(denied)) return false;
    } else if (norm === denied) {
      return false;
    }
  }
  if (MECHANICAL_ALLOWED_PREFIXES.some((allowed) => (
    allowed.endsWith('/') ? norm.startsWith(allowed) : norm === allowed
  ))) {
    return true;
  }
  if (MEDIA_MANIFEST_SHARD_RE.test(norm) || PREVIEW_QUEUE_SHARD_RE.test(norm)) {
    let shardSet = null;
    if (allowedShards instanceof Set) {
      shardSet = allowedShards;
    } else if (Array.isArray(allowedShards)) {
      shardSet = new Set(allowedShards);
    } else if (rootDir) {
      shardSet = readPrimaryShardSet(rootDir).allShards;
    }
    return Boolean(shardSet && shardSet.has(norm));
  }
  return false;
}

function isAllowedMechanicalEntry({ path: relPath, isDelete = false }, allowedShards) {
  const norm = String(relPath || '').replace(/\\/g, '/').replace(/^\.\//, '');
  if (isMechanicalAllowedPath(norm, { allowedShards })) return true;
  // Retiring an old valid shard file (deletion during shard rotation/shrink) never introduces files to main
  if (isDelete && (MEDIA_MANIFEST_SHARD_RE.test(norm) || PREVIEW_QUEUE_SHARD_RE.test(norm))) {
    return true;
  }
  return false;
}

function runGit(args, { cwd = ROOT_DIR, env = process.env, timeout = 60_000, spawner = spawnSync } = {}) {
  return spawner('git', args, { cwd, env, encoding: 'utf8', timeout });
}

function readCommitActiveShards(rootDir, commitSha, spawner) {
  const shards = new Set();
  const pairs = [
    ['media/manifest.json', MEDIA_MANIFEST_SHARD_RE],
    ['data/preview-queue.json', PREVIEW_QUEUE_SHARD_RE],
  ];
  for (const [primaryRel, re] of pairs) {
    const res = runGit(['show', `${commitSha}:${primaryRel}`], { cwd: rootDir, spawner });
    if (res.error || res.status !== 0 || !res.stdout) continue;
    try {
      const obj = JSON.parse(res.stdout);
      for (const s of Array.isArray(obj.shards) ? obj.shards : []) {
        const norm = String(s || '').replace(/\\/g, '/').replace(/^\.\//, '');
        if (re.test(norm)) shards.add(norm);
      }
    } catch { /* ignore unparseable primary; strict gates catch it */ }
  }
  return shards;
}

function parsePorcelainEntriesZ(stdout, rootDir) {
  const tokens = String(stdout || '').split('\0');
  const entries = [];
  for (let i = 0; i < tokens.length; i++) {
    const entry = tokens[i];
    if (!entry || entry.length < 4) continue;
    const xy = entry.slice(0, 2);
    const pathA = entry.slice(3);
    if (pathA) {
      const pureDelete = (xy === ' D' || xy === 'D ') && !existsSync(join(rootDir, pathA));
      entries.push({ path: pathA, isDelete: pureDelete });
    }
    if (xy[0] === 'R' || xy[0] === 'C' || xy[1] === 'R' || xy[1] === 'C') {
      const pathB = tokens[i + 1];
      if (pathB) {
        entries.push({ path: pathB, isDelete: !existsSync(join(rootDir, pathB)) });
      }
      i += 1;
    }
  }
  return entries;
}

function parseNameStatusEntriesZ(stdout) {
  const tokens = String(stdout || '').split('\0');
  const entries = [];
  let i = 0;
  while (i < tokens.length) {
    const status = tokens[i];
    if (!status) {
      i += 1;
      continue;
    }
    const p1 = tokens[i + 1];
    if (/^[RC]/.test(status)) {
      const p2 = tokens[i + 2];
      if (p1) entries.push({ path: p1, isDelete: status.startsWith('R') });
      if (p2) entries.push({ path: p2, isDelete: false });
      i += 3;
    } else {
      if (p1) entries.push({ path: p1, isDelete: status === 'D' });
      i += 2;
    }
  }
  return entries;
}

function parseStrictNonNegInt(res, label) {
  if (!res || res.error || res.status !== 0) {
    throw new Error(`${label} 失败 (exit=${res?.status ?? 'err'}): ${(res?.stderr || res?.error?.message || '').trim().slice(0, 140)}`);
  }
  const raw = String(res.stdout || '').trim();
  if (!/^\d+$/.test(raw)) {
    throw new Error(`${label} 输出无法解析为非负整数：「${raw.slice(0, 80)}」`);
  }
  return Number(raw);
}

function parseLeftRightCounts(res, label) {
  if (!res || res.error || res.status !== 0) {
    throw new Error(`${label} 失败 (exit=${res?.status ?? 'err'}): ${(res?.stderr || res?.error?.message || '').trim().slice(0, 140)}`);
  }
  const raw = String(res.stdout || '').trim();
  const m = /^(\d+)\s+(\d+)$/.exec(raw);
  if (!m) {
    throw new Error(`${label} 输出无法解析：「${raw.slice(0, 80)}」`);
  }
  return { behind: Number(m[1]), ahead: Number(m[2]) };
}

/**
 * 校验当前仓库是否满足自动推送 main 的安全门槛（#7 + #11）：
 * 1. 当前分支必须为 main，并锁定精确 HEAD commit SHA；
 * 2. 不能落后 origin/main，计数命令失败或不可解析必须报错；
 * 3. 工作区脏改动（status --porcelain -z -uall，含重命名移入/移出）；
 * 4. 尚未推送的每个提交逐个核查（rev-list --parents 拒绝未审合并提交 +
 *    diff-tree --no-renames -z 逐提交查移入与移出，杜绝改名绕过与先改后撤绕过）；
 * 5. 全部触及路径 100% 落在机械更新白名单内，绝不推送 docs/spec、mj-rules、脚本或 data/mine/。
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

  const headRes = runGit(['rev-parse', 'HEAD'], { cwd: rootDir, spawner });
  const headSha = headRes.status === 0 ? String(headRes.stdout || '').trim() : '';
  if (headRes.error || headRes.status !== 0 || !/^[0-9a-f]{40}$/i.test(headSha)) {
    return {
      ok: false,
      branch,
      reason: `无法读取有效 HEAD 提交号：${(headRes.stderr || headRes.error?.message || headSha).trim().slice(0, 140)}`,
    };
  }

  let behind = 0;
  let ahead = 0;
  try {
    const lrRes = runGit(['rev-list', '--left-right', '--count', `origin/main...${headSha}`], { cwd: rootDir, spawner });
    ({ behind, ahead } = parseLeftRightCounts(lrRes, '对比 origin/main 基线'));
  } catch (e) {
    return { ok: false, branch, headSha, reason: e.message };
  }

  if (behind > 0) {
    return {
      ok: false,
      branch,
      headSha,
      behind,
      ahead,
      reason: `本地 main 落后 origin/main ${behind} 个提交，拒绝自动推送`,
    };
  }

  const statusRes = runGit(['status', '--porcelain', '-z', '-uall'], { cwd: rootDir, spawner });
  if (statusRes.error || statusRes.status !== 0) {
    return { ok: false, branch, headSha, reason: `git status 失败：${(statusRes.stderr || statusRes.error?.message || '').trim()}` };
  }
  const dirtyEntries = parsePorcelainEntriesZ(statusRes.stdout, rootDir);
  const dirtyFiles = [...new Set(dirtyEntries.map((e) => e.path))];
  const currentAllowedShards = readPrimaryShardSet(rootDir).allShards;

  const committedUnpushedFiles = [];
  const unpushedCommits = [];
  if (ahead > 0) {
    const revRes = runGit(['rev-list', '--parents', `origin/main..${headSha}`], { cwd: rootDir, spawner });
    if (revRes.error || revRes.status !== 0) {
      return { ok: false, branch, headSha, reason: `无法枚举待推提交列表：${(revRes.stderr || revRes.error?.message || '').trim()}` };
    }
    const revLines = String(revRes.stdout || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (revLines.length !== ahead) {
      return {
        ok: false,
        branch,
        headSha,
        behind,
        ahead,
        reason: `待推提交计数不一致（count=${ahead}, rev-list=${revLines.length}），已中止自动推送`,
      };
    }

    for (const line of revLines) {
      const [commitSha, ...parents] = line.split(/\s+/);
      unpushedCommits.push(commitSha);
      if (parents.length > 1) {
        return {
          ok: false,
          branch,
          headSha,
          behind,
          ahead,
          reason: `检测到未审合并提交 ${commitSha.slice(0, 7)}（禁止自动推 main）`,
        };
      }
      const dtRes = runGit(
        ['diff-tree', '--no-commit-id', '--name-status', '-r', '--root', '--no-renames', '-z', commitSha],
        { cwd: rootDir, spawner },
      );
      if (dtRes.error || dtRes.status !== 0) {
        return {
          ok: false,
          branch,
          headSha,
          reason: `无法核查待推提交 ${commitSha.slice(0, 7)} 路径：${(dtRes.stderr || dtRes.error?.message || '').trim()}`,
        };
      }
      const commitEntries = parseNameStatusEntriesZ(dtRes.stdout);
      const commitPaths = [...new Set(commitEntries.map((e) => e.path))];
      const commitAllowedShards = readCommitActiveShards(rootDir, commitSha, spawner);
      const badInCommit = [...new Set(
        commitEntries
          .filter((e) => !isAllowedMechanicalEntry(e, commitAllowedShards))
          .map((e) => e.path),
      )];
      if (badInCommit.length > 0) {
        return {
          ok: false,
          branch,
          headSha,
          behind,
          ahead,
          dirtyFiles,
          committedUnpushedFiles: [...new Set([...committedUnpushedFiles, ...commitPaths])],
          forbidden: badInCommit,
          reason: `待推提交 ${commitSha.slice(0, 7)} 包含非机械更新路径改动（含移出/改名/历史改动，禁止自动推 main）：${badInCommit.slice(0, 8).join(', ')}`,
        };
      }
      committedUnpushedFiles.push(...commitPaths);
    }
  }

  const uniqueCommitted = [...new Set(committedUnpushedFiles)];
  const forbidden = [...new Set(
    dirtyEntries
      .filter((e) => !isAllowedMechanicalEntry(e, currentAllowedShards))
      .map((e) => e.path),
  )];
  if (forbidden.length > 0) {
    return {
      ok: false,
      branch,
      headSha,
      behind,
      ahead,
      dirtyFiles,
      committedUnpushedFiles: uniqueCommitted,
      forbidden,
      reason: `检测到非机械更新路径改动（禁止自动推 main）：${forbidden.slice(0, 8).join(', ')}`,
    };
  }

  return {
    ok: true,
    branch,
    headSha,
    behind,
    ahead,
    unpushedCommits,
    dirtyFiles,
    committedUnpushedFiles: uniqueCommitted,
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
      if (!/^[a-f0-9]{40}$/.test(headSha)) throw new Error('缺少来源提交');
      if (headSha === prevSha) continue;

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
          // Include BOTH filename and previous_filename so moving a file OUT of a watched directory still triggers sync (#9)
          const names = files.flatMap((f) => [f.filename, f.previous_filename]).filter(Boolean);
          touched = names.some((f) => patterns.some((pat) => matchIncludeGlob(f, pat)));
        }
      } catch {
        errors.push(`检查上游 ${s.id} 差异失败，保留旧批次`);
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

export function buildDirManifest(dirPath) {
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

export function shellSingleQuote(str) {
  return `'${String(str).replace(/'/g, `'\\''`)}'`;
}

/**
 * 统一按相对路径的 UTF-8 字节序排序并计算清单 SHA-256 摘要（#8），
 * 避免通过 shell 参数传递含制表符与换行的多行文本导致跨机校验恒失败。
 */
export function computeManifestDigest(manifest) {
  const pairs = manifest instanceof Map ? [...manifest.entries()] : Object.entries(manifest || {});
  pairs.sort(([a], [b]) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8')));
  const payload = pairs
    .map(([rel, v]) => `${v.size}\t${String(v.sha256 || '').toLowerCase()}\t${rel}`)
    .join('\n');
  return createHash('sha256').update(payload, 'utf8').digest('hex');
}

export function buildRemoteSafeRmCommand(inboxRel, item, expectedDigest) {
  if (!/^[0-9a-f]{64}$/.test(String(expectedDigest || ''))) {
    throw new Error(`非法的清单摘要：${expectedDigest}`);
  }
  const pyScript = [
    'import hashlib,os,shutil,sys',
    'root=os.path.join(os.environ["HOME"], sys.argv[1], sys.argv[2])',
    'expected=sys.argv[3]',
    'if not os.path.isdir(root):',
    '    sys.stderr.write("REMOTE_CHANGED_DURING_COPY\\n"); sys.exit(43)',
    'rows=[]',
    'for dp,_,fns in os.walk(root):',
    '    for fn in fns:',
    '        p=os.path.join(dp,fn)',
    '        rel=os.path.relpath(p,root).replace(os.sep,"/")',
    '        with open(p,"rb") as f:',
    '            h=hashlib.sha256(f.read()).hexdigest()',
    '        rows.append((rel, f"{os.path.getsize(p)}\\t{h}\\t{rel}"))',
    'rows.sort(key=lambda x: x[0].encode("utf-8"))',
    'payload="\\n".join(line for _, line in rows).encode("utf-8")',
    'digest=hashlib.sha256(payload).hexdigest()',
    'if digest != expected:',
    '    sys.stderr.write("REMOTE_CHANGED_DURING_COPY\\n"); sys.exit(43)',
    'shutil.rmtree(root)',
  ].join('\n');
  return `python3 -c ${shellSingleQuote(pyScript)} ${shellSingleQuote(inboxRel)} ${shellSingleQuote(item)} ${shellSingleQuote(expectedDigest)}`;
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

export function isCompleteInboxItem(dirPath) {
  if (!existsSync(dirPath)) return { ok: false, reason: '目录不存在' };
  const st = statSync(dirPath);
  if (!st.isDirectory()) return { ok: false, reason: '收件项不是目录' };
  const entryPath = join(dirPath, 'entry.json');
  if (!existsSync(entryPath)) return { ok: false, reason: '缺少 entry.json（可能仍在写入）' };
  let entry;
  try {
    entry = JSON.parse(readFileSync(entryPath, 'utf8'));
  } catch {
    return { ok: false, reason: 'entry.json 尚未写完或非合法 JSON' };
  }
  if (!entry || typeof entry !== 'object' || !entry.schema_version || !(entry.raw_prompt || entry.text)) {
    return { ok: false, reason: 'entry.json 缺少必需字段' };
  }
  if (typeof entry.image === 'string' && entry.image) {
    const imgPath = join(dirPath, entry.image);
    if (!existsSync(imgPath) || statSync(imgPath).size <= 0) {
      return { ok: false, reason: `缺少或空图片文件 ${entry.image}` };
    }
  }
  return { ok: true, entry };
}

function safeCopyAndVerifyLocal(src, dst) {
  const completeness = isCompleteInboxItem(src);
  if (!completeness.ok) {
    throw new Error(`收件项不完整，拒绝搬运并保留原件（${completeness.reason}）：${src}`);
  }
  const srcManifest = buildDirManifest(src);
  if (srcManifest.size === 0) {
    throw new Error(`源目录为空，拒绝搬运并删除：${src}`);
  }
  const staging = join(dirname(dst), `.staging-${basename(dst)}-${process.pid}-${Date.now()}`);
  try {
    rmSync(staging, { recursive: true, force: true });
    cpSync(src, staging, { recursive: true });
    const dstManifest = buildDirManifest(staging);
    if (!manifestsEqual(srcManifest, dstManifest)) {
      throw new Error(`本地复制校验不一致：${src}`);
    }
    // Re-check source right before committing & deleting so concurrent writes cannot be lost (#8)
    const srcManifestAfter = buildDirManifest(src);
    if (!manifestsEqual(srcManifest, srcManifestAfter)) {
      throw new Error(`复制期间源目录发生变更，已保留原件待下轮收取：${src}`);
    }
    if (existsSync(dst)) {
      if (!manifestsEqual(srcManifest, buildDirManifest(dst))) throw new Error('既有收件回执摘要不一致');
      rmSync(staging, { recursive: true, force: true });
    } else {
      renameSync(staging, dst);
    }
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
          // Step A: verify completeness (valid entry.json + referenced image) & read remote manifest (size + sha256 + relpath) (#8)
          const manifestPy = [
            'import hashlib,json,os,sys',
            'root=os.path.join(os.environ["HOME"], sys.argv[1], sys.argv[2])',
            'if not os.path.isdir(root):',
            '    sys.stderr.write("INCOMPLETE_ITEM:not_dir\\n"); sys.exit(42)',
            'ep=os.path.join(root,"entry.json")',
            'if not os.path.isfile(ep):',
            '    sys.stderr.write("INCOMPLETE_ITEM:missing_entry_json\\n"); sys.exit(42)',
            'try:',
            '    with open(ep,"r",encoding="utf-8") as ef:',
            '        entry=json.load(ef)',
            'except Exception:',
            '    sys.stderr.write("INCOMPLETE_ITEM:invalid_entry_json\\n"); sys.exit(42)',
            'if not isinstance(entry,dict) or not entry.get("schema_version") or not (entry.get("raw_prompt") or entry.get("text")):',
            '    sys.stderr.write("INCOMPLETE_ITEM:missing_fields\\n"); sys.exit(42)',
            'img=entry.get("image")',
            'if isinstance(img,str) and img:',
            '    ip=os.path.join(root,img)',
            '    if not os.path.isfile(ip) or os.path.getsize(ip)<=0:',
            '        sys.stderr.write("INCOMPLETE_ITEM:missing_image\\n"); sys.exit(42)',
            'rows=[]',
            'for dp,_,fns in os.walk(root):',
            '    for fn in fns:',
            '        p=os.path.join(dp,fn)',
            '        rel=os.path.relpath(p,root).replace(os.sep,"/")',
            '        with open(p,"rb") as f:',
            '            h=hashlib.sha256(f.read()).hexdigest()',
            '        rows.append((rel, f"{os.path.getsize(p)}\\t{h}\\t{rel}"))',
            'rows.sort(key=lambda x: x[0].encode("utf-8"))',
            'for _, line in rows:',
            '    print(line)',
          ].join('\n');
          const manifestCmd = `python3 -c ${shellSingleQuote(manifestPy)} ${shellSingleQuote(REMOTE_INBOX_REL)} ${shellSingleQuote(item)}`;
          const manRes = spawner(
            'ssh',
            ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', host, manifestCmd],
            { encoding: 'utf8', timeout: 25_000 },
          );
          if (manRes.status === 42) {
            throw new Error(`远端收件尚未写完或不完整（${(manRes.stderr || '').trim().slice(0, 80)}）`);
          }
          if (manRes.error || manRes.status !== 0) {
            throw new Error(`读取远端清单失败：${(manRes.stderr || manRes.error?.message || '').trim().slice(0, 120)}`);
          }
          const remoteManifest = parseRemoteManifestOutput(manRes.stdout);
          if (!remoteManifest || remoteManifest.size === 0 || !remoteManifest.has('entry.json')) {
            throw new Error('远端清单为空、格式异常或缺少 entry.json');
          }

          // Step B: stream tar directly without shell pipe so ssh exit status is verified directly
          const tarFetch = spawner(
            'ssh',
            ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', host,
              `tar -C "$HOME/"${shellSingleQuote(REMOTE_INBOX_REL)} -cf - -- ${shellSingleQuote(item)}`],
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

          // Step C2: verify extracted item itself is complete before promoting (#8)
          const stagedComplete = isCompleteInboxItem(stagedItem);
          if (!stagedComplete.ok) {
            throw new Error(`解包收件不完整（${stagedComplete.reason}）`);
          }

          // Step D: promote to destInbox, then delete remote source ONLY if remote manifest digest is unchanged (#8)
          if (existsSync(dst)) {
            if (!manifestsEqual(remoteManifest, buildDirManifest(dst))) throw new Error('既有收件回执摘要不一致');
          } else {
            renameSync(stagedItem, dst);
          }

          const expectedDigest = computeManifestDigest(remoteManifest);
          const safeRemoteRmCmd = buildRemoteSafeRmCommand(REMOTE_INBOX_REL, item, expectedDigest);
          const rmRes = spawner(
            'ssh',
            ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', host, safeRemoteRmCmd],
            { encoding: 'utf8', timeout: 15_000 },
          );
          if (rmRes.error || rmRes.status !== 0) {
            const detail = rmRes.status === 43 ? '传输期间远端目录发生变化，已保留远端原件' : '远端清理失败';
            warnings.push(`已校验并收取 ${host}/${item}，但${detail}`);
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

  // Count ONLY complete non-hidden pending items in destInbox; flag incomplete leftovers (#8)
  const pending = [];
  for (const name of readdirSync(destInbox)) {
    if (name.startsWith('.')) continue;
    const check = isCompleteInboxItem(join(destInbox, name));
    if (check.ok) {
      pending.push(name);
    } else {
      warnings.push(`inbox 存在不完整残留项（未计入待办，请人工核查）：${name}（${check.reason}）`);
    }
  }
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
    if (addRes.error || addRes.status !== 0) throw new Error(`git add 失败：${addRes.stderr || addRes.error?.message || ''}`);

    // Re-verify staged diff with --no-renames -z so both source & destination are checked (#7)
    const stagedRes = runGit(['diff', '--cached', '--name-status', '--no-renames', '-z'], { cwd: rootDir, spawner });
    if (stagedRes.error || stagedRes.status !== 0) {
      throw new Error(`读取暂存区差异失败：${stagedRes.stderr || stagedRes.error?.message || ''}`);
    }
    const stagedEntries = parseNameStatusEntriesZ(stagedRes.stdout);
    const stagedAllowedShards = readPrimaryShardSet(rootDir).allShards;
    const badStaged = [...new Set(
      stagedEntries
        .filter((e) => !isAllowedMechanicalEntry(e, stagedAllowedShards))
        .map((e) => e.path),
    )];
    if (badStaged.length > 0) {
      throw new Error(`暂存区包含非机械路径，已中止提交：${badStaged.join(', ')}`);
    }

    if (stagedEntries.length > 0) {
      const commitRes = runGit(
        ['-c', 'user.name=PraiseBuild[bot]', '-c', 'user.email=290989140+PraiseZhu@users.noreply.github.com',
          'commit', '-m', commitMessage],
        { cwd: rootDir, spawner },
      );
      if (commitRes.error || commitRes.status !== 0) {
        throw new Error(`git commit 失败：${commitRes.stderr || commitRes.error?.message || ''}`);
      }
    }
  }

  // Re-check ahead count STRICTLY after optional commit; failure or unparseable output MUST throw (#11)
  const aheadRes = runGit(['rev-list', '--count', 'origin/main..HEAD'], { cwd: rootDir, spawner });
  const aheadAfter = parseStrictNonNegInt(aheadRes, '复核待推提交计数');
  if (aheadAfter === 0) {
    return { pushed: false, sha: null, ahead: 0 };
  }

  // Re-verify EVERY unpushed commit and capture exact commit SHA right before push (#7)
  const finalSafety = verifyMechanicalPushSafe(rootDir, { spawner });
  if (!finalSafety.ok) {
    throw new Error(`推前复核失败：${finalSafety.reason}`);
  }
  const liveHeadRes = runGit(['rev-parse', 'HEAD'], { cwd: rootDir, spawner });
  const liveHead = liveHeadRes.status === 0 ? String(liveHeadRes.stdout || '').trim() : '';
  if (liveHeadRes.error || liveHeadRes.status !== 0 || liveHead !== finalSafety.headSha) {
    throw new Error(`推前 HEAD 提交号变化（核验 ${finalSafety.headSha.slice(0, 7)} vs 实时 ${liveHead.slice(0, 7)}），已中止推送`);
  }

  const sha = finalSafety.headSha.slice(0, 7);
  const resolvedToken = token || tokenProvider();
  const gitAuthEnv = buildGitAuthEnv(resolvedToken);

  // Push the EXACT verified commit SHA to refs/heads/main; credentials only in env (#3 + #7)
  const pushRes = runGit(
    ['push', 'origin', `${finalSafety.headSha}:refs/heads/main`],
    { cwd: rootDir, env: gitAuthEnv, timeout: 90_000, spawner },
  );
  if (pushRes.error || pushRes.status !== 0) {
    throw new Error(`App token 推送失败（仍有 ${aheadAfter} 个未推提交）：${(pushRes.stderr || pushRes.error?.message || '').slice(0, 200)}`);
  }
  return { pushed: true, sha, fullSha: finalSafety.headSha, ahead: aheadAfter };
}

const GALLERY_RETRY_LIMIT = 3;
const GALLERY_FAILURE_ALLOWANCE = 2;

export async function runPrecheck({
  rootDir = ROOT_DIR,
  skipPull = false,
  restartAfterPull,
  restartAuth = null,
  skipRemoteInbox = false,
  skipPush = false,
  homeDir = homedir(),
  localInboxDir = undefined,
  reportPath = null,
  tokenProvider = () => getIrisAppToken({ owner: 'PraiseZhu', repo: 'project-iris' }),
  docsFetcher = undefined,
  galleryBuilder = buildGallery,
  apiFetcher, syncBatch = syncUpstreams, privateCounts, previous,
  writerRole = 'writer',
  readRemote = (cwd, env) => {
    const result = runGit(['ls-remote', '--exit-code', 'origin', 'refs/heads/main'], { cwd, env });
    if (result.status !== 0) return null;
    return result.stdout.match(/^([a-f0-9]{40})\s+refs\/heads\/main\s*$/)?.[1] ?? null;
  },
  testRunner = (cwd) => spawnSync('npm', ['test'], { cwd, encoding: 'utf8', timeout: 120_000 }),
} = {}) {
  const startedAt = new Date().toISOString();
  const wakeReasons = [];
  const actions = [];
  const observations = {};
  const readHead = () => {
    const result = runGit(['rev-parse', '--verify', 'HEAD'], { cwd: rootDir });
    const sha = result.stdout?.trim();
    return result.status === 0 && /^[a-f0-9]{40}$/.test(sha) ? sha : null;
  };
  const cycle = { observations, code_commit: readHead() };
  // 0a. Run MJ compliance gate BEFORE any network fetch/download/sync (#22)
  // Allow pending queued media from an interrupted prior write to self-heal in Step 5; Step 6 re-runs strict check!
  let networkBlockedByCompliance = false;
  const preMjRes = checkNoMjViolations(rootDir, { allowPendingQueuedMedia: true });
  if (preMjRes.errors.length > 0) {
    networkBlockedByCompliance = true;
    wakeReasons.push(`下载前 MJ 条款门禁失败，已中止全部联网同步：${preMjRes.errors[0]}`);
  }

  // 非写端只回报状态，不执行收件、清理、拉取或领取授权。
  const initial = runGit(['status', '--porcelain', '-z', '-uall'], { cwd: rootDir });
  const branch = runGit(['branch', '--show-current'], { cwd: rootDir });
  // 默认日更也要续跑上轮留下的机械改动，混入其他本地修改则保全待审。
  const resumeOnly = parsePorcelainEntriesZ(initial.stdout, rootDir).every(({ path }) =>
    isMechanicalAllowedPath(path) || isOwnManifestTmpFile(path) || isOwnPreviewQueueTmpFile(path)
      || MEDIA_MANIFEST_SHARD_RE.test(path) || PREVIEW_QUEUE_SHARD_RE.test(path));
  if (writerRole !== 'writer' || branch.status !== 0 || branch.stdout.trim() !== 'main' ||
      initial.status !== 0 || (initial.stdout && !resumeOnly)) {
    observations.writer_ready = 'pending';
    return finishPrecheck({ schema_version: 2, status: 'WAKE', started_at: startedAt,
      finished_at: new Date().toISOString(), actions, wake_reasons: [...wakeReasons, '写入副本未就绪，已停止全部 GitHub 操作，保留现场待核对'],
      upstream_changed: [], docs_changed: false, inbox_collected: [], inbox_pending: [],
      inbox_hosts: [], inbox_warnings: [], gallery_failures: [], push: { pushed: false, sha: null, ahead: 0 },
      cycle, maintenance: summarize({ observations, privateCounts, previous }) }, reportPath);
  }
  observations.writer_ready = initial.stdout ? 'pending' : 'ok';

  // Mint PraiseBuild App token once in memory; if mint fails, STOP all GitHub operations immediately (#3)
  // 快进后的 --skip-pull 只防止重复拉取，--skip-push 仍需沿用父进程的上游读取授权。
  let appToken = skipPull && !networkBlockedByCompliance ? restartAuth : null;
  let githubDisabled = networkBlockedByCompliance;
  const needGithub = (!skipPull || !skipPush) && !networkBlockedByCompliance;
  if (needGithub && !appToken) {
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
      githubDisabled = true;
      wakeReasons.push(`git pull --ff-only 失败：${(pull.stderr || '').trim().slice(0, 160)}`);
    } else {
      const pulled = readHead();
      if (!cycle.code_commit || !pulled) throw new Error('无法核对拉取前后的代码提交');
      if (pulled !== cycle.code_commit) {
        // 静态导入的解析器和校验器仍是旧版本，只有新进程能继续本轮。
        if (!restartAfterPull) throw new Error('代码已更新，请重新启动预检');
        return restartAfterPull(appToken);
      }
      actions.push('ff-only pull 正常');
    }
  }

  // 2. Check daily upstream changes (only when GitHub is available)
  let upstreamCheck = { changed: [], errors: [] };
  if (githubDisabled) observations.writer_ready = 'failed';
  if (!githubDisabled) {
    upstreamCheck = checkDailyUpstreamChanges({ rootDir, ghEnv: ghAuthEnv, apiFetcher });
    observations.upstream_batch = upstreamCheck.errors.length ? 'failed' : 'unchanged';
    for (const err of upstreamCheck.errors) wakeReasons.push(err);
  }

  // 3. Check docs.midjourney.com text snapshot (max 1/day, atomic lock)
  let docsResult = { skipped: false, changed: false, changed_articles: [] };
  if (!networkBlockedByCompliance) {
    try {
      docsResult = fetchOfficialDocsSnapshot({ rootDir, ...(docsFetcher ? { fetcher: docsFetcher } : {}) });
      observations.official_docs = docsResult.failed_earlier_today ? 'failed'
        : docsResult.changed ? 'pending' : docsResult.failed_earlier_today === false ? 'unavailable' : 'unchanged';
      if (docsResult.failed_earlier_today) {
        wakeReasons.push(docsResult.reason);
      } else if (docsResult.changed) {
        const titles = (docsResult.changed_articles || []).slice(0, 8).map((a) => a.title).join('、');
        wakeReasons.push(`官方文档变更（${docsResult.changed_articles.length} 篇：${titles}），请在独立工作区评估更新 docs/spec 并开 PR`);
      }
    } catch (e) {
      observations.official_docs = 'failed';
      wakeReasons.push(`官方文档快照拉取失败：${e.message.slice(0, 160)}`);
    }
  }

  // 4. Collect inbox across Macs (with manifest verification and warning propagation)
  const inboxResult = collectInboxes({
    rootDir,
    skipRemote: skipRemoteInbox,
    homeDir,
    localInboxDir,
  });
  observations.confirmed_inbox = inboxResult.warnings.length ? 'failed'
    : inboxResult.pending.length ? 'pending' : 'unchanged';
  for (const w of inboxResult.warnings) wakeReasons.push(w);
  if (inboxResult.pending.length > 0) {
    wakeReasons.push(`inbox 有 ${inboxResult.pending.length} 条待整理实测件（${inboxResult.pending.slice(0, 5).join(', ')}），需打标、写评语并决定是否上「我的实测」`);
  }

  // 5. Sync upstream & rebuild gallery when daily upstream changed OR pending gallery media exists (#10)
  let galleryFailures = [];
  const statePath = join(rootDir, 'upstream/state.json');
  let syncSucceeded = false;

  let galleryStatus = 'unchanged';
  if (!githubDisabled && !upstreamCheck.errors.length && upstreamCheck.changed.length > 0) {
    const ids = upstreamCheck.changed.map((c) => c.id);
    actions.push(`检测到 ${ids.length} 个日常上游变更：${ids.join(', ')}`);
    observations.upstream_batch = 'failed';
    try {
      const result = await syncBatch({ onlyDaily: true, rootDir, ghEnv: ghAuthEnv });
      const daily = loadManifest(join(rootDir, 'upstream/manifest.json')).sources.filter(s => s.sync === 'daily');
      const state = loadState(statePath);
      const complete = upstreamCheck.changed.every(({ id, latestSha }) => state.sources?.[id]?.sha === latestSha)
        && !result.errors.length && result.summary.length === daily.length && daily.every(({ id }) =>
        result.summary.some(row => row.id === id && ['unchanged', 'updated'].includes(row.status) &&
          row.sha && row.sha === state.sources?.[id]?.sha));
      if (!complete) throw new Error(result.errors.join('；') || '来源清单与落盘版本不一致');
      syncSucceeded = true;
      observations.upstream_batch = 'ok';
    } catch (error) {
      wakeReasons.push(`上游解析失败（整批未通过核验）：${error.message.slice(0, 160)}`);
    }
  }

  // Unconditionally sweep ONLY unreferenced valid shards & own .tmp files before pending check / Step 6
  // (regardless of needsRebuild). Unknown files (e.g. jpg, subdirs) are NEVER deleted so strict Step 6 catches them.
  if (!networkBlockedByCompliance) {
    const preRemoved = cleanupShardGarbage(rootDir);
    if (preRemoved > 0) actions.push(`已清理 ${preRemoved} 个未引用分片或残留临时文件`);
  }

  const pendingGallery = findPendingGalleryItems(rootDir);
  const mediaState = loadState(statePath);
  const marked = Object.values(mediaState.sources || {}).filter(source => source.pending_media_failures);
  if (!networkBlockedByCompliance && (syncSucceeded || pendingGallery.needsRebuild || marked.length)) {
    if (!syncSucceeded && pendingGallery.needsRebuild) {
      actions.push(
        `检测到 ${pendingGallery.pendingItems.length} 项待补/未同步媒体、${pendingGallery.pendingRetries.length} 项待重试、renderPending=${pendingGallery.renderPending}、同步差异 ${pendingGallery.syncErrors?.length || 0} 项，独立触发画廊重建`,
      );
    }
    try {
      const galRes = await galleryBuilder({ rootDir });
      actions.push(`画廊刷新完成：新增下载 ${galRes.downloaded} 张，总计 ${galRes.totalMediaCount} 张（${galRes.totalMediaMB} MB）`);
      galleryStatus = galRes.failed > 0 ? 'failed' : 'ok';
      if (!galRes.failed && marked.length) {
        for (const source of marked) delete source.pending_media_failures;
        saveState(mediaState, statePath);
      }
      if (galRes.failed > 0) {
        galleryFailures = galRes.failures || [];
        const retries = galRes.pendingRetries || [];
        if (retries.length !== galRes.failed || !retries.every(isDownloadRetry)) {
          // Unclassified failures still block the batch. Preserve diagnostics without reverting the SHA.
          const state = loadState(statePath);
          for (const [id, count] of Object.entries(galRes.failedBySource || {})) {
            if (state.sources[id]) state.sources[id].pending_media_failures = count;
          }
          saveState(state, statePath);
          wakeReasons.push(`画廊存在未登记或非下载失败：${galleryFailures.slice(0, 3).join('；')}`);
        } else if (galRes.failed > GALLERY_FAILURE_ALLOWANCE || retries.some(x => x.attempts >= GALLERY_RETRY_LIMIT)) {
          const detail = retries.map(x => `${x.card_id} (${x.rel}) 连续${x.attempts}轮`).join('；');
          wakeReasons.push(`画廊下载失败达到告警条件：${detail}`);
        } else {
          galleryStatus = 'pending';
        }
      }
    } catch (e) {
      galleryStatus = 'failed';
      wakeReasons.push(`画廊重建异常中断（已停写保留现场）：${String(e?.message || e).slice(0, 200)}`);
    }
  }

  // Sweep once more right before strict Step 6 gates in case Step 5 left valid unreferenced shards or own .tmp
  if (!networkBlockedByCompliance) {
    cleanupShardGarbage(rootDir);
  }

  // 6. Run validations, gallery/queue/hash consistency check (#10), & tests
  const manifest = loadManifest(join(rootDir, 'upstream/manifest.json'));
  const mErrs = validateManifestObject(manifest);
  const cRes = validateDataDir(rootDir);
  const mjRes = checkNoMjViolations(rootDir);
  const rdRes = checkReadmeAndMedia(rootDir);
  const galConsistency = verifyGalleryConsistency(rootDir, { checkHashes: true });

  observations.gallery = !galConsistency.ok || rdRes.errors.length ? 'failed' : galleryStatus;
  if (mErrs.length || cRes.errors.length || mjRes.errors.length) observations.upstream_batch = 'failed';
  if (mErrs.length > 0) wakeReasons.push(`清单校验失败：${mErrs[0]}`);
  if (cRes.errors.length > 0) wakeReasons.push(`资源卡校验失败：${cRes.errors[0]}`);
  if (mjRes.errors.length > 0 && !networkBlockedByCompliance) wakeReasons.push(`MJ 条款门禁失败：${mjRes.errors[0]}`);
  if (rdRes.errors.length > 0) wakeReasons.push(`README / 媒体上限校验失败：${rdRes.errors[0]}`);
  if (!galConsistency.ok) wakeReasons.push(`画廊/队列/哈希一致性校验失败：${galConsistency.errors[0]}`);

  if (wakeReasons.length === 0) {
    const testRes = testRunner(rootDir);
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
      cycle.commit = pushResult.fullSha || runGit(['rev-parse', 'HEAD'], { cwd: rootDir }).stdout.trim();
      cycle.remote = readRemote(rootDir, gitAuthEnv);
      observations.push_readback = !cycle.remote ? 'unavailable' : cycle.commit !== cycle.remote ? 'failed'
        : pushResult.pushed ? 'ok' : 'unchanged';
      if (!cycle.remote || cycle.commit !== cycle.remote) wakeReasons.push('远端 main 回读不可用或提交不一致');
      if (pushResult.pushed) actions.push(`已用 PraiseBuild App 推送 main (${pushResult.sha})`);
    } catch (e) {
      observations.push_readback = 'failed';
      wakeReasons.push(e.message);
    }
  } else if (wakeReasons.length === 0 && !githubDisabled) {
    // Even if skipPush, check whether unpushed commits remain so we never falsely report SILENT_OK
    const safety = verifyMechanicalPushSafe(rootDir);
    if (!safety.ok) {
      observations.writer_ready = 'failed';
      wakeReasons.push(safety.reason);
    } else if (safety.ahead > 0 && !skipPush) {
      wakeReasons.push(`存在 ${safety.ahead} 个未推送到 origin/main 的本地提交`);
    }
  }

  cycle.commit ??= runGit(['rev-parse', 'HEAD'], { cwd: rootDir }).stdout.trim();
  if (cycle.remote && cycle.remote === cycle.commit) {
    const final = verifyMechanicalPushSafe(rootDir);
    const aligned = final.ok && !final.dirtyFiles.length && final.headSha === cycle.remote;
    observations.writer_ready = aligned ? 'ok' : 'pending';
    if (!aligned) wakeReasons.push('回读期间写入副本发生变化，保留现场待核对');
  }
  observations.public_index = observations.push_readback ? 'pending' : 'unavailable';
  const maintenance = summarize({ observations, privateCounts, previous });
  if (['pending', 'failed'].includes(maintenance.items.private_health.status)) wakeReasons.push('私有项目有待核事项');
  const status = wakeReasons.length > 0 ? 'WAKE' : 'SILENT_OK';
  const report = {
    schema_version: 2, cycle, maintenance,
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

  return finishPrecheck(report, reportPath);
}

function finishPrecheck(report, reportPath) {
  if (reportPath) {
    mkdirSync(join(reportPath, '..'), { recursive: true });
    writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  }

  return { exitCode: report.status === 'WAKE' ? 0 : 2, report };
}

async function main() {
  const args = process.argv.slice(2);
  const skipPull = args.includes('--skip-pull');
  const skipRemoteInbox = args.includes('--skip-remote-inbox');
  const skipPush = args.includes('--skip-push');
  // 只有完全省略角色才沿用原写端入口。缺值、重复和非法角色都不能写。
  const roles = args.flatMap((arg, i) => {
    if (arg === '--role') return [args[i + 1] ?? ''];
    return arg.startsWith('--role=') ? [arg.slice(7)] : [];
  });
  const writerRole = roles.length === 0 ? 'writer' : roles.length === 1 ? roles[0] : '';
  const rpIdx = args.indexOf('--report');
  const reportPath = rpIdx >= 0 ? args[rpIdx + 1] : null;

  const inherited = process.env.IRIS_PRECHECK_RESTART_AUTH;
  delete process.env.IRIS_PRECHECK_RESTART_AUTH;
  const { exitCode, report } = await runPrecheck({
    restartAuth: inherited,
    restartAfterPull(appToken) {
      const child = spawnSync(process.execPath, [process.argv[1], '--skip-pull', ...args], {
        stdio: 'inherit',
        env: { ...process.env, IRIS_PRECHECK_RESTART_AUTH: appToken },
      });
      if (child.error) throw child.error;
      process.exit(child.status ?? 1);
    },
    writerRole,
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
