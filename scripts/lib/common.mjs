import { createHash, sign as cryptoSign } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync, existsSync, mkdirSync, readdirSync, readFileSync,
  renameSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const MANIFEST_PATH = join(ROOT_DIR, 'upstream/manifest.json');
export const STATE_PATH = join(ROOT_DIR, 'upstream/state.json');
export const SPEC_OVERVIEW_PATH = join(ROOT_DIR, 'docs/spec/00-overview.md');
export const OFFICIAL_SNAPSHOT_PATH = join(ROOT_DIR, 'docs/official/snapshot.json');
export const MEDIA_MANIFEST_PATH = join(ROOT_DIR, 'media/manifest.json');

export const ALLOWED_OFFICIAL_DOC_HOST = 'docs.midjourney.com';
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
  'prompt', 'sref', 'lexicon', 'video', 'spec-crosscheck',
]);
export const SYNC_MODES = Object.freeze(['daily', 'once']);

export const MEDIA_MAX_FILE_BYTES = 150 * 1024;
export const MEDIA_MAX_TOTAL_BYTES = 250 * 1024 * 1024;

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

export function isAllowedAssetUrl(url, manifest = null) {
  if (!url || typeof url !== 'string') return false;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  const host = parsed.hostname.toLowerCase();
  if (isBlockedMjHost(host, { allowDocs: false })) return false;
  if (host === 'raw.githubusercontent.com' || host === 'github.com' || host === 'api.github.com') {
    return true;
  }
  const m = manifest || loadManifest();
  const extraHosts = new Set();
  for (const s of m.sources || []) {
    for (const h of s.image_hosts || []) extraHosts.add(normalizeHost(h));
  }
  return extraHosts.has(host);
}

export function loadManifest(manifestPath = MANIFEST_PATH) {
  return JSON.parse(readFileSync(manifestPath, 'utf8'));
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
  if (/--v(?:ersion)?\s*9\b|--thinking\b|\bMidjourney\s+V9\b|\bV9\b/i.test(s)) return 'v9';
  if (/--v(?:ersion)?\s*8(?:\.\d)?\b|\bV8(?:\.\d)?\b/i.test(s)) return 'v8';
  if (/--v(?:ersion)?\s*7\b|\bV7\b/i.test(s)) return 'v7';
  return fallback;
}

export function githubRawUrl(repo, ref, filePath) {
  const encoded = String(filePath).split('/').map(encodeURIComponent).join('/');
  return `https://raw.githubusercontent.com/${repo}/${ref}/${encoded}`;
}

export function curlText(url, { timeoutSec = 30, allowDocs = false, manifest = null } = {}) {
  if (isBlockedMjHost(url, { allowDocs })) {
    throw new Error(`禁止请求 MJ 站点：${url}`);
  }
  if (!allowDocs && !isAllowedAssetUrl(url, manifest)) {
    throw new Error(`URL 不在白名单内：${url}`);
  }
  return execFileSync('curl', ['-fsSL', '--retry', '2', '--max-time', String(timeoutSec), url], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
}

export function curlDownload(url, destPath, { timeoutSec = 30, manifest = null } = {}) {
  if (isBlockedMjHost(url, { allowDocs: false })) {
    throw new Error(`禁止下载 MJ 站点资源：${url}`);
  }
  if (!isAllowedAssetUrl(url, manifest)) {
    throw new Error(`下载 URL 不在白名单内：${url}`);
  }
  mkdirSync(dirname(destPath), { recursive: true });
  const tmp = `${destPath}.dl.tmp`;
  const r = spawnSync('curl', ['-fsSL', '--retry', '2', '--max-time', String(timeoutSec), '-o', tmp, url], {
    encoding: 'utf8',
    timeout: (timeoutSec + 10) * 1000,
  });
  if (r.error || r.status !== 0) {
    throw new Error(`curl 下载失败 (${r.status}): ${url} ${(r.stderr || '').trim().slice(0, 120)}`);
  }
  renameSync(tmp, destPath);
  return destPath;
}

export function ghApiJson(endpoint, { maxBuffer = 32 * 1024 * 1024 } = {}) {
  const out = execFileSync('gh', ['api', endpoint], { encoding: 'utf8', maxBuffer });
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

const APP_TOKEN_CACHE = join(homedir(), '.claude/state/iris-praisebuild-token.json');

function signAppJwt(appId, privateKeyPem) {
  const b64 = (v) => Buffer.from(v).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const header = b64(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payload = b64(JSON.stringify({ iat: now - 60, exp: now + 300, iss: String(appId) }));
  const sig = cryptoSign('sha256', Buffer.from(`${header}.${payload}`), privateKeyPem);
  return `${header}.${payload}.${b64(sig)}`;
}

/**
 * 使用 PraiseBuild GitHub App 签发限定于 PraiseZhu/project-iris 的 contents:write 令牌。
 * 令牌仅缓存在 ~/.claude/state/iris-praisebuild-token.json（0600），绝不打印。
 */
export function getIrisAppToken({ owner = 'PraiseZhu', repo = 'project-iris' } = {}) {
  const nowMs = Date.now();
  try {
    if (existsSync(APP_TOKEN_CACHE)) {
      const cached = JSON.parse(readFileSync(APP_TOKEN_CACHE, 'utf8'));
      if (
        cached?.owner === owner
        && cached?.repo === repo
        && typeof cached.token === 'string'
        && cached.expiresAt - nowMs > 10 * 60 * 1000
      ) {
        return cached.token;
      }
    }
  } catch { /* ignore stale cache */ }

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

  let res = spawnSync(
    'agent-secret',
    ['run', 'GITHUB_PRAISEBUILD_APP_ID', 'GITHUB_PRAISEBUILD_APP_KEY', '--', 'node', '--input-type=module'],
    { input: mintScript, encoding: 'utf8', timeout: 25_000 },
  );
  if (res.error || res.status !== 0) {
    res = spawnSync(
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
  try {
    mkdirSync(dirname(APP_TOKEN_CACHE), { recursive: true, mode: 0o700 });
    const tmp = `${APP_TOKEN_CACHE}.tmp`;
    writeFileSync(tmp, JSON.stringify({ owner, repo, token: parsed.token, expiresAt: parsed.expiresAt }), { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, APP_TOKEN_CACHE);
  } catch { /* cache write failure is non-fatal */ }
  return parsed.token;
}

export { signAppJwt };
