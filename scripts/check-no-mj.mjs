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
const CURL_REDIRECT_FLAG_RE = /(?:^|[\s'"`(\[,])(?:-[a-zA-Z]*L[a-zA-Z]*|--location(?:-trusted)?)(?=$|[\s'"`),\]=])/;
const CURL_FORBIDDEN_FLAG_TOKEN_RE = /^(?:-[a-zA-Z]*L[a-zA-Z]*|-[a-zA-Z]*K[a-zA-Z]*|--location(?:-trusted)?(?:=.*)?|--next|--config(?:=.*)?)$/i;
const PROCESS_EXEC_FNS = new Set(['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync']);
const NETWORK_CALL_FNS = new Set([
  'fetch', 'wget', 'curlText', 'curlDownload', 'fetchTextSafeAsync', 'downloadFileSafeAsync',
  'request', 'get', 'download', ...PROCESS_EXEC_FNS,
]);
const DIRECT_HTTP_MODULES = new Set(['http', 'https', 'node:http', 'node:https']);
const GLOBAL_OBJ_NAMES = new Set(['globalThis', 'global', 'window', 'self']);
const REGEX_PRECEDING_KEYWORDS = new Set([
  'return', 'case', 'throw', 'in', 'instanceof', 'typeof', 'void', 'delete',
  'new', 'yield', 'await', 'of', 'else', 'do', 'export', 'default',
]);
const CONDITIONAL_PAREN_KEYWORDS = new Set(['if', 'while', 'for', 'with']);

function decodeSimpleEscapes(inner) {
  return inner.replace(/\\(.)/gs, (_m, c) => {
    if (c === 'n') return '\n';
    if (c === 'r') return '\r';
    if (c === 't') return '\t';
    if (c === '\n' || c === '\r') return '';
    return c;
  });
}

function canStartRegex(prevSig, lastClosedParenWasCondition) {
  if (!prevSig) return true;
  if (prevSig.type === 'identifier') return REGEX_PRECEDING_KEYWORDS.has(prevSig.value);
  if (prevSig.type === 'punct') {
    if (prevSig.value === ')') return lastClosedParenWasCondition;
    if (prevSig.value === ']' || prevSig.value === '++' || prevSig.value === '--') return false;
    return true;
  }
  return false;
}

/**
 * JS 词法分析器：精确区分代码 token、注释、正则字面量、字符串字面量与模板字面量（支持嵌套 `${...}`）（#22）。
 */
export function tokenizeJs(src) {
  const s = String(src || '');
  const tokens = [];
  let i = 0;
  let line = 1;
  let prevSig = null;
  let lastClosedParenWasCondition = false;
  let nextTplGroupId = 1;
  const parenStack = [];
  const templateStack = [];

  const pushSig = (tok) => {
    tokens.push(tok);
    prevSig = tok;
  };

  // Optional shebang at start of file
  if (s.startsWith('#!')) {
    const start = 0;
    while (i < s.length && s[i] !== '\n') i += 1;
    tokens.push({ type: 'comment', value: s.slice(start, i), raw: s.slice(start, i), start, end: i, line });
  }

  const readTemplateChunk = (groupId) => {
    const start = i;
    const startLine = line;
    let raw = '';
    while (i < s.length) {
      const ch = s[i];
      if (ch === '\\' && i + 1 < s.length) {
        const next = s[i + 1];
        raw += ch + next;
        if (next === '\n') line += 1;
        i += 2;
        continue;
      }
      if (ch === '`') {
        i += 1;
        pushSig({
          type: 'template',
          value: decodeSimpleEscapes(raw),
          raw,
          start,
          end: i,
          line: startLine,
          tplGroupId: groupId,
        });
        return;
      }
      if (ch === '$' && s[i + 1] === '{') {
        pushSig({
          type: 'template',
          value: decodeSimpleEscapes(raw),
          raw,
          start,
          end: i,
          line: startLine,
          tplGroupId: groupId,
        });
        const exprStart = i;
        i += 2;
        templateStack.push({ braceDepth: 0, groupId });
        pushSig({ type: 'punct', value: '${', raw: '${', start: exprStart, end: i, line });
        return;
      }
      if (ch === '\n') line += 1;
      raw += ch;
      i += 1;
    }
    pushSig({
      type: 'template',
      value: decodeSimpleEscapes(raw),
      raw,
      start,
      end: i,
      line: startLine,
      tplGroupId: groupId,
    });
  };

  while (i < s.length) {
    const ch = s[i];
    const next = s[i + 1];

    // Whitespace
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\f' || ch === '\v' || ch === '\n') {
      if (ch === '\n') line += 1;
      i += 1;
      continue;
    }

    // Single-line comment
    if (ch === '/' && next === '/') {
      const start = i;
      const startLine = line;
      i += 2;
      while (i < s.length && s[i] !== '\n') i += 1;
      tokens.push({ type: 'comment', value: s.slice(start, i), raw: s.slice(start, i), start, end: i, line: startLine });
      continue;
    }

    // Block comment
    if (ch === '/' && next === '*') {
      const start = i;
      const startLine = line;
      i += 2;
      while (i < s.length && !(s[i] === '*' && s[i + 1] === '/')) {
        if (s[i] === '\n') line += 1;
        i += 1;
      }
      if (i < s.length) i += 2;
      tokens.push({ type: 'comment', value: s.slice(start, i), raw: s.slice(start, i), start, end: i, line: startLine });
      continue;
    }

    // String literal ('...' or "...")
    if (ch === '\'' || ch === '"') {
      const quote = ch;
      const start = i;
      const startLine = line;
      i += 1;
      let inner = '';
      while (i < s.length) {
        const c = s[i];
        if (c === '\\' && i + 1 < s.length) {
          const n = s[i + 1];
          inner += c + n;
          if (n === '\n') line += 1;
          i += 2;
          continue;
        }
        if (c === quote) {
          i += 1;
          break;
        }
        if (c === '\n') line += 1;
        inner += c;
        i += 1;
      }
      pushSig({
        type: 'string',
        value: decodeSimpleEscapes(inner),
        raw: s.slice(start, i),
        start,
        end: i,
        line: startLine,
      });
      lastClosedParenWasCondition = false;
      continue;
    }

    // Template literal (`...`)
    if (ch === '`') {
      i += 1;
      const groupId = nextTplGroupId++;
      readTemplateChunk(groupId);
      lastClosedParenWasCondition = false;
      continue;
    }

    // Regex literal vs division operator
    if (ch === '/' && canStartRegex(prevSig, lastClosedParenWasCondition)) {
      const start = i;
      const startLine = line;
      let j = i + 1;
      let inClass = false;
      let closed = false;
      while (j < s.length) {
        const c = s[j];
        if (c === '\n' || c === '\r') break;
        if (c === '\\' && j + 1 < s.length) {
          j += 2;
          continue;
        }
        if (c === '[') inClass = true;
        else if (c === ']') inClass = false;
        else if (c === '/' && !inClass) {
          j += 1;
          while (j < s.length && /[a-zA-Z]/.test(s[j])) j += 1;
          closed = true;
          break;
        }
        j += 1;
      }
      if (closed) {
        const raw = s.slice(start, j);
        i = j;
        pushSig({ type: 'regex', value: raw, raw, start, end: i, line: startLine });
        lastClosedParenWasCondition = false;
        continue;
      }
    }

    // Template expression closing brace
    if (ch === '}' && templateStack.length > 0) {
      const top = templateStack[templateStack.length - 1];
      if (top.braceDepth === 0) {
        templateStack.pop();
        const start = i;
        i += 1;
        pushSig({ type: 'punct', value: '}', raw: '}', start, end: i, line });
        readTemplateChunk(top.groupId);
        lastClosedParenWasCondition = false;
        continue;
      }
      top.braceDepth -= 1;
      const start = i;
      i += 1;
      pushSig({ type: 'punct', value: '}', raw: '}', start, end: i, line });
      lastClosedParenWasCondition = false;
      continue;
    }

    if (ch === '{' && templateStack.length > 0) {
      templateStack[templateStack.length - 1].braceDepth += 1;
    }

    // Identifier / keyword
    if (/[A-Za-z_$]/.test(ch)) {
      const start = i;
      i += 1;
      while (i < s.length && /[\w$]/.test(s[i])) i += 1;
      const val = s.slice(start, i);
      pushSig({ type: 'identifier', value: val, raw: val, start, end: i, line });
      lastClosedParenWasCondition = false;
      continue;
    }

    // Number literal
    if (/\d/.test(ch)) {
      const start = i;
      i += 1;
      while (i < s.length && /[\w.]/.test(s[i])) i += 1;
      const val = s.slice(start, i);
      pushSig({ type: 'number', value: val, raw: val, start, end: i, line });
      lastClosedParenWasCondition = false;
      continue;
    }

    // Multi-char punctuators
    const three = s.slice(i, i + 3);
    const two = s.slice(i, i + 2);
    if (three === '===' || three === '!==' || three === '...') {
      pushSig({ type: 'punct', value: three, raw: three, start: i, end: i + 3, line });
      i += 3;
      lastClosedParenWasCondition = false;
      continue;
    }
    if (['=>', '==', '!=', '<=', '>=', '++', '--', '&&', '||', '??'].includes(two)) {
      pushSig({ type: 'punct', value: two, raw: two, start: i, end: i + 2, line });
      i += 2;
      lastClosedParenWasCondition = false;
      continue;
    }

    // Single-char punctuator
    if (ch === '(') {
      parenStack.push(prevSig?.type === 'identifier' && CONDITIONAL_PAREN_KEYWORDS.has(prevSig.value));
      lastClosedParenWasCondition = false;
    } else if (ch === ')') {
      lastClosedParenWasCondition = parenStack.length > 0 ? Boolean(parenStack.pop()) : false;
    } else {
      lastClosedParenWasCondition = false;
    }
    pushSig({ type: 'punct', value: ch, raw: ch, start: i, end: i + 1, line });
    i += 1;
  }

  return tokens;
}

function findMatchingParenTokenIndex(sigTokens, openIdx) {
  let depth = 0;
  for (let i = openIdx; i < sigTokens.length; i++) {
    const t = sigTokens[i];
    if (t.type === 'punct' && t.value === '(') depth += 1;
    else if (t.type === 'punct' && t.value === ')') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return Math.min(sigTokens.length - 1, openIdx + 120);
}

function isAllowedDocsUrlLiteral(rawUrl) {
  // Handle template literals like `https://docs.midjourney.com/hc/api/v2/en-us/articles.json?page=${p}`
  const cleaned = rawUrl.replace(/\$\{[^}]*\}/g, '1').replace(/[.,;]+$/, '');
  return isAllowedOfficialDocsUrl(cleaned);
}

function collectTextLiterals(sigTokens) {
  const literals = [];
  const tplGroups = new Map();
  for (let idx = 0; idx < sigTokens.length; idx++) {
    const t = sigTokens[idx];
    if (t.type === 'string') {
      literals.push({ text: t.value, line: t.line, tokenIdx: idx });
    } else if (t.type === 'template') {
      if (!tplGroups.has(t.tplGroupId)) {
        tplGroups.set(t.tplGroupId, { parts: [], line: t.line, tokenIdx: idx });
      }
      tplGroups.get(t.tplGroupId).parts.push(t.value);
    }
  }
  for (const g of tplGroups.values()) {
    literals.push({ text: g.parts.join('${1}'), line: g.line, tokenIdx: g.tokenIdx });
  }
  return literals;
}

/**
 * 扫描单个脚本源码文本（基于 JS 词法分析，严格区分代码、正则、注释和字符串），检测：
 * 1. 非统一下载入口（scripts/lib/common.mjs）直接发起网络请求/调用 curl；
 * 2. 单行/多行/独立参数数组中的 curl 自动跳转与高危参数（-L、-Ls、-sL、-fsSL、--location、--location-trusted、-K/--config）；
 * 3. 对 docs.midjourney.com 请求非纯文字 API 路径（如图片/附件/网页）；
 * 4. 对 MJ / mj.run / Discord 站点的请求或非法字面量引用。
 */
export function scanScriptContentForMjViolations(rel, content) {
  const errors = [];
  if (rel === SELF_SCANNER) return errors;

  const rawText = String(content || '');
  const rawLines = rawText.split(/\r?\n/);
  const tokens = tokenizeJs(rawText);
  const sig = tokens.filter((t) => t.type !== 'comment');

  const pushUnique = (msg) => {
    if (!errors.includes(msg)) errors.push(msg);
  };

  // Collect token indices inside network/process call argument spans
  const callSpans = [];
  for (let i = 0; i < sig.length; i++) {
    const t = sig[i];
    const next = sig[i + 1];
    if (t.type !== 'identifier' || next?.type !== 'punct' || next.value !== '(') continue;
    const prev = sig[i - 1];
    const prev2 = sig[i - 2];

    if (NETWORK_CALL_FNS.has(t.value)) {
      const closeIdx = findMatchingParenTokenIndex(sig, i + 1);
      callSpans.push({ fnName: t.value, nameIdx: i, openIdx: i + 1, closeIdx, line: t.line, prev, prev2 });
    }
  }

  const isInsideNetworkCall = (tokenIdx) => callSpans.some((s) => tokenIdx >= s.openIdx && tokenIdx <= s.closeIdx);

  // A. Enforce unified network/download entry point (#22) using real code tokens (never fires on strings/comments/regex)
  if (rel !== UNIFIED_NET_OWNER) {
    for (let i = 0; i < sig.length; i++) {
      const t = sig[i];
      const next = sig[i + 1];
      const prev = sig[i - 1];
      const prev2 = sig[i - 2];

      // Direct fetch(...) / globalThis.fetch(...) / wget(...)
      if (t.type === 'identifier' && (t.value === 'fetch' || t.value === 'wget') && next?.type === 'punct' && next.value === '(') {
        const isPropAccess = prev?.type === 'punct' && prev.value === '.';
        const isGlobalProp = isPropAccess && prev2?.type === 'identifier' && GLOBAL_OBJ_NAMES.has(prev2.value);
        const isFnDecl = prev?.type === 'identifier' && (prev.value === 'function' || prev.value === 'async');
        if ((!isPropAccess && !isFnDecl) || isGlobalProp) {
          pushUnique(`${rel}:${t.line}: 禁止绕过统一下载入口（scripts/lib/common.mjs）直接调用 curl/fetch/http`);
        }
      }

      // http.get(...) / https.request(...)
      if (
        t.type === 'identifier' && (t.value === 'http' || t.value === 'https')
        && next?.type === 'punct' && next.value === '.'
        && sig[i + 2]?.type === 'identifier' && (sig[i + 2].value === 'get' || sig[i + 2].value === 'request')
        && sig[i + 3]?.type === 'punct' && sig[i + 3].value === '('
      ) {
        pushUnique(`${rel}:${t.line}: 禁止绕过统一下载入口（scripts/lib/common.mjs）直接调用 curl/fetch/http`);
      }

      // import ... from 'node:http' / require('http') / import('https')
      if (t.type === 'identifier' && t.value === 'from' && next?.type === 'string' && DIRECT_HTTP_MODULES.has(next.value)) {
        pushUnique(`${rel}:${t.line}: 禁止绕过统一下载入口（scripts/lib/common.mjs）直接调用 curl/fetch/http`);
      }
      if (
        t.type === 'identifier' && (t.value === 'require' || t.value === 'import')
        && next?.type === 'punct' && next.value === '('
        && sig[i + 2]?.type === 'string' && DIRECT_HTTP_MODULES.has(sig[i + 2].value)
      ) {
        pushUnique(`${rel}:${t.line}: 禁止绕过统一下载入口（scripts/lib/common.mjs）直接调用 curl/fetch/http`);
      }
    }

    // Direct child_process invocation of curl/wget
    for (const span of callSpans) {
      if (!PROCESS_EXEC_FNS.has(span.fnName)) continue;
      const firstArg = sig[span.openIdx + 1];
      if (
        (firstArg?.type === 'string' || firstArg?.type === 'template')
        && /(?:^|[/\\\s])(?:curl|wget)(?:\s|$)/i.test(firstArg.value)
      ) {
        pushUnique(`${rel}:${span.line}: 禁止绕过统一下载入口（scripts/lib/common.mjs）直接调用 curl/fetch/http`);
      }
    }
  }

  // B. Check curl redirect / dangerous flags in BOTH inline calls AND standalone argument arrays/strings (#22)
  const literals = collectTextLiterals(sig);
  const fileMentionsCurl = rel === UNIFIED_NET_OWNER || literals.some((lit) => /\bcurl\b/i.test(lit.text));

  for (const span of callSpans) {
    if (!PROCESS_EXEC_FNS.has(span.fnName)) continue;
    const spanStrings = sig
      .slice(span.openIdx, span.closeIdx + 1)
      .filter((t) => t.type === 'string' || t.type === 'template');
    const isCurlCall = spanStrings.some((t) => /\bcurl\b/i.test(t.value));
    if (!isCurlCall) continue;
    for (const st of spanStrings) {
      const joined = st.value.replace(/\\\r?\n/g, ' ').trim();
      if (CURL_FORBIDDEN_FLAG_TOKEN_RE.test(joined) || CURL_REDIRECT_FLAG_RE.test(joined)) {
        pushUnique(`${rel}:${st.line}: 禁止使用 curl 自动跳转或高危参数（-L/-Ls/--location/-K/--config），必须逐跳校验目标域名`);
      }
    }
  }

  if (fileMentionsCurl) {
    for (const lit of literals) {
      const joined = lit.text.replace(/\\\r?\n/g, ' ');
      const trimmed = joined.trim();
      // Catch standalone flag tokens placed in separate arrays/constants (e.g. `const flags = ['-Ls']`)
      if (CURL_FORBIDDEN_FLAG_TOKEN_RE.test(trimmed)) {
        pushUnique(`${rel}:${lit.line}: 禁止在 curl 参数数组/字符串中使用自动跳转或高危参数 (${trimmed})`);
        continue;
      }
      // Catch shell command strings combining curl + redirect flag across lines
      if (/\bcurl\b/i.test(joined) && CURL_REDIRECT_FLAG_RE.test(joined)) {
        pushUnique(`${rel}:${lit.line}: 禁止使用 curl 自动跳转参数（-L/-Ls/--location），必须逐跳校验目标域名`);
      }
    }
  }

  // C & D. Check all URL literals in strings & template literals (regex literals & comments are excluded!)
  for (const lit of literals) {
    for (const um of lit.text.matchAll(URL_LITERAL_RE)) {
      const rawUrl = um[0];
      let host = '';
      try {
        host = new URL(rawUrl.replace(/\$\{[^}]*\}/g, '1')).hostname.toLowerCase();
      } catch {
        host = '';
      }
      if (host === 'docs.midjourney.com') {
        if (!isAllowedDocsUrlLiteral(rawUrl)) {
          pushUnique(`${rel}:${lit.line}: 禁止向 docs.midjourney.com 请求非纯文字 API 路径/图片资源 (${rawUrl})`);
        }
        continue;
      }
      if (isBlockedMjHost(rawUrl, { allowDocs: false })) {
        const inCall = isInsideNetworkCall(lit.tokenIdx);
        if (inCall) {
          pushUnique(`${rel}:${lit.line}: 脚本存在对 MJ 站点的请求 (${rawUrl})`);
          continue;
        }
        if (ALLOWED_SELF_FILES.has(rel)) continue;
        const srcLine = rawLines[lit.line - 1] || '';
        // Allow constructing read-only human job link `mj_job_url` (never fetched)
        if (/mj_job_url/.test(srcLine) && host === 'www.midjourney.com' && /\/jobs\//.test(rawUrl)) {
          continue;
        }
        pushUnique(`${rel}:${lit.line}: 脚本引用禁止的 MJ 域名 (${host})`);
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
