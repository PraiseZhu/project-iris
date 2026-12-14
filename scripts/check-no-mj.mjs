#!/usr/bin/env node
import { existsSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ROOT_DIR, isAllowedAssetUrl, isBlockedMjHost, loadManifest, walkFiles,
} from './lib/common.mjs';

const FORBIDDEN_REQUEST_RE = /\b(?:fetch|curl|curlText|curlDownload|request|get|download)\b[^\n;]*?(https?:\/\/[^\s'"`)\]]+)/gi;
const LITERAL_FORBIDDEN_URL_RE = /https?:\/\/([a-z0-9.-]*\b(?:midjourney\.com|mj\.run|discord\.com|discordapp\.com|discordapp\.net))\b/gi;
const CURL_AUTO_REDIRECT_RE = /\bcurl\b[^\n;]*(?:-[a-zA-Z]*L\b|--location\b)/;
const ALLOWED_SELF_FILES = new Set([
  'scripts/lib/common.mjs',
  'scripts/check-no-mj.mjs',
]);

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

  // 2. Scan scripts/**/*.mjs for MJ site requests and forbidden curl auto-redirects
  const scriptsDir = join(rootDir, 'scripts');
  for (const file of walkFiles(scriptsDir).filter((f) => f.endsWith('.mjs'))) {
    const rel = relative(rootDir, file).replace(/\\/g, '/');
    const content = readFileSync(file, 'utf8');
    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (rel !== 'scripts/check-no-mj.mjs' && CURL_AUTO_REDIRECT_RE.test(line)) {
        errors.push(`${rel}:${i + 1}: 禁止使用 curl 自动跳转参数（-L/--location），必须逐跳校验目标域名`);
      }
      // Check explicit request calls with MJ URL
      for (const m of line.matchAll(FORBIDDEN_REQUEST_RE)) {
        const url = m[1];
        if (isBlockedMjHost(url, { allowDocs: true })) {
          errors.push(`${rel}:${i + 1}: 脚本存在对 MJ 站点的请求 (${url})`);
        }
      }
      // Check literal URLs unless it's docs.midjourney.com or pure human-link mj_job_url construction
      if (!ALLOWED_SELF_FILES.has(rel)) {
        for (const m of line.matchAll(LITERAL_FORBIDDEN_URL_RE)) {
          const host = m[1].toLowerCase();
          if (host === 'docs.midjourney.com') continue;
          // Allow constructing read-only human job link `mj_job_url` (never fetched)
          if (/mj_job_url/.test(line) && host === 'www.midjourney.com' && /\/jobs\//.test(line)) {
            continue;
          }
          errors.push(`${rel}:${i + 1}: 脚本引用禁止的 MJ 域名 (${host})`);
        }
      }
    }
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
  console.log(`[check-no-mj] 通过：脚本合规，已核验 ${mediaChecked} 个媒体文件来源（零 MJ 站点下载）`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main();
}
