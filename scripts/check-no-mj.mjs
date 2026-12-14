#!/usr/bin/env node
import { existsSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ROOT_DIR, isAllowedAssetUrl, isAllowedOfficialDocsUrl, isBlockedMjHost, loadManifest, walkFiles,
} from './lib/common.mjs';

const UNIFIED_NET_OWNER = 'scripts/lib/common.mjs';
const SELF_SCANNER = 'scripts/check-no-mj.mjs';
const ALLOWED_SELF_FILES = new Set([UNIFIED_NET_OWNER, SELF_SCANNER]);

const URL_LITERAL_RE = /https?:\/\/[^\s'"`)\]}<>]+/gi;
const CURL_REDIRECT_FLAG_RE = /(?:^|[\s'"`(\[,])(?:-[a-zA-Z]*L[a-zA-Z]*|--location(?:-trusted)?)(?=$|[\s'"`),\]])/;
const DIRECT_NET_CALL_RE = /\b(?:fetch|wget)\s*\(|\b(?:http|https)\s*\.\s*(?:get|request)\s*\(|\bfrom\s+['"]node:(?:http|https)['"]|\brequire\s*\(\s*['"](?:node:)?(?:http|https)['"]\s*\)|\b(?:spawn|spawnSync|execFile|execFileSync|exec|execSync)\s*\(\s*['"`](?:[^'"`]*\b)?(?:curl|wget)\b/i;
const REQUEST_CALL_START_RE = /\b(?:fetch|curlText|curlDownload|fetchTextSafeAsync|downloadFileSafeAsync|request|get|download|spawn|spawnSync|execFile|execFileSync|exec|execSync)\s*\(/g;

function lineNumberAt(text, index) {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i++) {
    if (text[i] === '\n') line += 1;
  }
  return line;
}

/**
 * 去除 JS 单行/块注释（保留字符串与模板字面量中的 `https://`），返回等长空白替换后的源码以维持行号一致。
 */
function stripJsCommentsPreserveLines(src) {
  let out = '';
  let i = 0;
  let quote = null;
  while (i < src.length) {
    const ch = src[i];
    const next = src[i + 1];
    if (quote) {
      out += ch;
      if (ch === '\\' && i + 1 < src.length) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === '\'' || ch === '"' || ch === '`') {
      quote = ch;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '/') {
      while (i < src.length && src[i] !== '\n') {
        out += ' ';
        i += 1;
      }
      continue;
    }
    if (ch === '/' && next === '*') {
      out += '  ';
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) {
        out += src[i] === '\n' ? '\n' : ' ';
        i += 1;
      }
      if (i < src.length) {
        out += '  ';
        i += 2;
      }
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/**
 * 从左括号位置提取平衡括号内的完整调用片段（支持多行参数与嵌套括号）。
 */
function extractBalancedCall(src, openParenIdx) {
  let depth = 0;
  let quote = null;
  for (let i = openParenIdx; i < src.length; i++) {
    const ch = src[i];
    if (quote) {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '\'' || ch === '"' || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth === 0) return src.slice(openParenIdx, i + 1);
    }
  }
  return src.slice(openParenIdx, Math.min(src.length, openParenIdx + 800));
}

function isAllowedDocsUrlLiteral(rawUrl) {
  // Handle template literals like `https://docs.midjourney.com/hc/api/v2/en-us/articles.json?page=${p}`
  const cleaned = rawUrl.replace(/\$\{[^}]*\}/g, '1').replace(/[.,;]+$/, '');
  return isAllowedOfficialDocsUrl(cleaned);
}

/**
 * 扫描单个脚本源码文本，检测：
 * 1. 非统一下载入口（scripts/lib/common.mjs）直接发起网络请求/调用 curl；
 * 2. 单行/多行 curl 自动跳转参数（-L、-Ls、-sL、-fsSL、--location、--location-trusted）；
 * 3. 对 docs.midjourney.com 请求非纯文字 API 路径（如图片/附件/网页）；
 * 4. 对 MJ / mj.run / Discord 站点的请求或非法字面量引用。
 */
export function scanScriptContentForMjViolations(rel, content) {
  const errors = [];
  if (rel === SELF_SCANNER) return errors;

  const code = stripJsCommentsPreserveLines(String(content || ''));

  // A. Enforce unified network/download entry point (#22)
  if (rel !== UNIFIED_NET_OWNER) {
    const directMatch = DIRECT_NET_CALL_RE.exec(code);
    if (directMatch) {
      const ln = lineNumberAt(code, directMatch.index);
      errors.push(`${rel}:${ln}: 禁止绕过统一下载入口（scripts/lib/common.mjs）直接调用 curl/fetch/http`);
    }
  }

  // B. Inspect every balanced network/process call across multiple lines (#22)
  REQUEST_CALL_START_RE.lastIndex = 0;
  let m;
  while ((m = REQUEST_CALL_START_RE.exec(code)) !== null) {
    const openIdx = m.index + m[0].length - 1;
    const callText = extractBalancedCall(code, openIdx);
    const fullCall = `${m[0].slice(0, -1)}${callText}`;
    const ln = lineNumberAt(code, m.index);

    // Check multiline & combined curl redirect flags (-L, -Ls, -sL, -fsSL, --location)
    if (/\bcurl\b/i.test(fullCall) && CURL_REDIRECT_FLAG_RE.test(fullCall)) {
      errors.push(`${rel}:${ln}: 禁止使用 curl 自动跳转参数（-L/-Ls/--location），必须逐跳校验目标域名`);
    }

    // Check URLs inside request/download calls (including multiline args & docs non-text paths)
    for (const um of fullCall.matchAll(URL_LITERAL_RE)) {
      const rawUrl = um[0];
      let host = '';
      try {
        host = new URL(rawUrl.replace(/\$\{[^}]*\}/g, '1')).hostname.toLowerCase();
      } catch {
        host = '';
      }
      if (host === 'docs.midjourney.com') {
        if (!isAllowedDocsUrlLiteral(rawUrl)) {
          errors.push(`${rel}:${ln}: 禁止向 docs.midjourney.com 请求非纯文字 API 路径/图片资源 (${rawUrl})`);
        }
      } else if (isBlockedMjHost(rawUrl, { allowDocs: false })) {
        errors.push(`${rel}:${ln}: 脚本存在对 MJ 站点的请求 (${rawUrl})`);
      }
    }
  }

  // C. Also check shell-continuation curl strings outside call parens (e.g. `const cmd = 'curl \\\n -Ls ...'`)
  const joinedContinuations = code.replace(/\\\r?\n/g, ' ');
  for (const cm of joinedContinuations.matchAll(/\bcurl\b[^;`\n]*?(?:-[a-zA-Z]*L[a-zA-Z]*|--location(?:-trusted)?)(?=$|[\s'"`),\]])/g)) {
    const ln = lineNumberAt(joinedContinuations, cm.index);
    const msg = `${rel}:${ln}: 禁止使用 curl 自动跳转参数（-L/-Ls/--location），必须逐跳校验目标域名`;
    if (!errors.some((e) => e.includes('禁止使用 curl 自动跳转参数') && e.startsWith(`${rel}:`))) {
      errors.push(msg);
    }
  }

  // D. Check all literal URLs across the file (including docs.midjourney.com non-API paths & MJ hosts)
  const lines = code.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    for (const um of line.matchAll(URL_LITERAL_RE)) {
      const rawUrl = um[0];
      let host = '';
      try {
        host = new URL(rawUrl.replace(/\$\{[^}]*\}/g, '1')).hostname.toLowerCase();
      } catch {
        host = '';
      }
      if (host === 'docs.midjourney.com') {
        if (!isAllowedDocsUrlLiteral(rawUrl)) {
          const msg = `${rel}:${i + 1}: 禁止向 docs.midjourney.com 请求非纯文字 API 路径/图片资源 (${rawUrl})`;
          if (!errors.includes(msg)) errors.push(msg);
        }
        continue;
      }
      if (!ALLOWED_SELF_FILES.has(rel) && isBlockedMjHost(rawUrl, { allowDocs: false })) {
        // Allow constructing read-only human job link `mj_job_url` (never fetched)
        if (/mj_job_url/.test(line) && host === 'www.midjourney.com' && /\/jobs\//.test(rawUrl)) {
          continue;
        }
        const msg = `${rel}:${i + 1}: 脚本引用禁止的 MJ 域名 (${host})`;
        if (!errors.some((e) => e.startsWith(`${rel}:${i + 1}:`) && e.includes('MJ 站点'))) {
          errors.push(msg);
        }
      }
    }
  }

  return errors;
}

