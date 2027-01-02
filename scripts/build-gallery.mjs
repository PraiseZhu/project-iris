#!/usr/bin/env node
import { execFile } from 'node:child_process';
import {
  existsSync, mkdirSync, readdirSync, readFileSync, renameSync,
  statSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  DEFAULT_MANIFEST_SHARD_LIMIT, MEDIA_MAX_FILE_BYTES, MEDIA_MAX_TOTAL_BYTES, ROOT_DIR,
  cleanupMediaManifestGarbage, cleanupPreviewQueueGarbage, downloadFileSafeAsync, extractMjRules,
  findUnexpectedShardEntries, hasMediaManifestFiles, isDownloadRetry, listJsonlFiles, loadManifest,
  loadMediaManifest, loadPreviewQueue, loadState, readJsonl, sha256File, todayShanghai,
  walkFiles, writeJsonl, writeMediaManifest,
} from './lib/common.mjs';
import { preflightPrompt } from './preflight.mjs';

const execFileAsync = promisify(execFile);

async function mapConcurrent(items, limit, worker) {
  let cursor = 0;
  const results = new Array(items.length);
  async function run() {
    while (cursor < items.length) {
      const i = cursor++;
      results[i] = await worker(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return results;
}

export function readJpegDimensions(buf) {
  if (!buf || buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let i = 2;
  while (i + 4 < buf.length) {
    if (buf[i] !== 0xff) break;
    const marker = buf[i + 1];
    if (marker === 0xd9 || marker === 0xda) break;
    const len = buf.readUInt16BE(i + 2);
    if (
      (marker >= 0xc0 && marker <= 0xc3)
      || (marker >= 0xc5 && marker <= 0xc7)
      || (marker >= 0xc9 && marker <= 0xcb)
      || (marker >= 0xcd && marker <= 0xcf)
    ) {
      return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    }
    i += 2 + len;
  }
  return null;
}

async function probeImageWidth(inputPath) {
  try {
    const { stdout } = await execFileAsync('sips', ['-g', 'pixelWidth', inputPath], { timeout: 10_000 });
    const m = stdout.match(/pixelWidth:\s*(\d+)/);
    if (m) return Number(m[1]);
  } catch { /* fallback ffprobe */ }
  try {
    const { stdout } = await execFileAsync('ffprobe', [
      '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width',
      '-of', 'default=noprint_wrappers=1:nokey=1', inputPath,
    ], { timeout: 10_000 });
    const w = Number(stdout.trim());
    if (Number.isFinite(w) && w > 0) return w;
  } catch { /* ignore */ }
  return null;
}

/**
 * 按宽度压缩至 targetWidth（默认 512px，竖图同样保留 512px 宽；若原图本身窄于 512px 则不放大）。
 */
async function compressImageByWidth(inputPath, outputPath, targetWidth = 512) {
  mkdirSync(dirname(outputPath), { recursive: true });
  const origWidth = await probeImageWidth(inputPath);
  const effectiveWidth = origWidth && origWidth < targetWidth ? origWidth : targetWidth;
  const tmpOut = `${outputPath}.sips.jpg`;
  const qualities = [80, 68, 55, 42, 32];

  for (const q of qualities) {
    try {
      const sipsArgs = origWidth && origWidth <= targetWidth
        ? ['-s', 'format', 'jpeg', '-s', 'formatOptions', String(q), inputPath, '--out', tmpOut]
        : ['--resampleWidth', String(effectiveWidth), '-s', 'format', 'jpeg', '-s', 'formatOptions', String(q), inputPath, '--out', tmpOut];
      await execFileAsync('sips', sipsArgs, { timeout: 25_000 });
    } catch {
      const qv = q >= 75 ? '5' : (q >= 60 ? '8' : (q >= 45 ? '12' : '16'));
      await execFileAsync('ffmpeg', [
        '-y', '-loglevel', 'error', '-i', inputPath,
        '-vf', `scale='min(${targetWidth},iw)':-2`,
        '-frames:v', '1', '-q:v', qv, tmpOut,
      ], { timeout: 25_000 });
    }
    if (existsSync(tmpOut) && statSync(tmpOut).size <= MEDIA_MAX_FILE_BYTES) {
      renameSync(tmpOut, outputPath);
      const dim = readJpegDimensions(readFileSync(outputPath));
      return {
        bytes: statSync(outputPath).size,
        width: dim?.width || effectiveWidth,
        height: dim?.height || null,
        origWidth: origWidth || dim?.width || null,
      };
    }
  }
  if (existsSync(tmpOut)) {
    // Only shrink below 512px if extreme tall portrait still exceeds 150 KB at lowest JPEG quality
    await execFileAsync('ffmpeg', [
      '-y', '-loglevel', 'error', '-i', inputPath,
      '-vf', `scale='min(384,iw)':-2`,
      '-frames:v', '1', '-q:v', '16', tmpOut,
    ], { timeout: 25_000 });
    renameSync(tmpOut, outputPath);
    const dim = readJpegDimensions(readFileSync(outputPath));
    return {
      bytes: statSync(outputPath).size,
      width: dim?.width || 384,
      height: dim?.height || null,
      origWidth: origWidth || null,
      sizeCapped: true,
    };
  }
  throw new Error(`压缩失败：${inputPath}`);
}

export async function extractVideoThreeFrameStrip(videoPath, outputPath, targetWidth = 512) {
  mkdirSync(dirname(outputPath), { recursive: true });
  let duration = 5;
  try {
    const { stdout } = await execFileAsync('ffprobe', [
      '-v', 'error',
      '-show_entries', 'format=duration',
      '-of', 'default=noprint_wrappers=1:nokey=1',
      videoPath,
    ], { timeout: 15_000 });
    const d = parseFloat(stdout.trim());
    if (Number.isFinite(d) && d > 0.2) duration = d;
  } catch { /* fallback 5s */ }

  const frameDir = `${outputPath}.frames`;
  mkdirSync(frameDir, { recursive: true });
  const stamps = [0.05, 0.5, 0.95].map((p) => (duration * p).toFixed(3));
  const framePaths = [];

  try {
    for (let i = 0; i < stamps.length; i++) {
      const fp = join(frameDir, `f${i}.jpg`);
      // Render each frame at 256px wide, then hstack and scale to exact targetWidth (512px, #18)
      await execFileAsync('ffmpeg', [
        '-y', '-loglevel', 'error',
        '-ss', stamps[i],
        '-i', videoPath,
        '-frames:v', '1',
        '-vf', 'scale=256:-2',
        '-q:v', '4',
        fp,
      ], { timeout: 25_000 });
      framePaths.push(fp);
    }
    const tmpOut = `${outputPath}.strip.jpg`;
    await execFileAsync('ffmpeg', [
      '-y', '-loglevel', 'error',
      '-i', framePaths[0],
      '-i', framePaths[1],
      '-i', framePaths[2],
      '-filter_complex', `[0:v][1:v][2:v]hstack=inputs=3,scale=${targetWidth}:-2`,
      '-q:v', '5',
      tmpOut,
    ], { timeout: 25_000 });
    renameSync(tmpOut, outputPath);
    const dim = readJpegDimensions(readFileSync(outputPath));
    return {
      bytes: statSync(outputPath).size,
      width: dim?.width || targetWidth,
      height: dim?.height || null,
      origWidth: targetWidth,
    };
  } finally {
    for (const fp of framePaths) {
      try { unlinkSync(fp); } catch { /* ignore */ }
    }
    try {
      const leftover = readdirSync(frameDir);
      for (const f of leftover) unlinkSync(join(frameDir, f));
    } catch { /* ignore */ }
  }
}

function escapeMdCell(s) {
  return String(s || '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
}

function anchorSlug(id) {
  return String(id || '').toLowerCase().replace(/[^a-z0-9-]+/g, '-');
}

function buildGridTable(items, cols, relPrefix, linkTargetFn) {
  if (items.length === 0) return '_暂无条目_\n';
  const rows = [];
  for (let i = 0; i < items.length; i += cols) {
    const slice = items.slice(i, i + cols);
    while (slice.length < cols) slice.push(null);
    const cells = slice.map((c) => {
      if (!c) return '';
      const imgRel = `${relPrefix}${c.preview}`;
      const href = linkTargetFn(c);
      const label = escapeMdCell((c.title_zh || c.title || c.id).slice(0, 36));
      const paramShort = escapeMdCell((c.params || '').slice(0, 42));
      const multiCount = Array.isArray(c.previews) && c.previews.length > 1 ? ` (${c.previews.length}图)` : '';
      const badgeText = c.sref_version === '4'
        ? '旧版码·Mivo 不可用'
        : (c.preview_note || '');
      const badge = badgeText ? ` · ${escapeMdCell(badgeText)}` : '';
      return `<a href="${href}"><img src="${imgRel}" width="180" alt="${label}"></a><br>[**${label}**](${href})<br>\`${paramShort || c.model_version}\`${badge}${multiCount}`;
    });
    rows.push(`| ${cells.join(' | ')} |`);
  }
  const header = `| ${Array.from({ length: cols }, () => '作品 / 风格').join(' | ')} |`;
  const sep = `| ${Array.from({ length: cols }, () => ':---:').join(' | ')} |`;
  return [header, sep, ...rows, ''].join('\n');
}

export function renderGalleryAndReadme({ rootDir = ROOT_DIR } = {}) {
  const manifest = loadManifest(join(rootDir, 'upstream/manifest.json'));
  const state = loadState(join(rootDir, 'upstream/state.json'));

  const mineCards = listJsonlFiles(join(rootDir, 'data/mine')).flatMap(readJsonl);
  const allCards = listJsonlFiles(join(rootDir, 'data/cards')).flatMap(readJsonl);
  const allLexicon = listJsonlFiles(join(rootDir, 'data/lexicon')).flatMap(readJsonl);

  const cardsWithPreview = allCards.filter((c) => c.preview && existsSync(join(rootDir, c.preview)));
  // Honest V9 verbatim classification (#16)
  const v9VerbatimCards = allCards.filter((c) => (
    c.model_version === 'v9'
    && c.prompt_provenance !== 'reference_doc'
    && c.prompt_provenance !== 'inferred'
    && ['prompt', 'sref', 'combo', 'profile'].includes(c.type)
  ));
  const referenceDocCards = allCards.filter((c) => c.prompt_provenance === 'reference_doc');

  const v9StyleCards = cardsWithPreview.filter((c) => (
    c.model_version === 'v9'
    && c.prompt_provenance !== 'reference_doc'
    && c.prompt_provenance !== 'inferred'
    && ['prompt', 'sref', 'combo', 'profile'].includes(c.type)
  ));
  const WALL_TARGET_VERSION = '8.2';
  const verifiedMineCardIds = new Set(
    mineCards
      .filter((m) => (
        m.card_id
        && m.channel === 'mivo'
        && String(m.engine_version || '') === WALL_TARGET_VERSION
      ))
      .map((m) => m.card_id),
  );
  const catalogCards = cardsWithPreview.filter((c) => c.id.startsWith('seo-cat100-'));
  const jfGroupRank = (c) => {
    if (c.sref_version === '4') return 3;
    if (verifiedMineCardIds.has(c.id)) return 0;
    if (c.sref_version === WALL_TARGET_VERSION) return 1;
    return 2;
  };
  const jfStyleCards = cardsWithPreview
    .filter((c) => c.id.startsWith('jf-sref-'))
    .sort((a, b) => (
      jfGroupRank(a) - jfGroupRank(b)
      || (b.favs || 0) - (a.favs || 0)
    ));
  const jfV82Count = jfStyleCards.filter((c) => c.sref_version === '8.2').length;
  const jfSv4Count = jfStyleCards.filter((c) => c.sref_version === '4').length;
  const videoCards = cardsWithPreview.filter((c) => (
    c.type === 'video_prompt' || c.type === 'keyframe' || c.model_version === 'video-v1'
  ));
  const coveredIds = new Set([
    ...v9StyleCards.map((c) => c.id),
    ...catalogCards.map((c) => c.id),
    ...jfStyleCards.map((c) => c.id),
    ...videoCards.map((c) => c.id),
  ]);
  // Ensure ZERO previewed cards are orphaned (covers Mia V8/Niji8 & Daiyixiang image works, #18)
  const otherStyleCards = cardsWithPreview.filter((c) => !coveredIds.has(c.id));
  const keyframeCards = allCards.filter((c) => c.type === 'keyframe');

  const galleryDir = join(rootDir, 'docs/gallery');
  mkdirSync(galleryDir, { recursive: true });

  for (const f of readdirSync(galleryDir)) {
    if (/^styles-sref-p\d+\.md$/.test(f)) unlinkSync(join(galleryDir, f));
  }

  const cardGalleryHref = new Map();

  function writeDetailGallery(filename, title, intro, items) {
    const lines = [
      `# ${title}`,
      '',
      intro,
      '',
      `> 共 ${items.length} 条 · 返回 [首页 README](../../README.md)`,
      '',
    ];
    for (const c of items) {
      const anc = anchorSlug(c.id);
      cardGalleryHref.set(c.id, `docs/gallery/${filename}#${anc}`);
      lines.push(`<a id="${anc}"></a>`);
      lines.push(`### ${escapeMdCell(c.title_zh || c.title || c.id)} (\`${c.id}\`)`);
      lines.push('');
      const imgList = Array.isArray(c.previews) && c.previews.length > 0
        ? c.previews.filter((p) => existsSync(join(rootDir, p)))
        : (c.preview ? [c.preview] : []);
      if (imgList.length === 1) {
        lines.push(`![${escapeMdCell(c.title || c.id)}](../../${imgList[0]})`);
        lines.push('');
      } else if (imgList.length > 1) {
        const imgsHtml = imgList.map((p, idx) => `<img src="../../${p}" width="240" alt="${escapeMdCell(c.title || c.id)} #${idx + 1}">`).join(' ');
        lines.push(imgsHtml);
        lines.push('');
      }
      lines.push(`- **类型 / 版本**：\`${c.type}\` / \`${c.model_version}\`${c.preview_note ? `（${c.preview_note}）` : ''}`);
      if (c.params) lines.push(`- **参数**：\`${c.params}\``);
      if (c.start_frame_prompt) lines.push(`- **首帧提示词（生图阶段）**：${c.start_frame_prompt.replace(/\r?\n/g, ' ').slice(0, 320)}`);
      if (c.text) lines.push(`- **提示词 / 说明**：${c.text.replace(/\r?\n/g, ' ').slice(0, 420)}`);
      const tags = [...(c.tags_zh || []), ...(c.tags_en || []).slice(0, 8)];
      if (tags.length) lines.push(`- **标签**：${tags.join('、')}`);
      if (c.mj_job_url) lines.push(`- **MJ 作品页（人工打开）**：${c.mj_job_url}`);
      lines.push(`- **来源**：[\`${c.source.repo}\`](${c.source.url}) · 许可：\`${c.source.license || '无（仅私有自用）'}\``);
      lines.push('');
    }
    writeFileSync(join(galleryDir, filename), `${lines.join('\n')}\n`, 'utf8');
  }

  // 1. V9 native verbatim styles & prompts
  writeDetailGallery(
    'styles-v9.md',
    'V9 原生风格与写实案例墙（原文可追溯）',
    '仅收录原文可追溯的 V9 案例与风格配方（nereo-io、mia981028 V9、jessemetcalfe V9 实拍、seosoyoung V9），支持一卡多图展示。',
    v9StyleCards,
  );

  // 2. Other versions / Niji 8 / V8 styles & MJ image works (zero orphaned previews, #18)
  writeDetailGallery(
    'styles-other.md',
    'V8 / Niji 8 风格配方与 MJ 作品参考墙',
    '收录非 V9 版本的风格配方（如 Mia V8 / Niji 8）与带封面的 Midjourney 图片作品参考，按真实版本标注。',
    otherStyleCards,
  );

  // 3. Same-subject 100 style catalog
  writeDetailGallery(
    'styles-catalog-100.md',
    'MJ 画风目录 100（同主体对照墙）',
    '同一主体（图书馆捧书少女）在 100+ 风格码下的对照样图（含单图与四宫格多图）；注：含 V6.1 / V7 / V8.1 / Niji 6–8 样图（已按原参数标注），在 V9 下可能略有差异。原图宽度 <512px 的小图保持原宽不放大。',
    catalogCards,
  );

  // 4. Video frames wall
  writeDetailGallery(
    'video-frames.md',
    'MJ 视频帧墙（Video V1 封面 + 三帧横拼图）',
    '收录 daiyixiang666 Midjourney 视频封面与 split_second 4 段视频的 5%/50%/95% 三帧横拼图（均已拆分首帧与视频运镜指令）。',
    videoCards,
  );

  // 5. Paginated SREF library (100 per page)
  const PAGE_SIZE = 100;
  const pageCount = Math.max(1, Math.ceil(jfStyleCards.length / PAGE_SIZE));
  const srefPageLinks = [];
  for (let p = 0; p < pageCount; p++) {
    const slice = jfStyleCards.slice(p * PAGE_SIZE, (p + 1) * PAGE_SIZE);
    const fname = `styles-sref-p${p + 1}.md`;
    const sliceHasV82 = slice.some((c) => c.sref_version === '8.2');
    const sliceHasSv4 = slice.some((c) => c.sref_version === '4');
    const sliceHasOther = slice.some((c) => c.sref_version !== '8.2' && c.sref_version !== '4');
    const verLabels = [];
    if (sliceHasV82) verLabels.push('V8.2 样图');
    if (sliceHasOther) verLabels.push('版本未知样图');
    if (sliceHasSv4) verLabels.push('旧版码·Mivo 不可用（sv4）');
    const pageVersionLabel = verLabels.join(' / ') || '无';
    srefPageLinks.push(`[第 ${p + 1} 页（${p * PAGE_SIZE + 1}–${p * PAGE_SIZE + slice.length}）](docs/gallery/${fname})`);
    const lines = [
      `# 风格码缩略图库 — 第 ${p + 1} / ${pageCount} 页（样图版本：${pageVersionLabel}）`,
      '',
      '> 来源：`jokerfree/Midjourney-SREF`（含 `midlibrary` V8.2 样图与 `sref-midjourney` / `srefhunt` 存量样图）。标有「旧版码·Mivo 不可用」的 sv4 风格码在 MJ 8.2 下会被拒绝或风格完全脱钩，仅作历史归档展示。',
      '',
      '返回 [首页 README](../../README.md)',
      '',
      buildGridTable(slice, 4, '../../', (c) => `#${anchorSlug(c.id)}`),
      '## 卡片明细',
      '',
    ];
    for (const c of slice) {
      const anc = anchorSlug(c.id);
      cardGalleryHref.set(c.id, `docs/gallery/${fname}#${anc}`);
      const itemBadge = c.sref_version === '4'
        ? '旧版码·Mivo 不可用'
        : (c.preview_note || `sref_version=${c.sref_version || 'unknown'}`);
      lines.push(`<a id="${anc}"></a>`);
      lines.push(`- **${escapeMdCell(c.title)}** (\`${c.id}\`) · \`${c.params}\` · [${itemBadge}] · 收藏 ${c.favs || 0} · 标签：${[...(c.tags_zh || []).slice(0, 6), ...(c.tags_en || []).slice(0, 5)].join(' / ')}`);
    }
    writeFileSync(join(galleryDir, fname), `${lines.join('\n')}\n`, 'utf8');
  }

  // Compute media stats (primary + shards)
  const mediaManifest = loadMediaManifest(rootDir);
  const mediaEntries = Object.values(mediaManifest.files || {});
  const totalMediaCount = mediaEntries.length;
  const totalMediaMB = (mediaEntries.reduce((s, x) => s + (x.bytes || 0), 0) / (1024 * 1024)).toFixed(2);

  // Curated README picks — prioritize diverse verbatim V9 cards that pass image preflight (#16)
  const specPath = join(rootDir, 'docs/spec/00-overview.md');
  const mjRules = existsSync(specPath) ? extractMjRules(specPath) : null;
  const passesImagePreflight = (c) => {
    if (!mjRules) return true;
    const combined = `${c.text || ''} ${c.params || ''}`.trim();
    return preflightPrompt(combined, { rules: mjRules }).ok;
  };
  const preflightV9StyleCards = v9StyleCards.filter(passesImagePreflight);
  const featuredV9 = [
    ...preflightV9StyleCards.filter((c) => c.id.startsWith('nereo-')).slice(0, 4),
    ...preflightV9StyleCards.filter((c) => c.id.startsWith('jesse-gal-')).slice(0, 4),
    ...preflightV9StyleCards.filter((c) => c.id.startsWith('mia-')).slice(0, 2),
    ...preflightV9StyleCards.filter((c) => c.id.startsWith('seo-v9-')).slice(0, 2),
  ];
  for (const c of preflightV9StyleCards) {
    if (featuredV9.length >= 12) break;
    if (!featuredV9.some((x) => x.id === c.id)) featuredV9.push(c);
  }
  const featuredCatalog = catalogCards.filter((c) => !c.id.endsWith('-cover') && c.sref_version !== '4').slice(0, 8);
  const featuredSref = jfStyleCards
    .filter((c) => c.sref_version !== '4' && (c.sref_version === WALL_TARGET_VERSION || verifiedMineCardIds.has(c.id)))
    .slice(0, 8);
  const featuredVideos = [
    ...videoCards.filter((c) => c.id.startsWith('split-')),
    ...videoCards.filter((c) => c.id.startsWith('dyx-')).slice(0, 8),
  ].slice(0, 12);

  const today = todayShanghai();
  const unlicensed = manifest.sources.filter((s) => s.license === null).length;
  const dailySources = manifest.sources.filter((s) => s.sync === 'daily').length;
  const onceSources = manifest.sources.filter((s) => s.sync === 'once').length;

  const mineSection = mineCards.length > 0
    ? buildGridTable(mineCards.slice(0, 8), 4, '', (c) => c.preview || '#')
    : '_暂无已收编实测记录。出图后运行 `node scripts/intake.mjs ...` 写入本机 `inbox/`，维护伙伴会在每日 06:00 经 SSH 自动收取并整理到此区。_\n';

  const readmeLines = [
    '# Project Iris — Midjourney 资源库与 X 实战 AI 提示词',
    '',
    `> **许可声明：仅自用，按各源许可。本仓自 2026-12-24 起公开。${manifest.sources.length - unlicensed} 个开源/CC 许可原文与适用范围见 [docs/licenses/THIRD_PARTY_NOTICES.md](docs/licenses/THIRD_PARTY_NOTICES.md)。其余 ${unlicensed} 个上游源未声明开源许可，相关内容的版权归原作者，本仓不授予这些内容任何使用许可。**`,
    '> **合规声明：本库与维护伙伴绝不自动化访问 `midjourney.com` / `cdn.midjourney.com` / Discord MJ；仅允许每日最多 1 次从 `docs.midjourney.com` 拉取纯文字官方规范快照。**',
    '',
    `当前基准：**Midjourney V9**（默认） · **Niji 8** · **Video V1** ｜ 资源卡 **${allCards.length}** 张（V9 原生原文 **${v9VerbatimCards.length}** 张 · 规范与跨模型参考 **${referenceDocCards.length}** 张） · 词条 **${allLexicon.length}** 条 · 本地缩略图 **${totalMediaCount}** 张（${totalMediaMB} MB） · 上游源 **${manifest.sources.length}** 个（每日跟踪 ${dailySources} / 一次性收录 ${onceSources}）`,
    '',
    '---',
    '',
    '## 1. 我的实测',
    '',
    mineSection,
    '## 2. 风格墙',
    '',
    '> 缩略图规格说明：原图宽度 ≥512px 的样图均按宽度 **512px** 等比压缩（单张 ≤150 KB）；**原图本身宽度小于 512px 的小图保持原宽不放大**（避免插值糊化）。',
    '',
    '### 2.1 V9 原生案例与风格配方（精选 12 张 · 原文可追溯）',
    '',
    `查看完整 **${v9StyleCards.length}** 张 V9 原生风格墙：[docs/gallery/styles-v9.md](docs/gallery/styles-v9.md) ｜ V8 / Niji 8 及其他版本样图（**${otherStyleCards.length}** 条）：[docs/gallery/styles-other.md](docs/gallery/styles-other.md)`,
    '',
    buildGridTable(featuredV9.slice(0, 12), 4, '', (c) => cardGalleryHref.get(c.id) || 'docs/gallery/styles-v9.md'),
    '### 2.2 同主体画风对照（精选 8 张 · 画风目录 100）',
    '',
    `查看全部 **${catalogCards.length}** 条同主体对照（含单图与四宫格多图）：[docs/gallery/styles-catalog-100.md](docs/gallery/styles-catalog-100.md)`,
    '',
    buildGridTable(featuredCatalog, 4, '', (c) => cardGalleryHref.get(c.id) || 'docs/gallery/styles-catalog-100.md'),
    '### 2.3 精选 SREF 风格码（精选 8 张 · V8.2 样图 / 已实测）',
    '',
    `分页浏览全部 **${jfStyleCards.length}** 张 SREF 缩略图（V8.2 样图 **${jfV82Count}** 张 · 旧版 sv4 归档 **${jfSv4Count}** 张）：${srefPageLinks.join(' · ')}`,
    '',
    buildGridTable(featuredSref, 4, '', (c) => cardGalleryHref.get(c.id) || 'docs/gallery/styles-sref-p1.md'),
    '## 3. 视频帧墙',
    '',
    `收录 MJ Video V1 视频三帧横拼图（5% / 50% / 95%）与作品封面共 **${videoCards.length}** 张，外加 **${keyframeCards.length}** 套中文首尾帧转场模板。查看完整视频帧墙：[docs/gallery/video-frames.md](docs/gallery/video-frames.md)`,
    '',
    buildGridTable(featuredVideos, 4, '', (c) => cardGalleryHref.get(c.id) || 'docs/gallery/video-frames.md'),
    '## 4. 按需求找',
    '',
    '| 需求场景 | 推荐查询命令 / 入口 |',
    '|---|---|',
    '| [查 X 实战 AI 提示词](AGENTS.md#查-x-实战-ai-提示词) | `node scripts/query.mjs "去 AI 味" --type ai_prompt --category writing` |',
    '| 找赛博朋克 / 人像风格码 | `node scripts/query.mjs "赛博朋克 人像" --type sref` |',
    '| 找 V9 原生写实/商业提示词 | `node scripts/query.mjs "写实 摄影" --version v9 --has-preview` |',
    '| 找首尾帧转场模板（`--end`） | `node scripts/query.mjs "转场" --type keyframe` |',
    '| 找 MJ Video V1 运镜提示词 | `node scripts/query.mjs "运镜 电影" --type video_prompt` |',
    '| 找动漫 / Niji 8 风格与动效 | `node scripts/query.mjs "动漫" --version niji8` |',
    '| 中文想法转英文风格词条 | `node scripts/query.mjs "液态金属" --type lexicon` |',
    '| 校验 Prompt（代点提交必加 `--submit`） | `node scripts/preflight.mjs --submit "<prompt>"` |',
    '',
    '## 5. 给 AI 的入口',
    '',
    '- [查 X 实战 AI 提示词](AGENTS.md#查-x-实战-ai-提示词)，按分类、盲测结论筛选并查看分差与出处。',
    '- **总入口**：[AGENTS.md](AGENTS.md)（查资源、校验 Prompt、写 inbox、MJ 条款红线）',
    '- **官方规范卡（7 张，含常用创作流程索引）**：[00-overview.md](docs/spec/00-overview.md)（含 `mj-rules` 机器可读规则块） · [01-image-params.md](docs/spec/01-image-params.md) · [02-style-reference.md](docs/spec/02-style-reference.md) · [03-video.md](docs/spec/03-video.md) · [04-niji.md](docs/spec/04-niji.md) · [05-editor.md](docs/spec/05-editor.md) · [06-removed-and-pitfalls.md](docs/spec/06-removed-and-pitfalls.md)',
    '- **选用建议（经验参考）**：[tips.md](docs/guide/tips.md)（含 `mj-tips` 机读块；预检只提示不拦截，实测统计 `node scripts/tips.mjs report`）',
    '- **风格套装指南（项目锁定配方）**：[kits.md](docs/guide/kits.md)（按通道锁定风格码与用途画幅；校验 `node scripts/kits.mjs validate`）',
    '- **收录真源、清单与第三方许可声明**：[docs/research/upstream-decision-2026-12-13.md](docs/research/upstream-decision-2026-12-13.md) · [upstream/manifest.json](upstream/manifest.json) · [docs/licenses/THIRD_PARTY_NOTICES.md](docs/licenses/THIRD_PARTY_NOTICES.md)',
    '- **官方文档文字快照**：[docs/official/snapshot.json](docs/official/snapshot.json)（仅拉取 `docs.midjourney.com` 文字，用于每日哈希对比）',
    '- **本地自检**：`npm test`（跑清单/资源卡/MJ 禁访/README 与媒体上限/单元测试）',
    '',
    '## 6. 最近更新',
    '',
    `- **${today}**：同步 ${manifest.sources.length} 个上游仓（${allCards.length} 张资源卡、V9 原生原文 ${v9VerbatimCards.length} 张、${allLexicon.length} 条词条），生成 ${totalMediaCount} 张本地压缩缩略图（${totalMediaMB} MB），按宽度 512px 规范压缩并完成画廊全覆盖索引。`,
    ...Object.entries(state.sources || {})
      .slice(0, 6)
      .map(([id, info]) => `- 上游 \`${id}\`（\`${info.repo}\` @ \`${String(info.sha || '').slice(0, 7)}\`）：cards=${info.cards || 0}, lexicon=${info.lexicon || 0}`),
    '',
  ];

  writeFileSync(join(rootDir, 'README.md'), `${readmeLines.join('\n')}`, 'utf8');
  return {
    totalCards: allCards.length,
    totalLexicon: allLexicon.length,
    totalMediaCount,
    totalMediaMB,
    v9Count: v9StyleCards.length,
    v9VerbatimTotal: v9VerbatimCards.length,
    otherStyleCount: otherStyleCards.length,
    videoFrameCount: videoCards.length,
  };
}

export async function buildGallery({
  rootDir = ROOT_DIR,
  skipDownload = false,
  concurrency = 12,
  limit = null,
  downloader = downloadFileSafeAsync,
  compressor = compressImageByWidth,
  videoExtractor = extractVideoThreeFrameStrip,
  shardLimit = DEFAULT_MANIFEST_SHARD_LIMIT,
} = {}) {
  const manifest = loadManifest(join(rootDir, 'upstream/manifest.json'));
  const queuePath = join(rootDir, 'data/preview-queue.json');
  const mediaManifest = loadMediaManifest(rootDir);
  if (!mediaManifest.files) mediaManifest.files = {};

  let downloaded = 0;
  let skipped = 0;
  let failed = 0;
  const failures = [];
  const failedBySource = {};
  const pendingRetries = [];

  const previous = new Map((mediaManifest.pending_retries || []).map(row => [row.rel, row]));
  function recordFailure(item, rel, reason) {
    const last = previous.get(rel);
    const attempts = last && last.source_id === item.source_id && last.card_id === item.card_id
      && last.source_url === item.source_url && Number.isSafeInteger(last.attempts) && last.attempts > 0
      ? last.attempts + 1 : 1;
    failed += 1;
    failedBySource[item.source_id] = (failedBySource[item.source_id] || 0) + 1;
    failures.push(`${item.card_id}: ${reason}`);
    pendingRetries.push({ rel, card_id: item.card_id, source_id: item.source_id,
      source_url: item.source_url, attempts, reason });
  }

  if (!skipDownload && existsSync(queuePath)) {
    const queue = loadPreviewQueue(rootDir).items || [];
    const ordered = [...queue].sort((a, b) => (b.priority || 0) - (a.priority || 0));
    const items = limit ? ordered.slice(0, limit) : ordered;
    const tmpDir = join(rootDir, '_tmp/media-dl');
    mkdirSync(tmpDir, { recursive: true });

    let totalBytes = Object.values(mediaManifest.files).reduce((s, f) => s + (f.bytes || 0), 0);

    await mapConcurrent(items, concurrency, async (item) => {
      const rel = `media/${item.bucket}/${item.filename}`;
      const absOut = join(rootDir, rel);
      const existing = mediaManifest.files[rel];
      const sameSourceUrl = existing?.source_url === item.source_url;
      const sameSourceSha = !item.source_sha || !existing?.source_sha || existing.source_sha === item.source_sha;
      let hasWidth512 = existing?.resize_mode === 'width-512';
      if (!hasWidth512 && existsSync(absOut) && existing && sameSourceUrl && sameSourceSha && existing.bytes > 0) {
        const dim = readJpegDimensions(readFileSync(absOut));
        if (dim && dim.width === 512) {
          existing.width = dim.width;
          existing.height = dim.height;
          existing.orig_width = dim.width;
          existing.resize_mode = 'width-512';
          existing.source_sha = item.source_sha || existing.source_sha || null;
          existing.image_index = item.image_index || 0;
          hasWidth512 = true;
        }
      }

      // Only skip when file exists AND source_url/source_sha AND width-512 compression match (#10 & #18)
      if (existsSync(absOut) && existing && sameSourceUrl && sameSourceSha && hasWidth512 && existing.bytes > 0) {
        skipped += 1;
        return;
      }

      const prevBytes = existing?.bytes || 0;
      if (totalBytes - prevBytes > MEDIA_MAX_TOTAL_BYTES - 5 * 1024 * 1024) {
        recordFailure(item, rel, 'quota');
        return;
      }
      const rawTmp = join(tmpDir, `${item.filename}.raw`);
      let downloading = true;
      try {
        await downloader(item.source_url, rawTmp, {
          manifest,
          sourceId: item.source_id,
          timeoutSec: item.kind === 'video-3frame' ? 90 : 30,
        });
        downloading = false;
        const meta = item.kind === 'video-3frame'
          ? await videoExtractor(rawTmp, absOut, 512)
          : await compressor(rawTmp, absOut, 512);
        totalBytes = totalBytes - prevBytes + meta.bytes;
        mediaManifest.files[rel] = {
          source_id: item.source_id,
          source_sha: item.source_sha || null,
          card_id: item.card_id,
          image_index: item.image_index || 0,
          source_url: item.source_url,
          bytes: meta.bytes,
          width: meta.width || null,
          height: meta.height || null,
          orig_width: meta.origWidth || null,
          size_capped: Boolean(meta.sizeCapped),
          resize_mode: 'width-512',
          sha256: sha256File(absOut),
          updated_at: new Date().toISOString(),
        };
        downloaded += 1;
        if (downloaded % 100 === 0) {
          console.log(`[build-gallery] 已处理 ${downloaded} 张（跳过 ${skipped}，失败 ${failed}）...`);
        }
      } catch (e) {
        const http = String(e?.message).match(/\bHTTP [1-5]\d{2}\b/)?.[0];
        const reason = downloading ? (http || 'download_error') : 'processing_error';
        recordFailure(item, rel, reason);
        // A stale version must not be reattached by buildCardMediaMap.
        if (downloading && existing && !rel.startsWith('media/mine/')) {
          if (existsSync(absOut)) unlinkSync(absOut);
          delete mediaManifest.files[rel];
        }
      } finally {
        try { unlinkSync(rawTmp); } catch { /* ignore */ }
      }
    });

    // Remove obsolete media files that are no longer referenced by queue (when full build ran without --limit)
    if (!limit && pendingRetries.every(isDownloadRetry)) {
      const queuedRels = new Set(queue.map((it) => `media/${it.bucket}/${it.filename}`));
      for (const rel of Object.keys(mediaManifest.files)) {
        if (rel.startsWith('media/mine/')) continue;
        if (!queuedRels.has(rel)) {
          delete mediaManifest.files[rel];
          const abs = join(rootDir, rel);
          if (existsSync(abs)) {
            try { unlinkSync(abs); } catch { /* ignore */ }
          }
        }
      }
    }

    pendingRetries.sort((a, b) => a.rel.localeCompare(b.rel));
    mediaManifest.pending_retries = limit
      ? [...pendingRetries, ...[...previous.values()].filter(row => !items.some(it => row.rel === `media/${it.bucket}/${it.filename}`))]
      : pendingRetries;
    mediaManifest.updated_at = new Date().toISOString();
    // Mark render_pending=true before patching cards/gallery/README; cleared ONLY after full sync verification (#10)
    mediaManifest.render_pending = true;
    writeMediaManifest(rootDir, mediaManifest, { shardLimit });
  }

  // Patch preview & previews (multi-image!) fields on cards from media/manifest.json (#18)
  const cardToEntries = buildCardMediaMap(rootDir, mediaManifest);

  for (const cardFile of listJsonlFiles(join(rootDir, 'data/cards'))) {
    const rows = readJsonl(cardFile);
    let dirty = false;
    for (const r of rows) {
      const list = (cardToEntries.get(r.id) || []).map((x) => x.rel);
      const primary = list[0] || null;
      const multi = list.length > 1 ? list : undefined;
      if (r.preview !== primary) {
        r.preview = primary;
        dirty = true;
      }
      const prevMultiJson = JSON.stringify(r.previews || null);
      const nextMultiJson = JSON.stringify(multi || null);
      if (prevMultiJson !== nextMultiJson) {
        if (multi) r.previews = multi;
        else delete r.previews;
        dirty = true;
      }
    }
    if (dirty) writeJsonl(cardFile, rows);
  }

  const stats = renderGalleryAndReadme({ rootDir });

  // Sweep ONLY unreferenced valid shards & own .tmp files before strict consistency check
  // (unknown files like images or subdirectories are never deleted and will fail verification below)
  if (hasMediaManifestFiles(rootDir)) {
    cleanupMediaManifestGarbage(rootDir, mediaManifest);
  }
  cleanupPreviewQueueGarbage(rootDir);

  // Verify cards, gallery pages, and README index all match media/manifest.json before clearing render_pending (#10)
  const syncCheck = verifyCardsAndGallerySync(rootDir, mediaManifest);
  if (!syncCheck.ok) {
    mediaManifest.render_pending = true;
    if (hasMediaManifestFiles(rootDir) || Object.keys(mediaManifest.files || {}).length > 0) {
      writeMediaManifest(rootDir, mediaManifest, { shardLimit });
    }
    throw new Error(`画廊与卡片核对未通过，保留未完成标记：${syncCheck.errors.slice(0, 3).join('；')}`);
  }
  if (mediaManifest.render_pending) {
    delete mediaManifest.render_pending;
    writeMediaManifest(rootDir, mediaManifest, { shardLimit });
  }

  return { downloaded, skipped, failed, failedBySource, pendingRetries, failures: failures.slice(0, 20), ...stats };
}

function buildCardMediaMap(rootDir, mediaManifest) {
  const cardToEntries = new Map();
  for (const [rel, meta] of Object.entries(mediaManifest?.files || {})) {
    if (meta?.card_id && existsSync(join(rootDir, rel))) {
      if (!cardToEntries.has(meta.card_id)) cardToEntries.set(meta.card_id, []);
      cardToEntries.get(meta.card_id).push({ rel, idx: meta.image_index || 0 });
    }
  }
  for (const list of cardToEntries.values()) {
    list.sort((a, b) => a.idx - b.idx || a.rel.localeCompare(b.rel));
  }
  return cardToEntries;
}

function extractMarkdownImagePaths(mdFile, rootDir) {
  const text = readFileSync(mdFile, 'utf8');
  const refs = new Set();
  const patterns = [
    /!\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g,
    /<img\b[^>]*\bsrc=["']([^"']+)["']/gi,
  ];
  const resolvedRoot = resolve(rootDir);
  for (const re of patterns) {
    for (const m of text.matchAll(re)) {
      const ref = m[1];
      if (/^https?:\/\//i.test(ref)) continue;
      const cleanRef = ref.split('#')[0].split('?')[0];
      let decoded = cleanRef;
      try { decoded = decodeURIComponent(cleanRef); } catch { /* keep raw */ }
      const absTarget = resolve(dirname(mdFile), decoded);
      if (absTarget.startsWith(resolvedRoot)) {
        refs.add(relative(rootDir, absTarget).replace(/\\/g, '/'));
      }
    }
  }
  return refs;
}

/**
 * 双向核对 data/cards/*.jsonl 的 preview/previews 字段、docs/gallery/*.md 画廊页、README.md 索引
 * 与 media/manifest.json、data/preview-queue.json、media/ 实际文件是否完全一致（#10）：
 * - 正向：堵住「媒体清单已替换、卡片/画廊未写入」的中断窗口；
 * - 反向：检出 media/manifest.json、data/preview-queue.json 与 media/ 磁盘中的孤儿媒体（无对应卡片或未被任何卡片引用）。
 */
export function verifyCardsAndGallerySync(rootDir = ROOT_DIR, mediaManifest = null) {
  const errors = [];
  let mm = mediaManifest;
  if (!mm) {
    try {
      mm = loadMediaManifest(rootDir);
    } catch (e) {
      return { ok: false, errors: [e.message] };
    }
  }
  const cardToEntries = buildCardMediaMap(rootDir, mm);
  const expectedGalleryImages = new Map(); // relImg -> card_id

  // 1. Build complete card ID & referenced media sets first (never truncate before reverse orphan check!)
  const allCardIds = new Set();
  const referencedByCards = new Set();

  for (const mineFile of listJsonlFiles(join(rootDir, 'data/mine'))) {
    for (const r of readJsonl(mineFile)) {
      if (r?.id) allCardIds.add(r.id);
      if (typeof r?.preview === 'string' && r.preview) referencedByCards.add(r.preview);
      if (Array.isArray(r?.previews)) {
        for (const p of r.previews) if (typeof p === 'string' && p) referencedByCards.add(p);
      }
    }
  }

  const cardFiles = listJsonlFiles(join(rootDir, 'data/cards'));
  for (const cardFile of cardFiles) {
    for (const r of readJsonl(cardFile)) {
      if (r?.id) allCardIds.add(r.id);
      if (typeof r?.preview === 'string' && r.preview) referencedByCards.add(r.preview);
      if (Array.isArray(r?.previews)) {
        for (const p of r.previews) if (typeof p === 'string' && p) referencedByCards.add(p);
      }
      const expectedList = (cardToEntries.get(r.id) || []).map((x) => x.rel);
      const expectedPrimary = expectedList[0] || null;
      const expectedMulti = expectedList.length > 1 ? expectedList : undefined;
      if (errors.length < 20 && (r.preview || null) !== expectedPrimary) {
        errors.push(`卡片 ${r.id} 的 preview 与 media/manifest.json 不一致（卡片=${r.preview || 'null'}，清单=${expectedPrimary || 'null'}）`);
      }
      if (errors.length < 20 && JSON.stringify(r.previews || null) !== JSON.stringify(expectedMulti || null)) {
        errors.push(`卡片 ${r.id} 的 previews 与 media/manifest.json 不一致`);
      }
      for (const relImg of expectedList) {
        expectedGalleryImages.set(relImg, r.id);
      }
    }
  }

  // 2. Forward check: README index & docs/gallery coverage
  if (expectedGalleryImages.size > 0 || existsSync(join(rootDir, 'docs/gallery'))) {
    const readmePath = join(rootDir, 'README.md');
    if (!existsSync(readmePath)) {
      errors.push('缺少首页索引 README.md，画廊构建未完成');
    } else {
      const readmeText = readFileSync(readmePath, 'utf8');
      for (const lm of readmeText.matchAll(/\]\((docs\/gallery\/[^)#\s]+\.md)(?:#[^)]*)?\)/g)) {
        const target = join(rootDir, lm[1]);
        if (!existsSync(target) && errors.length < 20) {
          errors.push(`README.md 引用的画廊页不存在：${lm[1]}`);
        }
      }
    }

    const galleryDir = join(rootDir, 'docs/gallery');
    const galleryReferenced = new Set();
    if (!existsSync(galleryDir)) {
      errors.push('缺少画廊目录 docs/gallery，画廊构建未完成');
    } else {
      for (const mdFile of walkFiles(galleryDir).filter((f) => f.endsWith('.md'))) {
        for (const relImg of extractMarkdownImagePaths(mdFile, rootDir)) {
          if (relImg.startsWith('media/') && !existsSync(join(rootDir, relImg)) && errors.length < 20) {
            errors.push(`画廊引用不存在的图片：${relImg}`);
          }
          galleryReferenced.add(relImg);
        }
      }
      for (const [relImg, cardId] of expectedGalleryImages.entries()) {
        if (!galleryReferenced.has(relImg)) {
          errors.push(`画廊 docs/gallery/*.md 缺少卡片 ${cardId} 的样图 ${relImg}`);
          if (errors.length >= 20) break;
        }
      }
    }
  }

  // 3. Reverse orphan check (#10): media/manifest.json entries MUST map to an existing card & be referenced
  const manifestFiles = mm.files || {};
  for (const [rel, meta] of Object.entries(manifestFiles)) {
    if (errors.length >= 20) break;
    const cid = meta?.card_id;
    if (!cid || !allCardIds.has(cid)) {
      errors.push(`media/manifest.json 存在孤儿媒体条目（无对应卡片）：${rel} (card_id=${cid || 'missing'})`);
    } else if (!referencedByCards.has(rel)) {
      errors.push(`media/manifest.json 存在未被任何卡片引用的孤儿媒体：${rel} (card_id=${cid})`);
    }
  }

  // 4. Reverse orphan check (#10): data/preview-queue.json (+ shards) items MUST map to an existing card
  let activeQueueShards = new Set();
  if (errors.length < 20) {
    let queueItems = [];
    try {
      const qObj = loadPreviewQueue(rootDir);
      queueItems = qObj.items || [];
      activeQueueShards = new Set(Array.isArray(qObj.shards) ? qObj.shards : []);
    } catch (e) {
      errors.push(e.message);
    }
    for (const item of queueItems) {
      if (errors.length >= 20) break;
      const cid = item?.card_id;
      if (!cid || !allCardIds.has(cid)) {
        errors.push(`data/preview-queue.json 存在孤儿队列项（无对应卡片）：${cid || 'missing'} (${item?.bucket}/${item?.filename})`);
      }
    }
  }

  // 5. Reverse orphan check (#10): files on disk under media/ MUST be registered & referenced by a card
  // Only primary media/manifest.json and shards explicitly listed in its `shards` array are exempt.
  const activeManifestShards = new Set(Array.isArray(mm?.shards) ? mm.shards : []);
  const mediaDir = join(rootDir, 'media');
  if (existsSync(mediaDir) && errors.length < 20) {
    for (const absFile of walkFiles(mediaDir)) {
      if (errors.length >= 20) break;
      const rel = relative(rootDir, absFile).replace(/\\/g, '/');
      if (rel === 'media/manifest.json' || activeManifestShards.has(rel) || rel.endsWith('.gitkeep')) continue;
      if (!manifestFiles[rel]) {
        errors.push(`media/ 存在未登记于 manifest 的孤儿媒体文件：${rel}`);
      } else if (!referencedByCards.has(rel)) {
        errors.push(`media/ 存在未被任何卡片引用的孤儿媒体文件：${rel}`);
      }
    }
  }

  // 6. Strict shard directory check: neither media/manifest.d/ nor data/preview-queue.d/ may contain
  //    any entry (subdirectory, image, .tmp, or unreferenced shard) not listed in primary `shards`.
  if (errors.length < 20) {
    for (const u of findUnexpectedShardEntries(rootDir, {
      kind: 'manifest',
      activeShards: activeManifestShards,
      allowOwnGarbage: false,
    })) {
      if (errors.length >= 20) break;
      errors.push(`media/manifest.d 存在未登记条目：${u}`);
    }
    for (const u of findUnexpectedShardEntries(rootDir, {
      kind: 'queue',
      activeShards: activeQueueShards,
      allowOwnGarbage: false,
    })) {
      if (errors.length >= 20) break;
      errors.push(`data/preview-queue.d 存在未登记条目：${u}`);
    }
  }

  return { ok: errors.length === 0, errors };
}

/**
 * 检测是否有待补图或待重建画廊项（用于 #10：即使上游版本未变，待补图、未完成标记或卡片/画廊脱节也能独立触发画廊重建）。
 */
export function findPendingGalleryItems(rootDir = ROOT_DIR) {
  let queue = [];
  let mediaManifest = { files: {}, pending_retries: [] };
  const loadErrors = [];
  try {
    queue = loadPreviewQueue(rootDir).items || [];
  } catch (e) {
    loadErrors.push(e.message);
  }
  try {
    mediaManifest = loadMediaManifest(rootDir);
  } catch (e) {
    loadErrors.push(e.message);
  }
  if (loadErrors.length > 0) {
    return {
      pendingItems: [],
      pendingRetries: Array.isArray(mediaManifest.pending_retries) ? mediaManifest.pending_retries : [],
      renderPending: Boolean(mediaManifest.render_pending),
      syncErrors: loadErrors,
      needsRebuild: true,
    };
  }
  const files = mediaManifest.files || {};
  const pendingRetries = Array.isArray(mediaManifest.pending_retries) ? mediaManifest.pending_retries : [];
  const renderPending = Boolean(mediaManifest.render_pending);

  const pendingItems = [];
  for (const item of queue) {
    const rel = `media/${item.bucket}/${item.filename}`;
    const absOut = join(rootDir, rel);
    const existing = files[rel];
    const missingFile = !existsSync(absOut);
    const missingMeta = !existing || !(existing.bytes > 0);
    const urlMismatch = existing && existing.source_url !== item.source_url;
    const shaMismatch = existing && item.source_sha && existing.source_sha && existing.source_sha !== item.source_sha;
    if (missingFile || missingMeta || urlMismatch || shaMismatch) {
      pendingItems.push({
        rel,
        source_url: item.source_url,
        card_id: item.card_id,
        source_id: item.source_id,
        reason: missingFile
          ? 'missing_file'
          : (missingMeta ? 'missing_meta' : (urlMismatch ? 'url_changed' : 'sha_changed')),
      });
    }
  }

  const syncCheck = verifyCardsAndGallerySync(rootDir, mediaManifest);

  return {
    pendingItems,
    pendingRetries,
    renderPending,
    syncErrors: syncCheck.errors,
    needsRebuild: pendingItems.length > 0 || pendingRetries.length > 0 || renderPending || !syncCheck.ok,
  };
}

/**
 * 推前一致性核对（#10）：比对 preview-queue、media/manifest.json、render_pending、卡片、画廊与索引、upstream/state.json 与落盘文件 sha256，
 * 确保不会带着缺图、旧图、未同步卡片/画廊或损坏哈希自动推送。
 */
export function verifyGalleryConsistency(rootDir = ROOT_DIR, { checkHashes = true } = {}) {
  const errors = [];
  const pending = findPendingGalleryItems(rootDir);
  if (pending.renderPending) {
    errors.push('media/manifest.json 带有未完成标记 render_pending=true（卡片、画廊与索引尚未完成核对）');
  }
  const retries = new Map(pending.pendingRetries.map(row => [row?.rel, row]));
  const unexpected = pending.pendingItems.filter(item => {
    const row = retries.get(item.rel);
    if (!isDownloadRetry(row) || row.card_id !== item.card_id || row.source_id !== item.source_id
      || row.source_url !== item.source_url || item.reason !== 'missing_file') return true;
    retries.delete(item.rel);
    return false;
  });
  if (retries.size || pending.pendingRetries.length !== pending.pendingItems.length - unexpected.length) {
    errors.push('media/manifest.json 的 pending_retries 与待补图不一致');
  }
  if (unexpected.length) {
    const sample = unexpected.slice(0, 5).map(x => `${x.card_id}(${x.reason})`).join(', ');
    errors.push(`preview-queue 有 ${unexpected.length} 项待补/未更新媒体：${sample}`);
  }
  for (const se of pending.syncErrors || []) {
    errors.push(se);
    if (errors.length >= 20) break;
  }

  const statePath = join(rootDir, 'upstream/state.json');
  let mediaManifest;
  try {
    mediaManifest = loadMediaManifest(rootDir);
  } catch (e) {
    if (!errors.includes(e.message)) errors.push(e.message);
    return { ok: false, errors };
  }
  const state = existsSync(statePath) ? loadState(statePath) : { sources: {} };
  const files = mediaManifest.files || {};

  // Compare media source_sha with upstream/state.json when both exist
  for (const [rel, meta] of Object.entries(files)) {
    if (rel.startsWith('media/mine/')) continue;
    const abs = join(rootDir, rel);
    if (!existsSync(abs)) {
      errors.push(`media/manifest.json 登记文件不存在：${rel}`);
      continue;
    }
    const stateSha = meta?.source_id ? state.sources?.[meta.source_id]?.sha : null;
    if (stateSha && meta.source_sha && meta.source_sha !== stateSha) {
      errors.push(`媒体来源版本与 state.json 不一致：${rel} (media=${meta.source_sha.slice(0, 7)}, state=${stateSha.slice(0, 7)})`);
    }
    if (checkHashes && meta.sha256) {
      const actual = sha256File(abs);
      if (actual !== meta.sha256) {
        errors.push(`媒体文件哈希与 manifest 不一致：${rel}`);
      }
    }
    if (errors.length >= 20) break;
  }

  return { ok: errors.length === 0, errors };
}

async function main() {
  const args = process.argv.slice(2);
  const skipDownload = args.includes('--render-only');
  const limIdx = args.indexOf('--limit');
  const limit = limIdx >= 0 ? Number(args[limIdx + 1]) : null;
  const res = await buildGallery({ skipDownload, limit });
  console.log('[build-gallery] 完成：', JSON.stringify(res, null, 2));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main();
}
