#!/usr/bin/env node
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MEDIA_MAX_FILE_BYTES, MEDIA_MAX_TOTAL_BYTES, ROOT_DIR,
  findUnexpectedShardEntries, listJsonlFiles, loadMediaManifest, loadPreviewQueue, readJsonl, walkFiles,
} from './lib/common.mjs';
import { readJpegDimensions } from './build-gallery.mjs';

export const REQUIRED_README_SECTIONS = Object.freeze([
  '我的实测',
  '风格墙',
  '视频帧墙',
  '按需求找',
  '给 AI 的入口',
  '最近更新',
]);

function extractImageRefs(markdown) {
  const refs = [];
  for (const m of markdown.matchAll(/!\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
    refs.push(m[1]);
  }
  for (const m of markdown.matchAll(/<img\b[^>]*\bsrc=["']([^"']+)["']/gi)) {
    refs.push(m[1]);
  }
  return refs;
}

export function checkReadmeAndMedia(rootDir = ROOT_DIR) {
  const errors = [];
  const readmePath = join(rootDir, 'README.md');
  if (!existsSync(readmePath)) {
    return { errors: ['缺少 README.md'], mediaCount: 0, mediaTotalBytes: 0 };
  }
  const readme = readFileSync(readmePath, 'utf8');

  if (!readme.includes('仅自用，按各源许可')) {
    errors.push('README.md 顶部缺少「仅自用，按各源许可」声明');
  }

  for (const sec of REQUIRED_README_SECTIONS) {
    const headingRe = new RegExp(`^#{1,3}\\s+.*${sec}`, 'm');
    if (!headingRe.test(readme)) {
      errors.push(`README.md 缺少必需章节：「${sec}」`);
    }
  }

  // Verify every image link in README.md and docs/gallery/*.md resolves inside the repo
  const mdFiles = [readmePath];
  const galleryDir = join(rootDir, 'docs/gallery');
  if (existsSync(galleryDir)) {
    for (const f of walkFiles(galleryDir)) {
      if (f.endsWith('.md')) mdFiles.push(f);
    }
  }

  const referencedMedia = new Set();
  for (const mdFile of mdFiles) {
    const relMd = relative(rootDir, mdFile).replace(/\\/g, '/');
    const text = readFileSync(mdFile, 'utf8');
    for (const ref of extractImageRefs(text)) {
      if (/^https?:\/\//i.test(ref)) {
        errors.push(`${relMd}: 图片不得使用外链 (${ref})`);
        continue;
      }
      const cleanRef = ref.split('#')[0].split('?')[0];
      const absTarget = resolve(dirname(mdFile), decodeURIComponent(cleanRef));
      if (!absTarget.startsWith(resolve(rootDir))) {
        errors.push(`${relMd}: 图片路径越出仓库 (${ref})`);
      } else if (!existsSync(absTarget)) {
        errors.push(`${relMd}: 图片文件不存在 (${ref})`);
      } else {
        referencedMedia.add(relative(rootDir, absTarget).replace(/\\/g, '/'));
      }
    }
  }

  // Verify gallery coverage: every card preview in data/cards must appear in at least one gallery page (#18)
  const previewToCards = new Map();
  const anchorToCards = new Map();
  const registerCardRef = (c) => {
    const imgs = Array.isArray(c.previews) && c.previews.length > 0 ? c.previews : (c.preview ? [c.preview] : []);
    for (const relImg of imgs) {
      if (!previewToCards.has(relImg)) previewToCards.set(relImg, []);
      previewToCards.get(relImg).push(c);
    }
    if (c.id) {
      const slug = String(c.id).toLowerCase().replace(/[^a-z0-9-]+/g, '-');
      if (!anchorToCards.has(slug)) anchorToCards.set(slug, []);
      anchorToCards.get(slug).push(c);
    }
  };
  for (const cardFile of listJsonlFiles(join(rootDir, 'data/cards'))) {
    for (const c of readJsonl(cardFile)) {
      registerCardRef(c);
      const imgs = Array.isArray(c.previews) && c.previews.length > 0 ? c.previews : (c.preview ? [c.preview] : []);
      for (const relImg of imgs) {
        if (existsSync(join(rootDir, relImg)) && !referencedMedia.has(relImg)) {
          errors.push(`画廊漏收样图：${c.id} -> ${relImg}`);
        }
      }
    }
  }
  for (const mineFile of listJsonlFiles(join(rootDir, 'data/mine'))) {
    for (const c of readJsonl(mineFile)) registerCardRef(c);
  }

  // Verify README style wall does NOT reference any sv4 (sref_version === '4') card
  const wallHeading = readme.match(/^#{1,3}\s+.*风格墙.*$/m);
  if (wallHeading) {
    const start = wallHeading.index;
    const afterHeading = start + wallHeading[0].length;
    const rest = readme.slice(afterHeading);
    const nextH2 = rest.search(/\r?\n##\s+/);
    const styleWallText = nextH2 >= 0 ? readme.slice(start, afterHeading + nextH2) : readme.slice(start);
    const reportedSv4 = new Set();

    for (const ref of extractImageRefs(styleWallText)) {
      if (/^https?:\/\//i.test(ref)) continue;
      const cleanRef = ref.split('#')[0].split('?')[0];
      const absTarget = resolve(dirname(readmePath), decodeURIComponent(cleanRef));
      const relImg = relative(rootDir, absTarget).replace(/\\/g, '/');
      for (const c of previewToCards.get(relImg) || []) {
        if (c.sref_version === '4' && !reportedSv4.has(c.id)) {
          reportedSv4.add(c.id);
          errors.push(`README 风格墙禁止展示 sv4 旧版风格码卡：${c.id} (${relImg})`);
        }
      }
    }
    for (const m of styleWallText.matchAll(/(?:href=["'][^"'#]*#|\]\([^)#]*#)([a-z0-9-]+)["')]/gi)) {
      const slug = m[1].toLowerCase();
      for (const c of anchorToCards.get(slug) || []) {
        if (c.sref_version === '4' && !reportedSv4.has(c.id)) {
          reportedSv4.add(c.id);
          errors.push(`README 风格墙禁止引用 sv4 旧版风格码卡：${c.id} (#${slug})`);
        }
      }
    }
  }

  // Verify media/ size limits, 512px width rule (#18), and strict shard directory cleanliness
  let mediaManifestObj = { shards: [], files: {} };
  try {
    mediaManifestObj = loadMediaManifest(rootDir);
  } catch (e) {
    errors.push(e.message);
  }
  const mediaManifest = mediaManifestObj.files || {};
  const activeManifestShards = new Set(Array.isArray(mediaManifestObj.shards) ? mediaManifestObj.shards : []);

  let previewQueueObj = { shards: [], items: [] };
  if (existsSync(join(rootDir, 'data/preview-queue.json'))) {
    try {
      previewQueueObj = loadPreviewQueue(rootDir);
    } catch (e) {
      errors.push(e.message);
    }
  }
  const activeQueueShards = new Set(Array.isArray(previewQueueObj.shards) ? previewQueueObj.shards : []);

  for (const u of findUnexpectedShardEntries(rootDir, {
    kind: 'manifest',
    activeShards: activeManifestShards,
    allowOwnGarbage: false,
  })) {
    errors.push(`media/manifest.d 存在未登记条目：${u}`);
  }
  for (const u of findUnexpectedShardEntries(rootDir, {
    kind: 'queue',
    activeShards: activeQueueShards,
    allowOwnGarbage: false,
  })) {
    errors.push(`data/preview-queue.d 存在未登记条目：${u}`);
  }

  const mediaDir = join(rootDir, 'media');
  let mediaCount = 0;
  let mediaTotalBytes = 0;
  let widthUnder512 = 0;
  let widthOver512 = 0;
  for (const file of walkFiles(mediaDir)) {
    const rel = relative(rootDir, file).replace(/\\/g, '/');
    if (rel === 'media/manifest.json' || activeManifestShards.has(rel) || rel.endsWith('.gitkeep')) continue;
    const size = statSync(file).size;
    mediaCount += 1;
    mediaTotalBytes += size;
    if (size > MEDIA_MAX_FILE_BYTES) {
      errors.push(`媒体文件超过单张上限 150 KB：${rel} (${Math.round(size / 1024)} KB)`);
    }
    const meta = mediaManifest[rel];
    const dim = readJpegDimensions(readFileSync(file));
    if (dim && dim.width > 512) {
      widthOver512 += 1;
      if (widthOver512 <= 10) {
        errors.push(`媒体宽度超过 512px 上限：${rel} (实际 ${dim.width}px)`);
      }
    }
    // Original images < 512px are intentionally kept at original width without upscaling (#18)
    if (meta && meta.orig_width >= 512 && !meta.size_capped && dim && dim.width < 512) {
      widthUnder512 += 1;
      if (widthUnder512 <= 10) {
        errors.push(`媒体宽度未按 512px 压缩：${rel} (实际 ${dim.width}px，原图 ${meta.orig_width}px)`);
      }
    }
  }
  if (widthOver512 > 10) {
    errors.push(`共有 ${widthOver512} 张媒体宽度超过 512px`);
  }
  if (widthUnder512 > 10) {
    errors.push(`共有 ${widthUnder512} 张媒体宽度低于 512px`);
  }
  if (mediaTotalBytes > MEDIA_MAX_TOTAL_BYTES) {
    errors.push(
      `media/ 总大小超上限 250 MB：当前 ${(mediaTotalBytes / (1024 * 1024)).toFixed(2)} MB`,
    );
  }

  return { errors, mediaCount, mediaTotalBytes };
}

function main() {
  const rootDir = process.argv[2] || ROOT_DIR;
  const { errors, mediaCount, mediaTotalBytes } = checkReadmeAndMedia(rootDir);
  if (errors.length > 0) {
    console.error(`[check-readme] 失败（${errors.length} 处错误）：`);
    for (const err of errors.slice(0, 30)) console.error(`  - ${err}`);
    process.exit(1);
  }
  const mb = (mediaTotalBytes / (1024 * 1024)).toFixed(2);
  console.log(`[check-readme] 通过：README 6 节齐全、画廊全覆盖、图片链接有效，media/ 共 ${mediaCount} 张（${mb} MB）`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main();
}
