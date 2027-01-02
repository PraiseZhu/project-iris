import { createHash, randomBytes, sign as cryptoSign } from 'node:crypto';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import {
  copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync,
  renameSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const MANIFEST_PATH = join(ROOT_DIR, 'upstream/manifest.json');
export const STATE_PATH = join(ROOT_DIR, 'upstream/state.json');
export const SPEC_OVERVIEW_PATH = join(ROOT_DIR, 'docs/spec/00-overview.md');
export const OFFICIAL_SNAPSHOT_PATH = join(ROOT_DIR, 'docs/official/snapshot.json');
export const MEDIA_MANIFEST_PATH = join(ROOT_DIR, 'media/manifest.json');

export const ALLOWED_OFFICIAL_DOC_HOST = 'docs.midjourney.com';
export const ALLOWED_OFFICIAL_DOC_PATH = '/hc/api/v2/en-us/articles.json';
// 2026-12-15 上游把分页地址迁到 Help Center 新路径（next_page 直接给新地址），两条都要放行。
export const ALLOWED_OFFICIAL_DOC_PATHS = Object.freeze([
  ALLOWED_OFFICIAL_DOC_PATH,
  '/api/v2/help_center/en-us/articles.json',
]);
const ALLOWED_OFFICIAL_DOC_QUERY_KEYS = new Set(['per_page', 'page', 'sort_by', 'sort_order']);
export const BLOCKED_MJ_HOST_SUFFIXES = Object.freeze([
  'midjourney.com',
  'mj.run',
  'discord.com',
  'discordapp.com',
  'discordapp.net',
]);

export const CARD_TYPES = Object.freeze([
  'prompt', 'sref', 'profile', 'combo', 'video_prompt', 'keyframe',
]);
export const MODEL_VERSIONS = Object.freeze([
  'v9', 'v8', 'v7', 'niji8', 'video-v1', 'unknown',
]);
export const SOURCE_KINDS = Object.freeze([
  'prompt', 'sref', 'lexicon', 'video', 'spec-crosscheck', 'ai-prompt',
]);
export const AI_PROMPT_CATEGORIES = Object.freeze(['coding', 'visual', 'gamedev', 'writing']);
export const AI_PROMPT_STATUSES = Object.freeze(['accepted', 'watchlist', 'rejected']);
export const SYNC_MODES = Object.freeze(['daily', 'once']);

export const MEDIA_MAX_FILE_BYTES = 150 * 1024;
export const MEDIA_MAX_TOTAL_BYTES = 250 * 1024 * 1024;
export const DEFAULT_MANIFEST_SHARD_LIMIT = 1000;
const MAX_REDIRECTS = 5;

export const MEDIA_MANIFEST_SHARD_RE = /^media\/manifest\.d\/[a-z0-9-]+-p\d{2}-([0-9a-f]{12})\.json$/;
export const PREVIEW_QUEUE_SHARD_RE = /^data\/preview-queue\.d\/[a-z0-9-]+-p\d{2}-([0-9a-f]{12})\.json$/;
export const MEDIA_MANIFEST_SHARD_TMP_RE = /^media\/manifest\.d\/\.[a-z0-9-]+-p\d{2}-[0-9a-f]{12}\.json\.\d+\.tmp$/;
export const MEDIA_MANIFEST_PRIMARY_TMP_RE = /^media\/manifest\.json\.\d+\.tmp$/;
export const PREVIEW_QUEUE_SHARD_TMP_RE = /^data\/preview-queue\.d\/\.[a-z0-9-]+-p\d{2}-[0-9a-f]{12}\.json\.\d+\.tmp$/;
export const PREVIEW_QUEUE_PRIMARY_TMP_RE = /^data\/preview-queue\.json\.\d+\.tmp$/;

/**
 * 严格识别属于 media/manifest 体系的清单文件：仅主文件及分片目录下一层严格匹配
 * `^<source_id>-p\d{2}-[0-9a-f]{12}\.json$` 的分片文件；.tmp、子目录、非 json 文件一律返回 false。
 */
export function isMediaManifestFile(relPath) {
  const norm = String(relPath || '').replace(/\\/g, '/').replace(/^\.\//, '');
  return norm === 'media/manifest.json' || MEDIA_MANIFEST_SHARD_RE.test(norm);
}

/**
 * 严格识别属于 data/preview-queue 体系的清单文件：仅主文件及分片目录下一层严格匹配
 * `^<source_id>-p\d{2}-[0-9a-f]{12}\.json$` 的分片文件；.tmp、子目录、非 json 文件一律返回 false。
 */
export function isPreviewQueueFile(relPath) {
  const norm = String(relPath || '').replace(/\\/g, '/').replace(/^\.\//, '');
  return norm === 'data/preview-queue.json' || PREVIEW_QUEUE_SHARD_RE.test(norm);
}

export function isOwnManifestTmpFile(relPath) {
  const norm = String(relPath || '').replace(/\\/g, '/').replace(/^\.\//, '');
  return MEDIA_MANIFEST_PRIMARY_TMP_RE.test(norm) || MEDIA_MANIFEST_SHARD_TMP_RE.test(norm);
}

export function isOwnPreviewQueueTmpFile(relPath) {
  const norm = String(relPath || '').replace(/\\/g, '/').replace(/^\.\//, '');
  return PREVIEW_QUEUE_PRIMARY_TMP_RE.test(norm) || PREVIEW_QUEUE_SHARD_TMP_RE.test(norm);
}

export function hasMediaManifestFiles(rootDir = ROOT_DIR) {
  return existsSync(join(rootDir, 'media/manifest.json'));
}

export function readPrimaryShardSet(rootDir = ROOT_DIR) {
  const manifestShards = new Set();
  const queueShards = new Set();
  const mmPath = join(rootDir, 'media/manifest.json');
  if (existsSync(mmPath)) {
    try {
      const mm = JSON.parse(readFileSync(mmPath, 'utf8'));
      for (const s of Array.isArray(mm.shards) ? mm.shards : []) {
        const norm = String(s || '').replace(/\\/g, '/').replace(/^\.\//, '');
        if (MEDIA_MANIFEST_SHARD_RE.test(norm)) manifestShards.add(norm);
      }
    } catch { /* ignore unreadable primary; strict checks will report */ }
  }
  const qPath = join(rootDir, 'data/preview-queue.json');
  if (existsSync(qPath)) {
    try {
      const q = JSON.parse(readFileSync(qPath, 'utf8'));
      for (const s of Array.isArray(q.shards) ? q.shards : []) {
        const norm = String(s || '').replace(/\\/g, '/').replace(/^\.\//, '');
        if (PREVIEW_QUEUE_SHARD_RE.test(norm)) queueShards.add(norm);
      }
    } catch { /* ignore unreadable primary; strict checks will report */ }
  }
  return {
    manifestShards,
    queueShards,
    allShards: new Set([...manifestShards, ...queueShards]),
  };
}

/**
 * 扫描分片目录与主文件同级目录中的异常条目：
 * - 严格模式（allowOwnGarbage=false）：只要出现主文件 `shards` 未列出的任何条目（含子目录、图片、.tmp、未引用分片），全部返回；
 * - 预检恢复模式（allowOwnGarbage=true，仅限 precheck Step 0a）：仅容忍符合严格分片命名的未引用分片与本脚本写出的 .tmp，
 *   图片、子目录、其他不认识的文件一律返回报错。
 */
export function findUnexpectedShardEntries(
  rootDir = ROOT_DIR,
  { kind, activeShards = [], allowOwnGarbage = false } = {},
) {
  const isManifest = kind === 'manifest';
  const dirRel = isManifest ? 'media/manifest.d' : 'data/preview-queue.d';
  const parentRel = isManifest ? 'media' : 'data';
  const shardRe = isManifest ? MEDIA_MANIFEST_SHARD_RE : PREVIEW_QUEUE_SHARD_RE;
  const shardTmpRe = isManifest ? MEDIA_MANIFEST_SHARD_TMP_RE : PREVIEW_QUEUE_SHARD_TMP_RE;
  const primaryTmpRe = isManifest ? MEDIA_MANIFEST_PRIMARY_TMP_RE : PREVIEW_QUEUE_PRIMARY_TMP_RE;
  const anyPrimaryTmpNameRe = isManifest
    ? /^manifest\.json(?:\.[^/]+)?\.tmp$/
    : /^preview-queue\.json(?:\.[^/]+)?\.tmp$/;
  const activeSet = new Set([...activeShards].map((s) => String(s || '').replace(/\\/g, '/').replace(/^\.\//, '')));
  const unexpected = [];

  const shardDirAbs = join(rootDir, dirRel);
  if (existsSync(shardDirAbs)) {
    for (const dirent of readdirSync(shardDirAbs, { withFileTypes: true })) {
      if (!dirent.isFile()) {
        unexpected.push(`${dirRel}/${dirent.name}/`);
        continue;
      }
      const rel = `${dirRel}/${dirent.name}`;
      if (activeSet.has(rel) && shardRe.test(rel)) continue;
      if (allowOwnGarbage && (shardRe.test(rel) || shardTmpRe.test(rel))) continue;
      unexpected.push(rel);
    }
  }

  const parentAbs = join(rootDir, parentRel);
  if (existsSync(parentAbs)) {
    for (const dirent of readdirSync(parentAbs, { withFileTypes: true })) {
      if (!dirent.isFile()) continue;
      if (!anyPrimaryTmpNameRe.test(dirent.name)) continue;
      const rel = `${parentRel}/${dirent.name}`;
      if (allowOwnGarbage && primaryTmpRe.test(rel)) continue;
      unexpected.push(rel);
    }
  }

  return unexpected.sort((a, b) => a.localeCompare(b));
}

function cleanupUnreferencedFilesInDir(dirPath, relPrefix, activeRelSet, { shardRe, shardTmpRe }) {
  if (!existsSync(dirPath)) return 0;
  let removed = 0;
  for (const dirent of readdirSync(dirPath, { withFileTypes: true })) {
    // Never delete subdirectories or non-files; strict gates will reject them and preserve the scene
    if (!dirent.isFile()) continue;
    const rel = `${relPrefix}/${dirent.name}`;
    const isUnreferencedShard = shardRe.test(rel) && !activeRelSet.has(rel);
    const isOwnTmp = shardTmpRe.test(rel);
    if (isUnreferencedShard || isOwnTmp) {
      try {
        unlinkSync(join(dirPath, dirent.name));
        removed += 1;
      } catch { /* ignore */ }
    }
  }
  return removed;
}

export function cleanupMediaManifestGarbage(rootDir = ROOT_DIR, mediaManifest = null) {
  const primaryPath = join(rootDir, 'media/manifest.json');
  let mm = mediaManifest;
  if (!mm) {
    if (!existsSync(primaryPath)) return 0;
    try {
      mm = JSON.parse(readFileSync(primaryPath, 'utf8'));
    } catch {
      return 0;
    }
  }
  const active = new Set(Array.isArray(mm.shards) ? mm.shards : []);
  let removed = cleanupUnreferencedFilesInDir(
    join(rootDir, 'media/manifest.d'),
    'media/manifest.d',
    active,
    { shardRe: MEDIA_MANIFEST_SHARD_RE, shardTmpRe: MEDIA_MANIFEST_SHARD_TMP_RE },
  );
  // Sweep ONLY our own leftover primary .tmp files in media/
  const mediaDir = join(rootDir, 'media');
  if (existsSync(mediaDir)) {
    for (const dirent of readdirSync(mediaDir, { withFileTypes: true })) {
      if (!dirent.isFile()) continue;
      if (MEDIA_MANIFEST_PRIMARY_TMP_RE.test(`media/${dirent.name}`)) {
        try {
          unlinkSync(join(mediaDir, dirent.name));
          removed += 1;
        } catch { /* ignore */ }
      }
    }
  }
  return removed;
}

export function cleanupPreviewQueueGarbage(rootDir = ROOT_DIR, previewQueue = null) {
  const primaryPath = join(rootDir, 'data/preview-queue.json');
  let pq = previewQueue;
  if (!pq) {
    if (!existsSync(primaryPath)) return 0;
    try {
      pq = JSON.parse(readFileSync(primaryPath, 'utf8'));
    } catch {
      return 0;
    }
  }
  const active = new Set(Array.isArray(pq.shards) ? pq.shards : []);
  let removed = cleanupUnreferencedFilesInDir(
    join(rootDir, 'data/preview-queue.d'),
    'data/preview-queue.d',
    active,
    { shardRe: PREVIEW_QUEUE_SHARD_RE, shardTmpRe: PREVIEW_QUEUE_SHARD_TMP_RE },
  );
  // Sweep ONLY our own leftover primary .tmp files in data/
  const dataDir = join(rootDir, 'data');
  if (existsSync(dataDir)) {
    for (const dirent of readdirSync(dataDir, { withFileTypes: true })) {
      if (!dirent.isFile()) continue;
      if (PREVIEW_QUEUE_PRIMARY_TMP_RE.test(`data/${dirent.name}`)) {
        try {
          unlinkSync(join(dataDir, dirent.name));
          removed += 1;
        } catch { /* ignore */ }
      }
    }
  }
  return removed;
}

export function cleanupShardGarbage(rootDir = ROOT_DIR) {
  return cleanupMediaManifestGarbage(rootDir) + cleanupPreviewQueueGarbage(rootDir);
}

export function loadMediaManifest(rootDir = ROOT_DIR) {
  const primaryPath = join(rootDir, 'media/manifest.json');
  if (!existsSync(primaryPath)) {
    return { schema_version: 1, shards: [], files: {}, pending_retries: [] };
  }
  const base = JSON.parse(readFileSync(primaryPath, 'utf8'));
  const shards = Array.isArray(base.shards) ? base.shards : [];
  const mergedFiles = { ...(base.files || {}) };
  const seenOrigin = new Map(Object.keys(mergedFiles).map((k) => [k, 'media/manifest.json']));

  for (const relShard of shards) {
    const norm = String(relShard || '').replace(/\\/g, '/');
    const match = MEDIA_MANIFEST_SHARD_RE.exec(norm);
    if (!match) {
      throw new Error(`media/manifest 分片路径格式非法：${relShard}`);
    }
    const expectedSha12 = match[1];
    const absShard = join(rootDir, norm);
    if (!existsSync(absShard)) {
      throw new Error(`media/manifest 缺失分片文件：${norm}`);
    }
    const raw = readFileSync(absShard, 'utf8');
    const actualSha12 = sha256Text(raw).slice(0, 12);
    if (actualSha12 !== expectedSha12) {
      throw new Error(`media/manifest 分片内容哈希校验失败：${norm}（期望 ${expectedSha12}，实际 ${actualSha12}）`);
    }
    const shard = JSON.parse(raw);
    for (const [k, v] of Object.entries(shard.files || {})) {
      if (seenOrigin.has(k)) {
        throw new Error(`media/manifest 键冲突（${k} 同时出现在 ${seenOrigin.get(k)} 与 ${norm}）`);
      }
      mergedFiles[k] = v;
      seenOrigin.set(k, norm);
    }
  }

  return {
    ...base,
    schema_version: base.schema_version || 1,
    shards: [...shards],
    pending_retries: Array.isArray(base.pending_retries) ? base.pending_retries : [],
    files: mergedFiles,
  };
}

function formatManifestObjectLines(headerObj, fileEntries) {
  const fileLines = fileEntries
    .map(([k, v]) => `    ${JSON.stringify(k)}: ${JSON.stringify(v)}`);
  const lines = ['{'];
  for (const [hk, hv] of Object.entries(headerObj)) {
    lines.push(`  ${JSON.stringify(hk)}: ${JSON.stringify(hv)},`);
  }
  lines.push('  "files": {');
  if (fileLines.length > 0) lines.push(fileLines.join(',\n'));
  lines.push('  }', '}', '');
  return lines.join('\n');
}

export function writeMediaManifest(
  rootDir = ROOT_DIR,
  mediaManifest,
  { shardLimit = DEFAULT_MANIFEST_SHARD_LIMIT } = {},
) {
  const primaryPath = join(rootDir, 'media/manifest.json');
  const shardDir = join(rootDir, 'media/manifest.d');
  mkdirSync(dirname(primaryPath), { recursive: true });

  const primaryEntries = [];
  const bySource = new Map();
  for (const [rel, meta] of Object.entries(mediaManifest.files || {})) {
    const isMine = rel.startsWith('media/mine/') || !meta?.source_id || meta.source_id === 'mine';
    if (isMine) {
      primaryEntries.push([rel, meta]);
    } else {
      if (!bySource.has(meta.source_id)) bySource.set(meta.source_id, []);
      bySource.get(meta.source_id).push([rel, meta]);
    }
  }

  const shardsToWrite = [];
  for (const sourceId of [...bySource.keys()].sort((a, b) => a.localeCompare(b))) {
    const entries = bySource.get(sourceId);
    if (entries.length > shardLimit) {
      entries.sort(([a], [b]) => a.localeCompare(b));
      let part = 1;
      for (let i = 0; i < entries.length; i += shardLimit) {
        const chunk = entries.slice(i, i + shardLimit);
        const content = formatManifestObjectLines(
          { schema_version: mediaManifest.schema_version || 1, source_id: sourceId, part },
          chunk,
        );
        const sha12 = sha256Text(content).slice(0, 12);
        const filename = `${sourceId}-p${String(part).padStart(2, '0')}-${sha12}.json`;
        shardsToWrite.push({ filename, rel: `media/manifest.d/${filename}`, content });
        part += 1;
      }
    } else {
      primaryEntries.push(...entries);
    }
  }

  primaryEntries.sort(([a], [b]) => a.localeCompare(b));

  // 1. Write all new content-addressed shards atomically (tmp -> rename); never overwrites old shards
  const shardRelPaths = [];
  if (shardsToWrite.length > 0) {
    mkdirSync(shardDir, { recursive: true });
    for (const s of shardsToWrite) {
      const target = join(shardDir, s.filename);
      const tmp = join(shardDir, `.${s.filename}.${process.pid}.tmp`);
      writeFileSync(tmp, s.content, 'utf8');
      renameSync(tmp, target);
      shardRelPaths.push(s.rel);
    }
  }

  // 2. Atomically write primary file with `shards` list — THIS is the single commit point
  const header = {
    schema_version: mediaManifest.schema_version || 1,
    updated_at: mediaManifest.updated_at || new Date().toISOString(),
  };
  if (mediaManifest.render_pending) {
    header.render_pending = true;
  }
  header.pending_retries = mediaManifest.pending_retries || [];
  header.shards = shardRelPaths;
  const tmpPrimary = `${primaryPath}.${process.pid}.tmp`;
  writeFileSync(tmpPrimary, formatManifestObjectLines(header, primaryEntries), 'utf8');
  renameSync(tmpPrimary, primaryPath);
  mediaManifest.shards = shardRelPaths;

  // 3. Garbage collect unreferenced old shards and leftover tmp files
  cleanupMediaManifestGarbage(rootDir, { shards: shardRelPaths });
}

export function loadPreviewQueue(rootDir = ROOT_DIR) {
  const primaryPath = join(rootDir, 'data/preview-queue.json');
  if (!existsSync(primaryPath)) {
    return { updated_at: null, shards: [], items: [] };
  }
  const base = JSON.parse(readFileSync(primaryPath, 'utf8'));
  const shards = Array.isArray(base.shards) ? base.shards : [];
  const mergedItems = [];
  const seenOrigin = new Map();

  for (const item of base.items || []) {
    const key = `${item?.bucket || ''}/${item?.filename || ''}`;
    seenOrigin.set(key, 'data/preview-queue.json');
    mergedItems.push(item);
  }

  for (const relShard of shards) {
    const norm = String(relShard || '').replace(/\\/g, '/');
    const match = PREVIEW_QUEUE_SHARD_RE.exec(norm);
    if (!match) {
      throw new Error(`data/preview-queue 分片路径格式非法：${relShard}`);
    }
    const expectedSha12 = match[1];
    const absShard = join(rootDir, norm);
    if (!existsSync(absShard)) {
      throw new Error(`data/preview-queue 缺失分片文件：${norm}`);
    }
    const raw = readFileSync(absShard, 'utf8');
    const actualSha12 = sha256Text(raw).slice(0, 12);
    if (actualSha12 !== expectedSha12) {
      throw new Error(`data/preview-queue 分片内容哈希校验失败：${norm}（期望 ${expectedSha12}，实际 ${actualSha12}）`);
    }
    const shard = JSON.parse(raw);
    for (const item of shard.items || []) {
      const key = `${item?.bucket || ''}/${item?.filename || ''}`;
      if (seenOrigin.has(key)) {
        throw new Error(`data/preview-queue 键冲突（${key} 同时出现在 ${seenOrigin.get(key)} 与 ${norm}）`);
      }
      seenOrigin.set(key, norm);
      mergedItems.push(item);
    }
  }

  return { ...base, shards: [...shards], items: mergedItems };
}

function formatQueueItemsJson(headerObj, items) {
  const lines = ['{'];
  for (const [hk, hv] of Object.entries(headerObj)) {
    lines.push(`  ${JSON.stringify(hk)}: ${JSON.stringify(hv)},`);
  }
  lines.push('  "items": [');
  if (items.length > 0) {
    lines.push(items.map((it) => `    ${JSON.stringify(it)}`).join(',\n'));
  }
  lines.push('  ]', '}', '');
  return lines.join('\n');
}

export function writePreviewQueue(
  rootDir = ROOT_DIR,
  items,
  { updatedAt = new Date().toISOString(), shardLimit = DEFAULT_MANIFEST_SHARD_LIMIT } = {},
) {
  const primaryPath = join(rootDir, 'data/preview-queue.json');
  const shardDir = join(rootDir, 'data/preview-queue.d');
  mkdirSync(dirname(primaryPath), { recursive: true });

  const primaryItems = [];
  const bySource = new Map();
  for (const item of items || []) {
    const sid = item?.source_id;
    if (!sid || sid === 'mine') {
      primaryItems.push(item);
    } else {
      if (!bySource.has(sid)) bySource.set(sid, []);
      bySource.get(sid).push(item);
    }
  }

  const shardsToWrite = [];
  for (const sourceId of [...bySource.keys()].sort((a, b) => a.localeCompare(b))) {
    const group = bySource.get(sourceId);
    if (group.length > shardLimit) {
      const sorted = [...group].sort((a, b) => (
        String(a.filename || '').localeCompare(String(b.filename || ''))
        || String(a.bucket || '').localeCompare(String(b.bucket || ''))
        || String(a.card_id || '').localeCompare(String(b.card_id || ''))
      ));
      let part = 1;
      for (let i = 0; i < sorted.length; i += shardLimit) {
        const chunk = sorted.slice(i, i + shardLimit);
        const content = formatQueueItemsJson({ source_id: sourceId, part }, chunk);
        const sha12 = sha256Text(content).slice(0, 12);
        const filename = `${sourceId}-p${String(part).padStart(2, '0')}-${sha12}.json`;
        shardsToWrite.push({ filename, rel: `data/preview-queue.d/${filename}`, content });
        part += 1;
      }
    } else {
      primaryItems.push(...group);
    }
  }

  // 1. Write all new content-addressed shards atomically (tmp -> rename); never overwrites old shards
  const shardRelPaths = [];
  if (shardsToWrite.length > 0) {
    mkdirSync(shardDir, { recursive: true });
    for (const s of shardsToWrite) {
      const target = join(shardDir, s.filename);
      const tmp = join(shardDir, `.${s.filename}.${process.pid}.tmp`);
      writeFileSync(tmp, s.content, 'utf8');
      renameSync(tmp, target);
      shardRelPaths.push(s.rel);
    }
  }

  // 2. Atomically write primary queue with `shards` list — THIS is the single commit point
  const tmpPrimary = `${primaryPath}.${process.pid}.tmp`;
  writeFileSync(tmpPrimary, formatQueueItemsJson({ updated_at: updatedAt, shards: shardRelPaths }, primaryItems), 'utf8');
  renameSync(tmpPrimary, primaryPath);

  // 3. Garbage collect unreferenced old shards and own leftover tmp files
  cleanupPreviewQueueGarbage(rootDir, { shards: shardRelPaths });
}

export function normalizeHost(raw) {
  if (!raw || typeof raw !== 'string') return '';
  try {
    const u = raw.includes('://') ? new URL(raw) : new URL(`https://${raw}`);
    return u.hostname.toLowerCase();
  } catch {
    return String(raw).toLowerCase().replace(/^https?:\/\//, '').split('/')[0].split(':')[0];
  }
}

export function isBlockedMjHost(hostOrUrl, { allowDocs = false } = {}) {
  const host = normalizeHost(hostOrUrl);
  if (!host) return false;
  if (allowDocs && host === ALLOWED_OFFICIAL_DOC_HOST) return false;
  return BLOCKED_MJ_HOST_SUFFIXES.some(
    (suffix) => host === suffix || host.endsWith(`.${suffix}`),
  );
}

export function isAllowedOfficialDocsUrl(url) {
  if (!url || typeof url !== 'string') return false;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  if (parsed.username || parsed.password) return false;
  if (parsed.port && parsed.port !== '443') return false;
  if (parsed.hostname.toLowerCase() !== ALLOWED_OFFICIAL_DOC_HOST) return false;
  if (!ALLOWED_OFFICIAL_DOC_PATHS.includes(parsed.pathname)) return false;
  for (const key of parsed.searchParams.keys()) {
    if (!ALLOWED_OFFICIAL_DOC_QUERY_KEYS.has(key)) return false;
  }
  return true;
}

export function isAllowedAssetUrl(url, manifest = null, { sourceId = null, allowedHosts = null } = {}) {
  if (!url || typeof url !== 'string') return false;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  if (parsed.username || parsed.password) return false;
  if (parsed.port && parsed.port !== '443') return false;
  const host = parsed.hostname.toLowerCase();
  if (isBlockedMjHost(host, { allowDocs: false })) return false;
  if (host === 'raw.githubusercontent.com' || host === 'github.com' || host === 'api.github.com') {
    return true;
  }
  const extraHosts = new Set();
  if (Array.isArray(allowedHosts)) {
    for (const h of allowedHosts) {
      const nh = normalizeHost(h);
      if (nh && !isBlockedMjHost(nh, { allowDocs: false })) extraHosts.add(nh);
    }
    return extraHosts.has(host);
  }
  const m = manifest || loadManifest();
  for (const s of m.sources || []) {
    if (sourceId && s.id !== sourceId) continue;
    for (const h of s.image_hosts || []) {
      const nh = normalizeHost(h);
      if (nh && !isBlockedMjHost(nh, { allowDocs: false })) extraHosts.add(nh);
    }
  }
  return extraHosts.has(host);
}

export function validateRequestUrl(
  url,
  { allowDocs = false, manifest = null, sourceId = null, allowedHosts = null } = {},
) {
  if (allowDocs) {
    if (!isAllowedOfficialDocsUrl(url)) {
      throw new Error(
        `官方文档请求仅允许 ${ALLOWED_OFFICIAL_DOC_PATHS.map((p) => `${ALLOWED_OFFICIAL_DOC_HOST}${p}`).join(' 或 ')}（HTTPS），已拒绝：${url}`,
      );
    }
    return;
  }
  if (isBlockedMjHost(url, { allowDocs: false })) {
    throw new Error(`禁止请求 MJ 站点：${url}`);
  }
  if (!isAllowedAssetUrl(url, manifest, { sourceId, allowedHosts })) {
    throw new Error(`URL 不在允许协议或该源域名白名单内：${url}`);
  }
}

export function matchIncludeGlob(filePath, pattern) {
  const normFile = String(filePath || '').replace(/\\/g, '/').replace(/^\.\//, '');
  const normPat = String(pattern || '').replace(/\\/g, '/').replace(/^\.\//, '').trim();
  if (!normPat || !normFile) return false;
  if (normPat === '**') return true;
  let re = '';
  let i = 0;
  while (i < normPat.length) {
    if (normPat.startsWith('/**/', i)) {
      re += '(?:/|/.+/)';
      i += 4;
    } else if (normPat.startsWith('**/', i) && i === 0) {
      re += '(?:.+/)?';
      i += 3;
    } else if (normPat.startsWith('/**', i) && i + 3 === normPat.length) {
      re += '(?:/.*)?';
      i += 3;
    } else if (normPat.startsWith('**', i)) {
      re += '.*';
      i += 2;
    } else if (normPat[i] === '*') {
      re += '[^/]*';
      i += 1;
    } else if (normPat[i] === '?') {
      re += '[^/]';
      i += 1;
    } else {
      re += normPat[i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      i += 1;
    }
  }
  return new RegExp(`^${re}$`).test(normFile);
}

export function loadManifest(manifestPath = MANIFEST_PATH) {
  return JSON.parse(readFileSync(manifestPath, 'utf8'));
}

export function isDownloadRetry(row) {
  return Number.isSafeInteger(row?.attempts) && row.attempts > 0
    && /^(download_error|HTTP [1-5]\d{2})$/.test(row.reason);
}

export function loadState(statePath = STATE_PATH) {
  if (!existsSync(statePath)) return { schema_version: 1, sources: {} };
  return JSON.parse(readFileSync(statePath, 'utf8'));
}

export function saveState(state, statePath = STATE_PATH) {
  mkdirSync(dirname(statePath), { recursive: true });
  const tmp = `${statePath}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  renameSync(tmp, statePath);
}

export function readJsonl(filePath) {
  if (!existsSync(filePath)) return [];
  const raw = readFileSync(filePath, 'utf8');
  const out = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    out.push(JSON.parse(trimmed));
  }
  return out;
}

export function writeJsonl(filePath, items) {
  mkdirSync(dirname(filePath), { recursive: true });
  const content = items.map((item) => JSON.stringify(item)).join('\n') + (items.length ? '\n' : '');
  const tmp = `${filePath}.tmp`;
  writeFileSync(tmp, content, 'utf8');
  renameSync(tmp, filePath);
}

/**
 * 自动分片写 JSONL：单文件超过 maxBytes（默认 750 KB，留足预提交 1 MB 门禁余量）时
 * 拆分为 <baseName>-p01.jsonl、<baseName>-p02.jsonl，并清理该源旧分片。
 */
export function writeShardedJsonl(dirPath, baseName, items, maxBytes = 750 * 1024) {
  mkdirSync(dirPath, { recursive: true });
  const shardRe = new RegExp(`^${baseName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:-p\\d+)?\\.jsonl$`);
  for (const name of readdirSync(dirPath)) {
    if (shardRe.test(name)) {
      try { unlinkSync(join(dirPath, name)); } catch { /* ignore */ }
    }
  }
  if (!items.length) return [];
  const lines = items.map((item) => `${JSON.stringify(item)}\n`);
  const totalBytes = lines.reduce((s, l) => s + Buffer.byteLength(l, 'utf8'), 0);
  if (totalBytes <= maxBytes) {
    const out = join(dirPath, `${baseName}.jsonl`);
    writeFileSync(out, lines.join(''), 'utf8');
    return [out];
  }
  const written = [];
  let buf = [];
  let curBytes = 0;
  let part = 1;
  const flush = () => {
    if (!buf.length) return;
    const out = join(dirPath, `${baseName}-p${String(part++).padStart(2, '0')}.jsonl`);
    writeFileSync(out, buf.join(''), 'utf8');
    written.push(out);
    buf = [];
    curBytes = 0;
  };
  for (const line of lines) {
    const b = Buffer.byteLength(line, 'utf8');
    if (buf.length > 0 && curBytes + b > maxBytes) flush();
    buf.push(line);
    curBytes += b;
  }
  flush();
  return written;
}

export function listJsonlFiles(dirPath) {
  if (!existsSync(dirPath)) return [];
  return readdirSync(dirPath)
    .filter((f) => f.endsWith('.jsonl'))
    .sort()
    .map((f) => join(dirPath, f));
}

export function loadAllCards(rootDir = ROOT_DIR) {
  const cards = [];
  for (const dir of [join(rootDir, 'data/mine'), join(rootDir, 'data/cards')]) {
    for (const file of listJsonlFiles(dir)) {
      for (const item of readJsonl(file)) {
        cards.push({ ...item, _file: file });
      }
    }
  }
  return cards;
}

export function loadAllAiPrompts(rootDir = ROOT_DIR) {
  return listJsonlFiles(join(rootDir, 'data/ai-prompts')).flatMap((file) => readJsonl(file));
}

export function loadAllLexicon(rootDir = ROOT_DIR) {
  const entries = [];
  for (const file of listJsonlFiles(join(rootDir, 'data/lexicon'))) {
    for (const item of readJsonl(file)) {
      entries.push({ ...item, _file: file });
    }
  }
  return entries;
}

export function extractMjRules(specPath = SPEC_OVERVIEW_PATH) {
  const md = readFileSync(specPath, 'utf8');
  const match = md.match(/```json\s+mj-rules\s*\r?\n([\s\S]*?)\r?\n```/);
  if (!match) throw new Error(`未在 ${specPath} 中找到 \`\`\`json mj-rules 规则块`);
  return JSON.parse(match[1]);
}

export function extractParamsFromPrompt(prompt = '') {
  const text = String(prompt || '').trim();
  const idx = text.search(/(?:^|\s)--[a-zA-Z]/);
  if (idx < 0) return { body: text, params: '' };
  return {
    body: text.slice(0, idx).trim(),
    params: text.slice(idx).trim(),
  };
}

export function detectModelVersion(text = '', fallback = 'unknown') {
  const s = String(text || '');
  if (/--video\b|--motion\s+(?:low|high)|--bs\s+[124]|--loop\b|--end\s+/i.test(s)) return 'video-v1';
  if (/--niji\s*8\b|niji\s*8\b/i.test(s)) return 'niji8';
  // Explicit legacy versions (--v 6.1, --v 6, --v 5, --niji 7, --niji 6) must NOT fall back to v7/v8/v9 (#18)
  if (/--niji\s*[1-7]\b|--v(?:ersion)?\s*[1-6](?:\.\d+)?\b/i.test(s)) return 'unknown';
  if (/--v(?:ersion)?\s*9\b|--thinking\b|\bMidjourney\s+V9\b|\bV9\b/i.test(s)) return 'v9';
  if (/--v(?:ersion)?\s*8(?:\.\d+)?\b|\bV8(?:\.\d+)?\b/i.test(s)) return 'v8';
  if (/--v(?:ersion)?\s*7\b|\bV7\b/i.test(s)) return 'v7';
  return fallback;
}

export function githubRawUrl(repo, ref, filePath) {
  const encoded = String(filePath).split('/').map(encodeURIComponent).join('/');
  return `https://raw.githubusercontent.com/${repo}/${ref}/${encoded}`;
}

function parseLocationHeader(rawHeaders) {
  let loc = null;
  for (const line of String(rawHeaders || '').split(/\r?\n/)) {
    const m = /^location:\s*(.+)$/i.exec(line.trim());
    if (m) loc = m[1].trim();
  }
  return loc;
}

const ALLOWED_CURL_VALUE_FLAGS = new Set(['--retry', '--max-time', '-D', '-o', '-w']);
const ALLOWED_CURL_BOOL_FLAGS = new Set(['-sS']);

/**
 * 强约束统一下载入口的 curl 参数（#22）：
 * 只允许单跳安全白名单参数，严禁任何自动跳转（-L/-Ls/-fsSL/--location）或外部配置参数。
 */
export function assertSafeCurlArgs(args) {
  if (!Array.isArray(args) || args.length === 0) {
    throw new Error('curl 参数不能为空');
  }
  let expectValueFor = null;
  let urlCount = 0;
  for (const raw of args) {
    const arg = String(raw);
    if (expectValueFor) {
      expectValueFor = null;
      continue;
    }
    if (arg.startsWith('-')) {
      if (
        /^-[a-zA-Z]*L[a-zA-Z]*$/.test(arg)
        || /^--location(?:-trusted)?(?:=.*)?$/i.test(arg)
        || /^--(?:next|config|url)(?:=.*)?$/i.test(arg)
        || /^-[a-zA-Z]*K[a-zA-Z]*$/.test(arg)
      ) {
        throw new Error(`禁止向统一下载入口传入 curl 跳转或高危参数：${arg}`);
      }
      if (ALLOWED_CURL_VALUE_FLAGS.has(arg)) {
        expectValueFor = arg;
        continue;
      }
      if (ALLOWED_CURL_BOOL_FLAGS.has(arg)) {
        continue;
      }
      throw new Error(`统一下载入口拒绝白名单外的 curl 参数：${arg}`);
    }
    urlCount += 1;
  }
  if (expectValueFor) {
    throw new Error(`curl 参数 ${expectValueFor} 缺少值`);
  }
  if (urlCount !== 1) {
    throw new Error(`统一下载入口单次只允许 1 个目标 URL（收到 ${urlCount} 个）`);
  }
  return args;
}

// raw 每次下载共享退避预算，跳转不重置计数。其他渠道沿用原策略。
const isRaw = url => new URL(url).hostname === 'raw.githubusercontent.com';
const RAW_RETRIES = 2;
const RAW_BACKOFF_MS = 250;
export const RAW_MAX_WAIT_MS = 750;
const TRANSIENT_CODES = new Set([5, 6, 7, 18, 28, 52, 55, 56, 'ETIMEDOUT', 'ECONNRESET',
  'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'EAI_AGAIN', 'EPIPE']);

function rawRetryBudget() {
  let retries = 0;
  let waited = 0;
  return (url, status, error) => {
    const transient = error ? TRANSIENT_CODES.has(error.code) : status >= 500 && status < 600;
    if (!transient || !isRaw(url)) {
      if (error) throw error;
      return 0;
    }
    const wait = RAW_BACKOFF_MS * 2 ** retries;
    if (retries >= RAW_RETRIES || waited + wait > RAW_MAX_WAIT_MS) {
      const message = error ? error.message : `HTTP ${status}: ${url}`;
      throw new Error(`${message}（已重试 ${retries} 次）`, { cause: error });
    }
    waited += wait;
    retries++;
    console.warn(`raw 下载 ${error?.code ?? 'HTTP ' + status}，${wait}ms 后第 ${retries} 次重试`);
    return wait;
  };
}

function fetchHop(fetcher, args, budget) {
  for (;;) {
    let result, error;
    try { result = fetcher(...args); } catch (e) { error = e; }
    const wait = budget(args[0], result?.status, error);
    if (!wait) return result;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait);
  }
}

async function fetchHopAsync(fetcher, args, budget) {
  for (;;) {
    let result, error;
    try { result = await fetcher(...args); } catch (e) { error = e; }
    const wait = budget(args[0], result?.status, error);
    if (!wait) return result;
    await delay(wait);
  }
}

export function buildSafeCurlArgs(url, bodyPath, headerPath, timeoutSec) {
  const sec = Number(timeoutSec);
  if (!Number.isFinite(sec) || sec <= 0 || sec > 300) {
    throw new Error(`非法的 curl 超时参数：${timeoutSec}`);
  }
  return assertSafeCurlArgs([
    '-sS',
    '--retry', isRaw(url) ? '0' : '2',
    '--max-time', String(Math.round(sec)),
    '-D', String(headerPath),
    '-o', String(bodyPath),
    '-w', '%{http_code}',
    String(url),
  ]);
}

function curlSingleHopSync(url, bodyPath, headerPath, timeoutSec) {
  // Never pass redirect-following flags: redirects are inspected and validated hop-by-hop.
  const args = buildSafeCurlArgs(url, bodyPath, headerPath, timeoutSec);
  const r = spawnSync(
    'curl',
    args,
    { encoding: 'utf8', timeout: (timeoutSec + 10) * 1000 },
  );
  if (r.error || r.status !== 0) {
    const error = new Error(`curl 请求失败 (${r.status}): ${url} ${(r.stderr || r.error?.message || '').trim().slice(0, 140)}`);
    error.code = r.error?.code ?? r.status;
    throw error;
  }
  const status = Number((r.stdout || '').trim());
  const rawHeaders = existsSync(headerPath) ? readFileSync(headerPath, 'utf8') : '';
  return { status, location: parseLocationHeader(rawHeaders) };
}

async function curlSingleHopAsync(url, bodyPath, headerPath, timeoutSec) {
  // Never pass redirect-following flags: redirects are inspected and validated hop-by-hop.
  const args = buildSafeCurlArgs(url, bodyPath, headerPath, timeoutSec);
  const { stdout } = await execFileAsync(
    'curl',
    args,
    { encoding: 'utf8', timeout: (timeoutSec + 10) * 1000, maxBuffer: 4 * 1024 * 1024 },
  );
  const status = Number((stdout || '').trim());
  const rawHeaders = existsSync(headerPath) ? readFileSync(headerPath, 'utf8') : '';
  return { status, location: parseLocationHeader(rawHeaders) };
}

function makeTempPair(prefix) {
  const tag = `${prefix}-${process.pid}-${Date.now()}-${randomBytes(4).toString('hex')}`;
  return {
    bodyPath: join(tmpdir(), `${tag}.body`),
    headerPath: join(tmpdir(), `${tag}.hdr`),
  };
}

function safeUnlink(p) {
  try {
    if (existsSync(p)) unlinkSync(p);
  } catch { /* ignore */ }
}

function moveOrCopyFile(src, dest) {
  mkdirSync(dirname(dest), { recursive: true });
  try {
    renameSync(src, dest);
  } catch {
    copyFileSync(src, dest);
    safeUnlink(src);
  }
}

export function curlText(
  url,
  {
    timeoutSec = 30,
    allowDocs = false,
    manifest = null,
    sourceId = null,
    allowedHosts = null,
    maxRedirects = MAX_REDIRECTS,
    hopFetcher = curlSingleHopSync,
  } = {},
) {
  const budget = rawRetryBudget();
  let currentUrl = url;
  const { bodyPath, headerPath } = makeTempPair('iris-txt');
  try {
    for (let hop = 0; hop <= maxRedirects; hop++) {
      validateRequestUrl(currentUrl, { allowDocs, manifest, sourceId, allowedHosts });
      const { status, location } = fetchHop(hopFetcher, [currentUrl, bodyPath, headerPath, timeoutSec], budget);
      if (status >= 300 && status < 400) {
        if (!location) throw new Error(`重定向缺少 Location 头 (HTTP ${status}): ${currentUrl}`);
        if (hop === maxRedirects) throw new Error(`重定向次数超过上限 (${maxRedirects}): ${currentUrl}`);
        currentUrl = new URL(location, currentUrl).toString();
        continue;
      }
      if (status < 200 || status >= 300) {
        throw new Error(`HTTP ${status}: ${currentUrl}`);
      }
      return existsSync(bodyPath) ? readFileSync(bodyPath, 'utf8') : '';
    }
    throw new Error(`重定向次数超过上限 (${maxRedirects}): ${url}`);
  } finally {
    safeUnlink(bodyPath);
    safeUnlink(headerPath);
  }
}

export function curlDownload(
  url,
  destPath,
  {
    timeoutSec = 30,
    manifest = null,
    sourceId = null,
    allowedHosts = null,
    maxRedirects = MAX_REDIRECTS,
    hopFetcher = curlSingleHopSync,
  } = {},
) {
  const budget = rawRetryBudget();
  let currentUrl = url;
  const { bodyPath, headerPath } = makeTempPair('iris-dl');
  try {
    for (let hop = 0; hop <= maxRedirects; hop++) {
      validateRequestUrl(currentUrl, { allowDocs: false, manifest, sourceId, allowedHosts });
      const { status, location } = fetchHop(hopFetcher, [currentUrl, bodyPath, headerPath, timeoutSec], budget);
      if (status >= 300 && status < 400) {
        if (!location) throw new Error(`下载重定向缺少 Location 头 (HTTP ${status}): ${currentUrl}`);
        if (hop === maxRedirects) throw new Error(`下载重定向次数超过上限 (${maxRedirects}): ${currentUrl}`);
        currentUrl = new URL(location, currentUrl).toString();
        continue;
      }
      if (status < 200 || status >= 300) {
        throw new Error(`curl 下载失败 (HTTP ${status}): ${currentUrl}`);
      }
      moveOrCopyFile(bodyPath, destPath);
      return destPath;
    }
    throw new Error(`下载重定向次数超过上限 (${maxRedirects}): ${url}`);
  } finally {
    safeUnlink(bodyPath);
    safeUnlink(headerPath);
  }
}

export async function fetchTextSafeAsync(
  url,
  {
    timeoutSec = 25,
    allowDocs = false,
    manifest = null,
    sourceId = null,
    allowedHosts = null,
    maxRedirects = MAX_REDIRECTS,
    hopFetcher = curlSingleHopAsync,
  } = {},
) {
  const budget = rawRetryBudget();
  let currentUrl = url;
  const { bodyPath, headerPath } = makeTempPair('iris-atxt');
  try {
    for (let hop = 0; hop <= maxRedirects; hop++) {
      validateRequestUrl(currentUrl, { allowDocs, manifest, sourceId, allowedHosts });
      const { status, location } = await fetchHopAsync(hopFetcher, [currentUrl, bodyPath, headerPath, timeoutSec], budget);
      if (status >= 300 && status < 400) {
        if (!location) throw new Error(`重定向缺少 Location 头 (HTTP ${status}): ${currentUrl}`);
        if (hop === maxRedirects) throw new Error(`重定向次数超过上限 (${maxRedirects}): ${currentUrl}`);
        currentUrl = new URL(location, currentUrl).toString();
        continue;
      }
      if (status < 200 || status >= 300) {
        throw new Error(`HTTP ${status}: ${currentUrl}`);
      }
      return existsSync(bodyPath) ? readFileSync(bodyPath, 'utf8') : '';
    }
    throw new Error(`重定向次数超过上限 (${maxRedirects}): ${url}`);
  } finally {
    safeUnlink(bodyPath);
    safeUnlink(headerPath);
  }
}

export async function downloadFileSafeAsync(
  url,
  destPath,
  {
    timeoutSec = 30,
    manifest = null,
    sourceId = null,
    allowedHosts = null,
    maxRedirects = MAX_REDIRECTS,
    hopFetcher = curlSingleHopAsync,
  } = {},
) {
  const budget = rawRetryBudget();
  let currentUrl = url;
  const { bodyPath, headerPath } = makeTempPair('iris-adl');
  try {
    for (let hop = 0; hop <= maxRedirects; hop++) {
      validateRequestUrl(currentUrl, { allowDocs: false, manifest, sourceId, allowedHosts });
      const { status, location } = await fetchHopAsync(hopFetcher, [currentUrl, bodyPath, headerPath, timeoutSec], budget);
      if (status >= 300 && status < 400) {
        if (!location) throw new Error(`下载重定向缺少 Location 头 (HTTP ${status}): ${currentUrl}`);
        if (hop === maxRedirects) throw new Error(`下载重定向次数超过上限 (${maxRedirects}): ${currentUrl}`);
        currentUrl = new URL(location, currentUrl).toString();
        continue;
      }
      if (status < 200 || status >= 300) {
        throw new Error(`下载失败 (HTTP ${status}): ${currentUrl}`);
      }
      moveOrCopyFile(bodyPath, destPath);
      return destPath;
    }
    throw new Error(`下载重定向次数超过上限 (${maxRedirects}): ${url}`);
  } finally {
    safeUnlink(bodyPath);
    safeUnlink(headerPath);
  }
}

export function ghApiJson(endpoint, { maxBuffer = 32 * 1024 * 1024, env = process.env } = {}) {
  const out = execFileSync('gh', ['api', endpoint], { encoding: 'utf8', maxBuffer, env });
  return JSON.parse(out);
}

export function sha256File(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

export function sha256Text(text) {
  return createHash('sha256').update(String(text)).digest('hex');
}

export function todayShanghai() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date());
}

export function walkFiles(dirPath, out = []) {
  if (!existsSync(dirPath)) return out;
  for (const name of readdirSync(dirPath)) {
    const full = join(dirPath, name);
    const st = statSync(full);
    if (st.isDirectory()) walkFiles(full, out);
    else out.push(full);
  }
  return out;
}

// Memory-only installation token cache: NEVER persisted to disk.
const MEMORY_TOKEN_CACHE = new Map();

export function clearIrisAppTokenCache() {
  MEMORY_TOKEN_CACHE.clear();
}

function signAppJwt(appId, privateKeyPem) {
  const b64 = (v) => Buffer.from(v).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const header = b64(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payload = b64(JSON.stringify({ iat: now - 60, exp: now + 300, iss: String(appId) }));
  const sig = cryptoSign('sha256', Buffer.from(`${header}.${payload}`), privateKeyPem);
  return `${header}.${payload}.${b64(sig)}`;
}

/**
 * 构造仅通过环境变量传递给 git 子进程的 GitHub App 认证配置（绝不写入命令行参数或磁盘）。
 */
export function buildGitAuthEnv(token, baseEnv = process.env) {
  if (!token || typeof token !== 'string') {
    throw new Error('buildGitAuthEnv 需要有效的 GitHub App 令牌');
  }
  const env = { ...baseEnv, GIT_TERMINAL_PROMPT: '0' };
  const prevCount = Number.parseInt(env.GIT_CONFIG_COUNT || '0', 10);
  const idx = Number.isFinite(prevCount) && prevCount > 0 ? prevCount : 0;
  const authHeader = `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`;
  env.GIT_CONFIG_COUNT = String(idx + 1);
  env[`GIT_CONFIG_KEY_${idx}`] = 'http.https://github.com/.extraheader';
  env[`GIT_CONFIG_VALUE_${idx}`] = authHeader;
  return env;
}

/**
 * 构造仅限定给子进程使用的 gh 认证环境（不污染全局 process.env）。
 */
export function buildGhAuthEnv(token, baseEnv = process.env) {
  if (!token || typeof token !== 'string') {
    throw new Error('buildGhAuthEnv 需要有效的 GitHub App 令牌');
  }
  return { ...baseEnv, GH_TOKEN: token };
}

/**
 * 使用 PraiseBuild GitHub App 签发限定于 PraiseZhu/project-iris 的 contents:write 令牌。
 * 令牌仅缓存在当前进程内存中，绝不落盘、绝不打印。
 */
export function getIrisAppToken({
  owner = 'PraiseZhu',
  repo = 'project-iris',
  spawner = spawnSync,
} = {}) {
  const cacheKey = `${owner.toLowerCase()}/${repo.toLowerCase()}`;
  const nowMs = Date.now();
  const cached = MEMORY_TOKEN_CACHE.get(cacheKey);
  if (cached && typeof cached.token === 'string' && cached.expiresAt - nowMs > 10 * 60 * 1000) {
    return cached.token;
  }

  const mintScript = `
import { sign as cryptoSign } from 'node:crypto';
const b64 = (v) => Buffer.from(v).toString('base64url');
const appId = process.env.GITHUB_PRAISEBUILD_APP_ID;
const key = process.env.GITHUB_PRAISEBUILD_APP_KEY;
if (!appId || !key) { console.error('MISSING_SECRETS'); process.exit(2); }
const now = Math.floor(Date.now() / 1000);
const h = b64(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
const p = b64(JSON.stringify({ iat: now - 60, exp: now + 300, iss: String(appId) }));
const jwt = h + '.' + p + '.' + b64(cryptoSign('sha256', Buffer.from(h + '.' + p), key));
const headers = { Accept: 'application/vnd.github+json', Authorization: 'Bearer ' + jwt, 'X-GitHub-Api-Version': '2022-11-28' };
const iRes = await fetch('https://api.github.com/app/installations?per_page=100', { headers, signal: AbortSignal.timeout(15000) });
if (!iRes.ok) { console.error('INSTALL_HTTP_' + iRes.status); process.exit(3); }
const list = await iRes.json();
const inst = list.find((x) => String(x?.account?.login || '').toLowerCase() === ${JSON.stringify(owner.toLowerCase())});
if (!inst) { console.error('NO_INSTALL'); process.exit(4); }
const tRes = await fetch('https://api.github.com/app/installations/' + inst.id + '/access_tokens', {
  method: 'POST',
  headers: { ...headers, 'Content-Type': 'application/json' },
  body: JSON.stringify({ repositories: [${JSON.stringify(repo)}], permissions: { contents: 'write', metadata: 'read' } }),
  signal: AbortSignal.timeout(15000),
});
if (!tRes.ok) { console.error('TOKEN_HTTP_' + tRes.status); process.exit(5); }
const td = await tRes.json();
process.stdout.write(JSON.stringify({ token: td.token, expiresAt: Date.parse(td.expires_at) }));
`;

  let res = spawner(
    'agent-secret',
    ['run', 'GITHUB_PRAISEBUILD_APP_ID', 'GITHUB_PRAISEBUILD_APP_KEY', '--', 'node', '--input-type=module'],
    { input: mintScript, encoding: 'utf8', timeout: 25_000 },
  );
  if (res.error || res.status !== 0) {
    res = spawner(
      'ssh',
      ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', 'm4-pro',
        "zsh -lc 'agent-secret run GITHUB_PRAISEBUILD_APP_ID GITHUB_PRAISEBUILD_APP_KEY -- node --input-type=module'"],
      { input: mintScript, encoding: 'utf8', timeout: 30_000 },
    );
  }
  if (res.error || res.status !== 0) {
    throw new Error(`PraiseBuild App 令牌签发失败：${(res.stderr || res.error?.message || '').trim().slice(0, 200)}`);
  }
  const parsed = JSON.parse(res.stdout);
  if (!parsed?.token || !Number.isFinite(parsed.expiresAt)) {
    throw new Error('PraiseBuild App 返回无效令牌');
  }
  MEMORY_TOKEN_CACHE.set(cacheKey, {
    owner,
    repo,
    token: parsed.token,
    expiresAt: parsed.expiresAt,
  });
  return parsed.token;
}

export { signAppJwt };
