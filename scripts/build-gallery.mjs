#!/usr/bin/env node
import { execFile } from 'node:child_process';
import {
  existsSync, mkdirSync, readdirSync, readFileSync, renameSync,
  statSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  MEDIA_MAX_FILE_BYTES, MEDIA_MAX_TOTAL_BYTES, ROOT_DIR,
  isAllowedAssetUrl, isBlockedMjHost, listJsonlFiles, loadManifest,
  loadState, readJsonl, sha256File, todayShanghai, writeJsonl,
} from './lib/common.mjs';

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

async function downloadFileAsync(url, dest, manifest) {
  if (isBlockedMjHost(url, { allowDocs: false })) {
    throw new Error(`禁止下载 MJ 域名：${url}`);
  }
  if (!isAllowedAssetUrl(url, manifest)) {
    throw new Error(`下载 URL 不在白名单内：${url}`);
  }
  mkdirSync(dirname(dest), { recursive: true });
  const tmp = `${dest}.dl.tmp`;
  await execFileAsync('curl', ['-fsSL', '--retry', '2', '--max-time', '30', '-o', tmp, url], {
    timeout: 45_000,
  });
  renameSync(tmp, dest);
}

async function compressImageWithSips(inputPath, outputPath, targetWidth = 512) {
  mkdirSync(dirname(outputPath), { recursive: true });
  const tmpOut = `${outputPath}.sips.jpg`;
  const qualities = [80, 68, 55, 42];
  for (const q of qualities) {
    try {
      await execFileAsync('sips', [
        '-Z', String(targetWidth),
        '-s', 'format', 'jpeg',
        '-s', 'formatOptions', String(q),
        inputPath,
        '--out', tmpOut,
      ], { timeout: 25_000 });
    } catch {
      // Fallback to ffmpeg if sips cannot decode certain webp/png variants
      const qv = q >= 75 ? '5' : (q >= 60 ? '8' : '12');
      await execFileAsync('ffmpeg', [
        '-y', '-loglevel', 'error', '-i', inputPath,
        '-vf', `scale='min(${targetWidth},iw)':-2`,
        '-frames:v', '1', '-q:v', qv, tmpOut,
      ], { timeout: 25_000 });
    }
    if (existsSync(tmpOut) && statSync(tmpOut).size <= MEDIA_MAX_FILE_BYTES) {
      renameSync(tmpOut, outputPath);
      return statSync(outputPath).size;
    }
  }
  if (existsSync(tmpOut)) {
    // Last-resort shrink width to 384px
    await execFileAsync('ffmpeg', [
      '-y', '-loglevel', 'error', '-i', inputPath,
      '-vf', `scale='min(384,iw)':-2`,
      '-frames:v', '1', '-q:v', '12', tmpOut,
    ], { timeout: 25_000 });
    renameSync(tmpOut, outputPath);
    return statSync(outputPath).size;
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
  const perWidth = Math.floor(targetWidth / 3);

  try {
    for (let i = 0; i < stamps.length; i++) {
      const fp = join(frameDir, `f${i}.jpg`);
      await execFileAsync('ffmpeg', [
        '-y', '-loglevel', 'error',
        '-ss', stamps[i],
        '-i', videoPath,
        '-frames:v', '1',
        '-vf', `scale=${perWidth}:-2`,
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
      '-filter_complex', `[0:v][1:v][2:v]hstack=inputs=3,scale='min(${targetWidth},iw)':-2`,
      '-q:v', '5',
      tmpOut,
    ], { timeout: 25_000 });
    renameSync(tmpOut, outputPath);
    return statSync(outputPath).size;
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
      const badge = c.preview_note ? ` · ${escapeMdCell(c.preview_note)}` : '';
      return `<a href="${href}"><img src="${imgRel}" width="180" alt="${label}"></a><br>[**${label}**](${href})<br>\`${paramShort || c.model_version}\`${badge}`;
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
  const v9StyleCards = cardsWithPreview.filter((c) => (
    c.model_version === 'v9' && ['prompt', 'sref', 'combo', 'profile'].includes(c.type)
  ));
  const catalogCards = cardsWithPreview.filter((c) => c.id.startsWith('seo-cat100-'));
  const jfStyleCards = cardsWithPreview
    .filter((c) => c.id.startsWith('jf-sref-'))
    .sort((a, b) => (b.favs || 0) - (a.favs || 0));
  const videoCards = cardsWithPreview.filter((c) => (
    c.type === 'video_prompt' || c.type === 'keyframe' || c.model_version === 'video-v1'
  ));
  const keyframeCards = allCards.filter((c) => c.type === 'keyframe');

  const galleryDir = join(rootDir, 'docs/gallery');
  mkdirSync(galleryDir, { recursive: true });

  // Clean old paginated sref files
  for (const f of readdirSync(galleryDir)) {
    if (/^styles-sref-p\d+\.md$/.test(f)) unlinkSync(join(galleryDir, f));
  }

  // Track gallery page anchor for every card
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
      if (c.preview) {
        lines.push(`![${escapeMdCell(c.title || c.id)}](../../${c.preview})`);
        lines.push('');
      }
      lines.push(`- **类型 / 版本**：\`${c.type}\` / \`${c.model_version}\`${c.preview_note ? `（${c.preview_note}）` : ''}`);
      if (c.params) lines.push(`- **参数**：\`${c.params}\``);
      if (c.text) lines.push(`- **提示词 / 说明**：${c.text.replace(/\r?\n/g, ' ').slice(0, 420)}`);
      const tags = [...(c.tags_zh || []), ...(c.tags_en || []).slice(0, 8)];
      if (tags.length) lines.push(`- **标签**：${tags.join('、')}`);
      if (c.mj_job_url) lines.push(`- **MJ 作品页（人工打开）**：${c.mj_job_url}`);
      lines.push(`- **来源**：[\`${c.source.repo}\`](${c.source.url}) · 许可：\`${c.source.license || '无（仅私有自用）'}\``);
      lines.push('');
    }
    writeFileSync(join(galleryDir, filename), `${lines.join('\n')}\n`, 'utf8');
  }

  // 1. V9 native styles & prompts
  writeDetailGallery(
    'styles-v9.md',
    'V9 原生风格与写实案例墙',
    '收录 nereo-io、mia981028、jessemetcalfe、seosoyoung V9 实拍/原生案例与风格配方。',
    v9StyleCards,
  );

  // 2. Same-subject 100 style catalog
  writeDetailGallery(
    'styles-catalog-100.md',
    'MJ 画风目录 100（同主体对照墙）',
    '同一主体（图书馆捧书少女）在 100+ 风格码下的对照样图；注：多为 V7 / Niji 样图，在 V9 下可能略有差异。',
    catalogCards,
  );

  // 3. Video frames wall
  writeDetailGallery(
    'video-frames.md',
    'MJ 视频帧墙（Video V1 封面 + 三帧横拼图）',
    '收录 daiyixiang666 Midjourney 视频封面与 split_second 4 段视频的 5%/50%/95% 三帧横拼图。',
    videoCards,
  );

  // 4. Paginated SREF library (100 per page)
  const PAGE_SIZE = 100;
  const pageCount = Math.max(1, Math.ceil(jfStyleCards.length / PAGE_SIZE));
  const srefPageLinks = [];
  for (let p = 0; p < pageCount; p++) {
    const slice = jfStyleCards.slice(p * PAGE_SIZE, (p + 1) * PAGE_SIZE);
    const fname = `styles-sref-p${p + 1}.md`;
    srefPageLinks.push(`[第 ${p + 1} 页（${p * PAGE_SIZE + 1}–${p * PAGE_SIZE + slice.length}）](docs/gallery/${fname})`);
    const lines = [
      `# 风格码缩略图库 — 第 ${p + 1} / ${pageCount} 页（V8 样图）`,
      '',
      '> 来源：`jokerfree/Midjourney-SREF`（sref-midjourney / srefhunt 按收藏数排序前 1,500）。以下样图均为 **V8 样图**，在 V9 下风格码仍可用但表现可能略有不同。',
      '',
      `返回 [首页 README](../../README.md)`,
      '',
      buildGridTable(slice, 4, '../../', (c) => `#${anchorSlug(c.id)}`),
      '## 卡片明细',
      '',
    ];
    for (const c of slice) {
      const anc = anchorSlug(c.id);
      cardGalleryHref.set(c.id, `docs/gallery/${fname}#${anc}`);
      lines.push(`<a id="${anc}"></a>`);
      lines.push(`- **${escapeMdCell(c.title)}** (\`${c.id}\`) · \`${c.params}\` · 收藏 ${c.favs || 0} · 标签：${[...(c.tags_zh || []).slice(0, 6), ...(c.tags_en || []).slice(0, 5)].join(' / ')}`);
    }
    writeFileSync(join(galleryDir, fname), `${lines.join('\n')}\n`, 'utf8');
  }

  // Compute media stats
  const mediaManifestPath = join(rootDir, 'media/manifest.json');
  const mediaManifest = existsSync(mediaManifestPath) ? JSON.parse(readFileSync(mediaManifestPath, 'utf8')) : { files: {} };
  const mediaEntries = Object.values(mediaManifest.files || {});
  const totalMediaCount = mediaEntries.length;
  const totalMediaMB = (mediaEntries.reduce((s, x) => s + (x.bytes || 0), 0) / (1024 * 1024)).toFixed(2);

  // Curated README picks
  const featuredV9 = v9StyleCards.slice(0, 12);
  const featuredCatalog = catalogCards.slice(0, 8);
  const featuredSref = jfStyleCards.slice(0, 8);
  const featuredVideos = [
    ...videoCards.filter((c) => c.id.startsWith('split-')),
    ...videoCards.filter((c) => c.id.startsWith('dyx-')).slice(0, 8),
  ].slice(0, 12);

  const today = todayShanghai();
  const dailySources = manifest.sources.filter((s) => s.sync === 'daily').length;
  const onceSources = manifest.sources.filter((s) => s.sync === 'once').length;

  const mineSection = mineCards.length > 0
    ? buildGridTable(mineCards.slice(0, 8), 4, '', (c) => c.preview || '#')
    : '_暂无已收编实测记录。出图后运行 `node scripts/intake.mjs ...` 写入本机 `inbox/`，维护伙伴会在每日 06:00 经 SSH 自动收取并整理到此区。_\n';

  const readmeLines = [
    '# Project Iris — Midjourney 私有资源库',
    '',
    '> **许可声明：仅自用，按各源许可（本仓包含 10 个未声明开源许可的上游仓，必须保持私有）。**',
    '> **合规声明：本库与维护伙伴绝不自动化访问 `midjourney.com` / `cdn.midjourney.com` / Discord MJ；仅允许每日最多 1 次从 `docs.midjourney.com` 拉取纯文字官方规范快照。**',
    '',
    `当前基准：**Midjourney V9**（默认） · **Niji 8** · **Video V1** ｜ 资源卡 **${allCards.length}** 张（V9 原生 **${allCards.filter((c) => c.model_version === 'v9').length}** 张） · 词条 **${allLexicon.length}** 条 · 本地缩略图 **${totalMediaCount}** 张（${totalMediaMB} MB） · 上游源 **${manifest.sources.length}** 个（每日跟踪 ${dailySources} / 一次性收录 ${onceSources}）`,
    '',
    '---',
    '',
    '## 1. 我的实测',
    '',
    mineSection,
    '## 2. 风格墙',
    '',
    '### 2.1 V9 原生案例与风格配方（精选 12 张）',
    '',
    `查看完整 **${v9StyleCards.length}** 张 V9 原生风格墙：[docs/gallery/styles-v9.md](docs/gallery/styles-v9.md)`,
    '',
    buildGridTable(featuredV9, 4, '', (c) => cardGalleryHref.get(c.id) || 'docs/gallery/styles-v9.md'),
    '### 2.2 同主体画风对照（精选 8 张 · 画风目录 100）',
    '',
    `查看全部 **${catalogCards.length}** 张同主体对照：[docs/gallery/styles-catalog-100.md](docs/gallery/styles-catalog-100.md)`,
    '',
    buildGridTable(featuredCatalog, 4, '', (c) => cardGalleryHref.get(c.id) || 'docs/gallery/styles-catalog-100.md'),
    '### 2.3 高收藏 SREF 风格码（精选 8 张 · V8 样图）',
    '',
    `分页浏览全部 **${jfStyleCards.length}** 张 SREF 缩略图：${srefPageLinks.join(' · ')}`,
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
    '| 找赛博朋克 / 人像风格码 | `node scripts/query.mjs "赛博朋克 人像" --type sref` |',
    '| 找 V9 原生写实/商业提示词 | `node scripts/query.mjs "写实 摄影" --version v9 --has-preview` |',
    '| 找首尾帧转场模板（`--end`） | `node scripts/query.mjs "转场" --type keyframe` |',
    '| 找 MJ Video V1 运镜提示词 | `node scripts/query.mjs "运镜 电影" --type video_prompt` |',
    '| 找动漫 / Niji 8 风格与动效 | `node scripts/query.mjs "动漫" --version niji8` |',
    '| 中文想法转英文风格词条 | `node scripts/query.mjs "液态金属" --type lexicon` |',
    '| 校验 Prompt 是否符合 V9 / Video 规范 | `node scripts/preflight.mjs "<prompt>"` |',
    '',
    '## 5. 给 AI 的入口',
    '',
    '- **总入口**：[AGENTS.md](AGENTS.md)（查资源、校验 Prompt、写 inbox、MJ 条款红线）',
    '- **官方规范卡（7 张）**：[00-overview.md](docs/spec/00-overview.md)（含 `mj-rules` 机器可读规则块） · [01-image-params.md](docs/spec/01-image-params.md) · [02-style-reference.md](docs/spec/02-style-reference.md) · [03-video.md](docs/spec/03-video.md) · [04-niji.md](docs/spec/04-niji.md) · [05-editor.md](docs/spec/05-editor.md) · [06-removed-and-pitfalls.md](docs/spec/06-removed-and-pitfalls.md)',
    '- **收录真源与清单**：[docs/research/upstream-decision-2026-12-13.md](docs/research/upstream-decision-2026-12-13.md) · [upstream/manifest.json](upstream/manifest.json)',
    '- **官方文档文字快照**：[docs/official/snapshot.json](docs/official/snapshot.json)（仅拉取 `docs.midjourney.com` 文字，用于每日哈希对比）',
    '- **本地自检**：`npm test`（跑清单/资源卡/MJ 禁访/README 与媒体上限/单元测试）',
    '',
    '## 6. 最近更新',
    '',
    `- **${today}**：完成 Project Iris 首批构建，同步 ${manifest.sources.length} 个上游仓（${allCards.length} 张资源卡、${allLexicon.length} 条词条），生成 ${totalMediaCount} 张本地压缩缩略图（${totalMediaMB} MB），建立 V9 官方规范卡与每日 06:00 自动维护链路。`,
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
    videoFrameCount: videoCards.length,
  };
}

export async function buildGallery({
  rootDir = ROOT_DIR,
  skipDownload = false,
  concurrency = 12,
  limit = null,
} = {}) {
  const manifest = loadManifest(join(rootDir, 'upstream/manifest.json'));
  const queuePath = join(rootDir, 'data/preview-queue.json');
  const mediaManifestPath = join(rootDir, 'media/manifest.json');
  const mediaManifest = existsSync(mediaManifestPath)
    ? JSON.parse(readFileSync(mediaManifestPath, 'utf8'))
    : { schema_version: 1, files: {} };
  if (!mediaManifest.files) mediaManifest.files = {};

  let downloaded = 0;
  let skipped = 0;
  let failed = 0;
  const failures = [];

  if (!skipDownload && existsSync(queuePath)) {
    const queue = JSON.parse(readFileSync(queuePath, 'utf8')).items || [];
    const ordered = [...queue].sort((a, b) => (b.priority || 0) - (a.priority || 0));
    const items = limit ? ordered.slice(0, limit) : ordered;
    const tmpDir = join(rootDir, '_tmp/media-dl');
    mkdirSync(tmpDir, { recursive: true });

    let totalBytes = Object.values(mediaManifest.files).reduce((s, f) => s + (f.bytes || 0), 0);

    await mapConcurrent(items, concurrency, async (item) => {
      const rel = `media/${item.bucket}/${item.filename}`;
      const absOut = join(rootDir, rel);
      if (existsSync(absOut)) {
        if (!mediaManifest.files[rel]) {
          mediaManifest.files[rel] = {
            source_id: item.source_id,
            card_id: item.card_id,
            source_url: item.source_url,
            bytes: statSync(absOut).size,
            sha256: sha256File(absOut),
            updated_at: new Date().toISOString(),
          };
        }
        skipped += 1;
        return;
      }
      if (totalBytes > MEDIA_MAX_TOTAL_BYTES - 5 * 1024 * 1024) {
        failed += 1;
        failures.push(`${item.card_id}: 接近 media/ 总量上限，跳过`);
        return;
      }
      const rawTmp = join(tmpDir, `${item.card_id}.raw`);
      try {
        await downloadFileAsync(item.source_url, rawTmp, manifest);
        let bytes;
        if (item.kind === 'video-3frame') {
          bytes = await extractVideoThreeFrameStrip(rawTmp, absOut, 512);
        } else {
          bytes = await compressImageWithSips(rawTmp, absOut, 512);
        }
        totalBytes += bytes;
        mediaManifest.files[rel] = {
          source_id: item.source_id,
          card_id: item.card_id,
          source_url: item.source_url,
          bytes,
          sha256: sha256File(absOut),
          updated_at: new Date().toISOString(),
        };
        downloaded += 1;
        if (downloaded % 100 === 0) {
          console.log(`[build-gallery] 已处理 ${downloaded} 张（跳过 ${skipped}，失败 ${failed}）...`);
        }
      } catch (e) {
        failed += 1;
        failures.push(`${item.card_id}: ${e.message.slice(0, 120)}`);
      } finally {
        try { unlinkSync(rawTmp); } catch { /* ignore */ }
      }
    });

    mediaManifest.updated_at = new Date().toISOString();
    mkdirSync(dirname(mediaManifestPath), { recursive: true });
    const tmpM = `${mediaManifestPath}.tmp`;
    writeFileSync(tmpM, `${JSON.stringify(mediaManifest, null, 2)}\n`, 'utf8');
    renameSync(tmpM, mediaManifestPath);
  }

  // Patch preview fields on cards from media/manifest.json
  const cardToRel = new Map();
  for (const [rel, meta] of Object.entries(mediaManifest.files || {})) {
    if (meta.card_id && existsSync(join(rootDir, rel))) {
      cardToRel.set(meta.card_id, rel);
    }
  }
  for (const cardFile of listJsonlFiles(join(rootDir, 'data/cards'))) {
    const rows = readJsonl(cardFile);
    let dirty = false;
    for (const r of rows) {
      const rel = cardToRel.get(r.id) || null;
      if (r.preview !== rel) {
        r.preview = rel;
        dirty = true;
      }
    }
    if (dirty) writeJsonl(cardFile, rows);
  }

  const stats = renderGalleryAndReadme({ rootDir });
  return { downloaded, skipped, failed, failures: failures.slice(0, 20), ...stats };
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