export function checkNoMjViolations(rootDir = ROOT_DIR) {
  const errors = [];
  const manifestPath = join(rootDir, 'upstream/manifest.json');
  const manifest = existsSync(manifestPath) ? loadManifest(manifestPath) : { sources: [] };

  // 1. Check manifest image_hosts
  for (const s of manifest.sources || []) {
    for (const host of s.image_hosts || []) {
      if (isBlockedMjHost(host, { allowDocs: false })) {
        errors.push(`manifest(${s.id}): image_hosts 含禁止的 MJ 域名 ${host}`);
      }
    }
  }

  // 2. Scan scripts/**/*.mjs for MJ site requests, forbidden curl flags, docs image requests, and bypassed entries
  const scriptsDir = join(rootDir, 'scripts');
  for (const file of walkFiles(scriptsDir).filter((f) => f.endsWith('.mjs'))) {
    const rel = relative(rootDir, file).replace(/\\/g, '/');
    const content = readFileSync(file, 'utf8');
    errors.push(...scanScriptContentForMjViolations(rel, content));
  }

  // 3. Check media/ provenance manifest
  const mediaDir = join(rootDir, 'media');
  const mediaFiles = walkFiles(mediaDir)
    .map((f) => relative(rootDir, f).replace(/\\/g, '/'))
    .filter((rel) => !rel.endsWith('media/manifest.json') && !rel.endsWith('.gitkeep'));

  const mediaManifestPath = join(rootDir, 'media/manifest.json');
  let mediaManifest = { files: {} };
  if (existsSync(mediaManifestPath)) {
    mediaManifest = JSON.parse(readFileSync(mediaManifestPath, 'utf8'));
  } else if (mediaFiles.length > 0) {
    errors.push('media/ 存在文件但缺少 media/manifest.json 来源登记表');
  }

  const entries = mediaManifest.files || {};
  for (const [rel, meta] of Object.entries(entries)) {
    const srcUrl = meta?.source_url || '';
    if (srcUrl === 'local-inbox' && rel.startsWith('media/mine/')) continue;
    if (!srcUrl) {
      errors.push(`media/manifest.json(${rel}): 缺少 source_url`);
      continue;
    }
    if (isBlockedMjHost(srcUrl, { allowDocs: false })) {
      errors.push(`media/manifest.json(${rel}): source_url 指向禁止的 MJ 站点 (${srcUrl})`);
    } else if (!isAllowedAssetUrl(srcUrl, manifest, { sourceId: meta?.source_id || null })) {
      errors.push(`media/manifest.json(${rel}): source_url 不在该源域名白名单内 (${srcUrl})`);
    }
  }

  for (const rel of mediaFiles) {
    if (!entries[rel]) {
      errors.push(`media 文件未登记来源：${rel}`);
    }
  }

  return { errors, mediaChecked: mediaFiles.length };
}

function main() {
  const rootDir = process.argv[2] || ROOT_DIR;
  const { errors, mediaChecked } = checkNoMjViolations(rootDir);
  if (errors.length > 0) {
    console.error(`[check-no-mj] 发现 ${errors.length} 处 MJ 条款违规：`);
    for (const err of errors.slice(0, 30)) console.error(`  - ${err}`);
    process.exit(1);
  }
  console.log(`[check-no-mj] 通过：脚本合规（统一下载入口/无自动跳转/零非文字文档请求），已核验 ${mediaChecked} 个媒体文件来源（零 MJ 站点下载）`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main();
}
