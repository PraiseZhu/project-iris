#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AI_PROMPT_CATEGORIES, AI_PROMPT_STATUSES, DEFAULT_MANIFEST_SHARD_LIMIT, ROOT_DIR, curlText, detectModelVersion, extractMjRules, extractParamsFromPrompt,
  fetchTextSafeAsync, ghApiJson, githubRawUrl, isAllowedAssetUrl,
  isBlockedMjHost, listJsonlFiles, loadManifest, loadPreviewQueue, loadState, readJsonl,
  saveState, todayShanghai, writePreviewQueue, writeJsonl, writeShardedJsonl,
} from './lib/common.mjs';

import { preflightPrompt } from './preflight.mjs';

const VIDEO_PARAM_FLAGS = new Set(['--motion', '--raw', '--loop', '--end', '--bs', '--video']);

async function mapConcurrent(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  async function run() {
    while (cursor < items.length) {
      const i = cursor++;
      results[i] = await worker(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return results;
}

function getRepoSha(source, { ghEnv = process.env } = {}) {
  if (source.sync === 'once' && source.pinned_sha) return source.pinned_sha;
  const branch = source.default_branch || 'main';
  const ref = ghApiJson(`repos/${source.repo}/git/ref/heads/${branch}`, { env: ghEnv });
  return ref?.object?.sha;
}

function getRepoTree(repo, sha, { ghEnv = process.env } = {}) {
  const data = ghApiJson(`repos/${repo}/git/trees/${sha}?recursive=1`, {
    maxBuffer: 64 * 1024 * 1024,
    env: ghEnv,
  });
  return (data.tree || []).filter((n) => n.type === 'blob').map((n) => n.path);
}

function uniq(arr) {
  return [...new Set((arr || []).map((x) => String(x || '').trim()).filter(Boolean))];
}

function splitBilingualTags(tags) {
  const zh = [];
  const en = [];
  for (const t of uniq(tags)) {
    if (/[\u4e00-\u9fff]/.test(t)) zh.push(t);
    else en.push(t);
  }
  return { tags_zh: zh, tags_en: en };
}

function makeSource(source, sha, path, urlOverride = null, extraPaths = []) {
  const toBlobUrl = (p) => `https://github.com/${source.repo}/blob/${sha}/${p}`;
  const allPaths = uniq([path, ...extraPaths]);
  const base = {
    repo: source.repo,
    path,
    sha,
    url: urlOverride || toBlobUrl(path),
    license: source.license,
  };
  if (allPaths.length > 1) {
    base.paths = allPaths;
    base.urls = allPaths.map(toBlobUrl);
  }
  return base;
}

function buildMjJobUrlFromEx(exStr) {
  if (!exStr || typeof exStr !== 'string') return null;
  const [uuid, idxPart] = exStr.split('/');
  if (!uuid || !/^[0-9a-f-]{32,40}$/i.test(uuid)) return null;
  const idx = idxPart && /^\d+_(\d+)$/.test(idxPart) ? idxPart.split('_')[1] : '0';
  const mj_job_url = `https://www.midjourney.com/jobs/${uuid}?index=${idx}`;
  return mj_job_url;
}

function slugifyId(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
}

/**
 * 清洗视频提示词，将图片专用参数（如 --ar / --v / --sref）剥离，
 * 确保 video_prompt 卡的 text + params 100% 符合 Video V1 白名单。
 */
function sanitizeVideoPrompt(rawText) {
  // Collapse newlines and strip trailing punctuation right before --flag
  const cleaned = String(rawText || '')
    .replace(/\r?\n+/g, ' ')
    .replace(/,\s*(--[a-zA-Z])/g, ' $1')
    .replace(/\s+/g, ' ')
    .trim();
  const { body, params } = extractParamsFromPrompt(cleaned);
  if (!params) return { body, params: '', strippedImageParams: '' };

  const tokens = [];
  let cur = null;
  for (const part of params.split(/\s+/).filter(Boolean)) {
    if (part.startsWith('--')) {
      cur = { flag: part.toLowerCase(), raw: part, values: [] };
      tokens.push(cur);
    } else if (cur) {
      cur.values.push(part);
    }
  }
  const kept = [];
  const stripped = [];
  for (const t of tokens) {
    const cleanVals = t.values.map((v) => (t.flag === '--end' ? v : v.replace(/[,.!?;，。；！]+$/, '')));
    if (VIDEO_PARAM_FLAGS.has(t.flag)) {
      if (t.flag === '--motion') {
        const mv = (cleanVals[0] || '').toLowerCase();
        if (mv === 'low' || mv === 'high') kept.push(`--motion ${mv}`);
      } else if (t.flag === '--bs') {
        const bv = cleanVals[0] || '';
        if (['1', '2', '4'].includes(bv)) kept.push(`--bs ${bv}`);
      } else if (t.flag === '--end') {
        if (cleanVals[0]) kept.push(`--end ${cleanVals[0]}`);
      } else {
        kept.push(t.flag);
      }
    } else {
      stripped.push([t.raw, ...cleanVals].join(' '));
    }
  }
  return {
    body: body.replace(/,\s*$/, '').trim(),
    params: kept.join(' ').trim(),
    strippedImageParams: stripped.join(' ').trim(),
  };
}

function versionPreviewLabel(ver) {
  if (ver === 'v9') return 'V9 样图';
  if (ver === 'v8') return 'V8 样图';
  if (ver === 'v7') return 'V7 样图';
  if (ver === 'niji8') return 'Niji 8 样图';
  if (ver === 'video-v1') return 'Video V1 样图';
  return '参考样图';
}

// ---------- Per-source parsers ----------

export async function parseNereo(source, sha, verifiedAt, manifest, { rawJson = null } = {}) {
  const data = rawJson ?? JSON.parse(curlText(githubRawUrl(source.repo, sha, 'data/cases.json'), {
    manifest, sourceId: source.id,
  }));
  const rules = extractMjRules();
  const rejected = [];
  const cards = [];
  const mediaQueue = [];
  for (const c of data.cases || []) {
    const id = `nereo-${c.id}`;
    const { body, params } = extractParamsFromPrompt(c.prompt || '');
    const text = body || c.prompt || '';
    const result = preflightPrompt(`${text} ${params || ''}`.trim(), { rules });
    if (!result.ok) {
      const reason = result.errors[0];
      rejected.push({ id, reason });
      console.warn(`  [Nereo] 隔离 ${id}：${reason}`);
      continue;
    }
    const titleZh = c.i18n?.['zh-CN']?.title || '';
    const { tags_zh, tags_en } = splitBilingualTags([c.category, ...(c.tags || []), titleZh ? 'V9原生' : '']);
    cards.push({
      id,
      title: c.title || c.id,
      title_zh: titleZh || undefined,
      type: 'prompt',
      text,
      params,
      model_version: 'v9',
      prompt_provenance: 'verbatim',
      tags_zh: uniq(['V9原生', ...tags_zh]),
      tags_en: uniq(['v9', ...tags_en]),
      use_cases: uniq([c.category || 'V9 案例']),
      source: makeSource(source, sha, 'data/cases.json', c.tweet_url || null),
      preview: null,
      preview_note: 'V9 样图',
      verified_at: verifiedAt,
      likes: c.likes || 0,
    });
    if (c.media_local) {
      mediaQueue.push({
        source_id: source.id,
        source_sha: sha,
        card_id: id,
        bucket: 'styles',
        filename: `${id}.jpg`,
        source_url: githubRawUrl(source.repo, sha, c.media_local),
        priority: 1000 + (c.likes || 0),
        note: 'V9 样图',
      });
    }
  }
  return { cards, lexicon: [], mediaQueue, rejected };
}

async function parseJessemetcalfe(source, sha, verifiedAt, manifest, { ghEnv = process.env } = {}) {
  const tree = getRepoTree(source.repo, sha, { ghEnv });
  const cards = [];
  const mediaQueue = [];

  // 1. Parse examples.md (verbatim V9 prompts)
  const exPath = tree.find((p) => p.endsWith('skills/midjourney-realism/references/examples.md'))
    || tree.find((p) => p.endsWith('docs/examples.md'));
  if (exPath) {
    const md = curlText(githubRawUrl(source.repo, sha, exPath), { manifest, sourceId: source.id });
    const sections = md.split(/^##\s+/m).slice(1);
    let idx = 0;
    for (const sec of sections) {
      const title = sec.split(/\r?\n/)[0].trim();
      const codeMatch = sec.match(/```(?:text|prompt)?\r?\n([\s\S]*?)\r?\n```/);
      if (!codeMatch) continue;
      idx += 1;
      const fullPrompt = codeMatch[1].trim();
      const { body, params } = extractParamsFromPrompt(fullPrompt);
      cards.push({
        id: `jesse-ex-${String(idx).padStart(2, '0')}`,
        title,
        type: 'prompt',
        text: body,
        params,
        model_version: detectModelVersion(fullPrompt, 'v9'),
        prompt_provenance: 'verbatim',
        tags_zh: ['写实', '摄影', '去AI味', 'V9原生'],
        tags_en: ['realism', 'photography', 'natural', 'v9'],
        use_cases: ['写实摄影'],
        source: makeSource(source, sha, exPath),
        preview: null,
        preview_note: null,
        verified_at: verifiedAt,
      });
    }
  }

  // 2. Parse EVERY `##` section inside gallery/*.md (16 verbatim V9 prompts covering all 17 frames, #16 & #18)
  const galleryMds = tree.filter((p) => /^gallery\/[^/]+\.md$/i.test(p) && !p.endsWith('README.md')).sort();
  const galleryImgs = new Set(tree.filter((p) => /^gallery\/images\/.+\.(?:jpg|jpeg|png|webp)$/i.test(p)));
  const usedImgs = new Set();

  for (const gPath of galleryMds) {
    const md = curlText(githubRawUrl(source.repo, sha, gPath), { manifest, sourceId: source.id });
    const pageSlug = gPath.replace(/^gallery\//, '').replace(/\.md$/i, '');
    const sections = md.split(/^##\s+/m).slice(1);
    for (const sec of sections) {
      const heading = sec.split(/\r?\n/)[0].trim();
      const codeMatch = sec.match(/```(?:text|prompt)?\r?\n([\s\S]*?)\r?\n```/);
      if (!codeMatch) continue;
      const promptText = codeMatch[1].trim();
      const { body, params } = extractParamsFromPrompt(promptText);
      const secImgs = uniq(
        [...sec.matchAll(/images\/([a-zA-Z0-9._-]+\.(?:jpg|jpeg|png|webp))/g)]
          .map((m) => `gallery/images/${m[1]}`)
          .filter((p) => galleryImgs.has(p)),
      );
      const secSlug = slugifyId(heading) || pageSlug;
      const id = `jesse-gal-${secSlug}`;
      const ver = detectModelVersion(promptText, 'v9');
      cards.push({
        id,
        title: `${heading} (${pageSlug})`,
        type: 'prompt',
        text: body,
        params,
        model_version: ver,
        prompt_provenance: 'verbatim',
        tags_zh: ['写实', '实拍样图', '摄影', ver === 'v9' ? 'V9原生' : '写实参考'],
        tags_en: ['realism', 'gallery', 'photography', ver, pageSlug],
        use_cases: ['写实摄影'],
        source: makeSource(source, sha, gPath),
        preview: null,
        preview_note: secImgs.length ? versionPreviewLabel(ver) : null,
        verified_at: verifiedAt,
      });
      secImgs.forEach((imgPath, imgIdx) => {
        usedImgs.add(imgPath);
        mediaQueue.push({
          source_id: source.id,
          source_sha: sha,
          card_id: id,
          bucket: 'styles',
          filename: imgIdx === 0 ? `${id}.jpg` : `${id}-${imgIdx + 1}.jpg`,
          image_index: imgIdx,
          source_url: githubRawUrl(source.repo, sha, imgPath),
          priority: 950 - imgIdx,
          note: versionPreviewLabel(ver),
        });
      });
    }
  }

  // Any truly unlinked gallery image: do NOT fabricate prompt or `--v 9 --raw` (#16)
  for (const imgPath of [...galleryImgs].sort()) {
    if (usedImgs.has(imgPath)) continue;
    const base = imgPath.split('/').pop().replace(/\.[^.]+$/, '');
    const id = `jesse-ref-${base}`;
    cards.push({
      id,
      title: `Midjourney Realism Gallery Image: ${base}`,
      type: 'prompt',
      text: `未在 gallery/*.md 匹配到原文提示词的仓内参考图（${base}）`,
      params: '',
      model_version: 'unknown',
      prompt_provenance: 'inferred',
      tags_zh: ['写实', '摄影', '仅图参考'],
      tags_en: ['realism', 'photography', base],
      use_cases: ['写实摄影参考'],
      source: makeSource(source, sha, imgPath),
      preview: null,
      preview_note: '参考样图（无原文提示词）',
      verified_at: verifiedAt,
    });
    mediaQueue.push({
      source_id: source.id,
      source_sha: sha,
      card_id: id,
      bucket: 'styles',
      filename: `${id}.jpg`,
      image_index: 0,
      source_url: githubRawUrl(source.repo, sha, imgPath),
      priority: 820,
      note: '参考样图',
    });
  }

  return { cards, lexicon: [], mediaQueue };
}

async function parseMia(source, sha, verifiedAt, manifest, { ghEnv = process.env } = {}) {
  const raw = curlText(githubRawUrl(source.repo, sha, 'styles.json'), { manifest, sourceId: source.id });
  const styles = JSON.parse(raw);
  const tree = getRepoTree(source.repo, sha, { ghEnv });
  const imgFiles = tree.filter((p) => /^images\/.+\.(?:jpg|jpeg|png|webp)$/i.test(p)).sort();
  const cards = [];
  const mediaQueue = [];

  for (const s of styles) {
    const id = `mia-${s.id}`;
    const codeStr = String(s.code || '').trim();
    const srefMatch = codeStr.match(/--sref\s+(\d+)/);
    const srefNum = srefMatch ? srefMatch[1] : null;
    const type = /--profile\b|--p\b/.test(codeStr) && /--sref\b/.test(codeStr) ? 'combo' : 'sref';
    const colors = Array.isArray(s.colors) ? s.colors : [];
    const modelVer = detectModelVersion(`${codeStr} ${s.medium || ''}`, 'unknown');
    const previewNote = versionPreviewLabel(modelVer);

    const candidates = imgFiles.filter((p) => {
      const f = p.toLowerCase();
      return f.includes(String(s.id).toLowerCase()) || (srefNum && f.includes(srefNum));
    });
    // Order cover first, then remaining multi-image gallery frames (#18)
    const ordered = [
      ...candidates.filter((p) => /cover/i.test(p)),
      ...candidates.filter((p) => !/cover/i.test(p)),
    ];

    cards.push({
      id,
      title: s.name || s.id,
      type,
      text: s.description || s.name || codeStr,
      params: codeStr,
      model_version: modelVer,
      prompt_provenance: 'verbatim',
      tags_zh: uniq([modelVer === 'v9' ? 'V9风格配方' : `${modelVer.toUpperCase()}风格配方`, s.use || '风格混搭']),
      tags_en: uniq([modelVer, 'style-atlas', ...colors]),
      use_cases: uniq([s.use || '风格配方']),
      source: makeSource(source, sha, 'styles.json'),
      preview: null,
      preview_note: ordered.length ? previewNote : null,
      mj_job_url: s.url && /midjourney\.com\/jobs\//.test(s.url) ? s.url : null,
      verified_at: verifiedAt,
    });

    ordered.forEach((imgPath, idx) => {
      mediaQueue.push({
        source_id: source.id,
        source_sha: sha,
        card_id: id,
        bucket: 'styles',
        filename: idx === 0 ? `${id}.jpg` : `${id}-${idx + 1}.jpg`,
        image_index: idx,
        source_url: githubRawUrl(source.repo, sha, imgPath),
        priority: 980 - idx,
        note: previewNote,
      });
    });
  }
  return { cards, lexicon: [], mediaQueue };
}

async function parseSue(source, sha, verifiedAt, manifest, { ghEnv = process.env } = {}) {
  const tree = getRepoTree(source.repo, sha, { ghEnv });
  const files = tree.filter((p) => p.startsWith('ai-prompts-mj-sref/') && p.endsWith('.md')).sort();
  const cards = [];

  await mapConcurrent(files, 16, async (path) => {
    const md = await fetchTextSafeAsync(githubRawUrl(source.repo, sha, path), {
      timeoutSec: 20,
      manifest,
      sourceId: source.id,
    });
    const slug = path.split('/').pop().replace(/\.md$/i, '');
    const titleLine = (md.match(/^#\s+(.+)/m)?.[1] || slug).trim();
    const normDash = (s) => String(s || '').replace(/[—–](?=[a-zA-Z])/g, '--');
    const quoteLines = [...md.matchAll(/^>\s*(.+)$/gm)].map((m) => normDash(m[1]).trim()).filter(Boolean);
    const promptQuote = quoteLines.find((q) => /(?:^|\s)--[a-zA-Z]/.test(q)) || null;
    const quoteParsed = promptQuote ? extractParamsFromPrompt(promptQuote) : { body: '', params: '' };

    const srefCodes = uniq([...normDash(md).matchAll(/--sref\s+([0-9\s.:]+)/g)]
      .flatMap((m) => m[1].trim().split(/\s+/))
      .filter((x) => /^\d+(?:::\d+(?:\.\d+)?)?$/.test(x)));
    const profileMatch = normDash(md).match(/--(?:profile|p)\s+([a-zA-Z0-9]+(?:\s+[a-zA-Z0-9]+)*)/);
    const installCode = normDash(md.match(/##\s*安装\/使用[\s\S]*?`(--[^`]+)`/)?.[1] || '').trim();

    let rawParams = quoteParsed.params
      || installCode
      || (srefCodes.length ? `--sref ${srefCodes.join(' ')}` : '')
      || (profileMatch ? `--profile ${profileMatch[1].trim()}` : '');
    rawParams = rawParams.replace(/[。，；！？]+$/, '').trim();

    const descMatch = md.match(/##\s*功能描述\s*\r?\n([\s\S]*?)(?:\r?\n##|\r?\n>|$)/);
    const cleanDesc = (descMatch?.[1] || titleLine)
      .replace(/`(--[^`]+)`/g, (_, flag) => flag.replace(/^--/, '').toUpperCase())
      .replace(/原文如下[:：]?\s*$/, '')
      .replace(/\s+/g, ' ')
      .trim();
    const cardText = (quoteParsed.body && !/^Midjourney$/i.test(quoteParsed.body))
      ? quoteParsed.body
      : (cleanDesc || titleLine);

    const xUrl = md.match(/https:\/\/(?:x|twitter)\.com\/[^\s)]+/)?.[0] || null;
    const tagLine = md.match(/##\s*分类标签\s*\r?\n([^\n]+)/)?.[1] || '';
    const rawTags = [...tagLine.matchAll(/`([^`]+)`/g)].map((m) => m[1].trim());
    const { tags_zh, tags_en } = splitBilingualTags([...rawTags, ...slug.split('-')]);
    const hasProfile = /--(?:profile|p)\b/.test(rawParams);
    const hasSref = /--sref\b/.test(rawParams);
    const cardType = srefCodes.length > 1 || (hasSref && hasProfile)
      ? 'combo'
      : (hasProfile && !hasSref ? 'profile' : 'sref');

    cards.push({
      id: `sue-${slug}`,
      title: titleLine,
      title_zh: titleLine,
      type: cardType,
      text: cardText,
      params: rawParams,
      model_version: detectModelVersion(promptQuote || '', detectModelVersion(md, 'v8')),
      prompt_provenance: rawParams ? 'verbatim' : 'reference_doc',
      tags_zh: uniq(['中文风格码', ...tags_zh]),
      tags_en: uniq([cardType === 'profile' ? 'profile' : 'sref', ...tags_en]),
      use_cases: uniq(tags_zh.length ? tags_zh.slice(0, 3) : ['风格参考']),
      source: makeSource(source, sha, path, xUrl || null),
      preview: null,
      preview_note: null,
      verified_at: verifiedAt,
    });
  });

  cards.sort((a, b) => a.id.localeCompare(b.id));
  return { cards, lexicon: [], mediaQueue: [] };
}

async function parseSeosoyoung(source, sha, verifiedAt, manifest, { ghEnv = process.env } = {}) {
  const tree = getRepoTree(source.repo, sha, { ghEnv });
  const files = tree.filter((p) => /^content\/gallery\/mj-.*\.md$/i.test(p)).sort();
  const cards = [];
  const mediaQueue = [];

  for (const path of files) {
    const md = curlText(githubRawUrl(source.repo, sha, path), { manifest, sourceId: source.id });
    if (path.includes('mj-style-catalog-100')) {
      // Optional cover mosaic (total 201 images in this article: 1 cover + 100 single + 100 grids)
      const coverUrl = md.match(/cover:\s*\r?\n\s+image:\s*["']?(https:\/\/[^\s"']+)/)?.[1] || null;
      if (coverUrl && isAllowedAssetUrl(coverUrl, manifest, { sourceId: source.id })) {
        const covId = 'seo-cat100-000-cover';
        cards.push({
          id: covId,
          title: 'MJ 画风目录 100 总览拼图（Cover Mosaic）',
          title_zh: 'MJ 画风目录 100 总览拼图',
          type: 'sref',
          text: '同一主体（图书馆捧书少女）在 100 种风格码下的 10×10 对比总览拼图',
          params: '',
          model_version: 'v7',
          prompt_provenance: 'verbatim',
          tags_zh: ['画风目录100', '同主体对比', '风格墙', '总览拼图'],
          tags_en: ['style-catalog-100', 'sref', 'comparison', 'mosaic'],
          use_cases: ['同主体画风总览'],
          source: makeSource(source, sha, path),
          preview: null,
          preview_note: '100 风格总览拼图',
          verified_at: verifiedAt,
        });
        mediaQueue.push({
          source_id: source.id,
          source_sha: sha,
          card_id: covId,
          bucket: 'styles',
          filename: `${covId}.jpg`,
          image_index: 0,
          source_url: coverUrl,
          priority: 930,
          note: '100 风格总览拼图',
        });
      }

      const figures = [...md.matchAll(/<figure>([\s\S]*?)<\/figure>/g)];
      let idx = 0;
      for (const m of figures) {
        idx += 1;
        const block = m[1];
        const imgUrl = block.match(/<img\b[^>]*?\ssrc="([^"]+)"/)?.[1] || null;
        const gridUrl = block.match(/\bdata-lightbox-src="([^"]+)"/)?.[1] || null;
        const alt = block.match(/alt="([^"]+)"/)?.[1] || '';
        const capRaw = block.match(/<figcaption>([\s\S]*?)<\/figcaption>/)?.[1] || '';
        const codeRaw = (capRaw.match(/<code>([\s\S]*?)<\/code>/)?.[1] || '').replace(/<[^>]+>/g, '').trim();
        const descText = capRaw.replace(/<code>[\s\S]*?<\/code>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() || alt;
        const srefNum = codeRaw.match(/--sref\s+(\d+)/)?.[1] || String(idx).padStart(3, '0');
        const id = `seo-cat100-${String(idx).padStart(3, '0')}-${srefNum}`;
        const ver = detectModelVersion(codeRaw, 'v7');
        let previewNote = 'V7 同主体对比样图';
        const vExplicit = codeRaw.match(/--v(?:ersion)?\s*([0-9]+(?:\.[0-9]+)?)/i)?.[1];
        const nijiExplicit = codeRaw.match(/--niji\s*([0-9]+)/i)?.[1];
        if (nijiExplicit) {
          previewNote = `Niji ${nijiExplicit} 同主体对比样图`;
        } else if (vExplicit) {
          previewNote = `V${vExplicit} 同主体对比样图`;
        } else if (ver === 'v9') {
          previewNote = 'V9 同主体对比样图';
        } else if (ver === 'v8') {
          previewNote = 'V8 同主体对比样图';
        } else if (ver === 'niji8') {
          previewNote = 'Niji 8 同主体对比样图';
        }
        cards.push({
          id,
          title: descText.slice(0, 80) || `Style Catalog #${idx}`,
          type: 'sref',
          text: `${descText} (同主体对照：library girl holding an old book)`,
          params: codeRaw,
          model_version: ver,
          prompt_provenance: 'verbatim',
          tags_zh: uniq(['画风目录100', '同主体对比', '风格墙', '人像', /만화|애니|niji/i.test(descText + codeRaw) ? '动漫' : '插画']),
          tags_en: uniq(['style-catalog-100', 'sref', 'portrait', 'comparison', ver]),
          use_cases: ['同主体画风对比', '人像风格选择'],
          source: makeSource(source, sha, path),
          preview: null,
          preview_note: previewNote,
          verified_at: verifiedAt,
        });
        const imgUrls = uniq([imgUrl, gridUrl].filter((u) => u && isAllowedAssetUrl(u, manifest, { sourceId: source.id })));
        imgUrls.forEach((u, uIdx) => {
          mediaQueue.push({
            source_id: source.id,
            source_sha: sha,
            card_id: id,
            bucket: 'styles',
            filename: uIdx === 0 ? `${id}.jpg` : `${id}-${uIdx + 1}.jpg`,
            image_index: uIdx,
            source_url: u,
            priority: 920 - idx - uIdx * 0.1,
            note: uIdx === 0 ? previewNote : `${previewNote}（四宫格）`,
          });
        });
      }
    } else {
      // e.g. mj-v9-british-art-photo.md — split multi-model workflow blocks by stage header (#16)
      const frontCover = md.match(/cover:\s*\r?\n\s+image:\s*["']?(https:\/\/[^\s"']+)/)?.[1] || null;
      const sections = md.split(/^##\s+/m).slice(1);
      let mjIdx = 0;
      let refIdx = 0;
      for (const sec of sections) {
        const heading = sec.split(/\r?\n/)[0].trim();
        if (/메모|memo/i.test(heading)) continue;
        const codeBlock = sec.match(/```[^\n]*\r?\n([\s\S]*?)\r?\n```/)?.[1]?.trim();
        if (!codeBlock) continue;

        let imgUrls = uniq(
          [...sec.matchAll(/https:\/\/pub-[a-z0-9]+\.r2\.dev\/[^\s"')]+/g)]
            .map((x) => x[0])
            .filter((u) => isAllowedAssetUrl(u, manifest, { sourceId: source.id })),
        );
        if (mjIdx === 0 && imgUrls.length === 0 && frontCover && isAllowedAssetUrl(frontCover, manifest, { sourceId: source.id })) {
          imgUrls = [frontCover];
        }

        // Split codeBlock into per-model stages when bracketed stage headers like `[1단계 Midjourney V9]` exist
        const stageChunks = [];
        const stageHeaderRe = /^\[([^\]]+)\]\s*$/gm;
        const headers = [...codeBlock.matchAll(stageHeaderRe)];
        if (headers.length > 0) {
          for (let h = 0; h < headers.length; h++) {
            const label = headers[h][1].trim();
            const start = headers[h].index + headers[h][0].length;
            const end = h + 1 < headers.length ? headers[h + 1].index : codeBlock.length;
            const stageBody = codeBlock.slice(start, end).trim();
            if (stageBody) stageChunks.push({ label, body: stageBody });
          }
        } else {
          stageChunks.push({ label: '', body: codeBlock });
        }

        for (const chunk of stageChunks) {
          const isNonMjModel = /nano\s*banana|flux|seedance|sora|kling|runway|gemini|gpt|chatgpt/i.test(`${chunk.label} ${chunk.body}`);
          if (isNonMjModel) {
            refIdx += 1;
            const refId = `seo-ref-${String(refIdx).padStart(2, '0')}`;
            cards.push({
              id: refId,
              title: `跨模型后处理参考（${chunk.label || heading}）`,
              title_zh: `跨模型后处理参考（${chunk.label || heading}）`,
              type: 'prompt',
              text: chunk.body,
              params: '',
              model_version: 'unknown',
              prompt_provenance: 'reference_doc',
              tags_zh: ['跨模型后处理', '参考提示词', '人像'],
              tags_en: ['nano-banana', 'post-processing', 'cross-model', 'reference'],
              use_cases: ['跨模型换脸/扩图后处理参考'],
              source: makeSource(source, sha, path),
              preview: null,
              preview_note: null,
              verified_at: verifiedAt,
            });
            continue;
          }

          mjIdx += 1;
          const { body, params } = extractParamsFromPrompt(chunk.body.replace(/\r?\n+/g, ' ').trim());
          const id = `seo-v9-${String(mjIdx).padStart(2, '0')}`;
          const ver = detectModelVersion(`${chunk.label} ${chunk.body}`, 'v9');
          cards.push({
            id,
            title: `V9 英伦艺术摄影：${heading}`,
            title_zh: `V9 英伦艺术摄影：${heading}`,
            type: 'prompt',
            text: body,
            params: params || '--v 9',
            model_version: ver,
            prompt_provenance: 'verbatim',
            tags_zh: ['V9原生', '艺术摄影', '人像', '胶片感'],
            tags_en: ['v9', 'editorial', 'art-photography', 'portrait', 'exp'],
            use_cases: ['商业/艺术摄影'],
            source: makeSource(source, sha, path),
            preview: null,
            preview_note: imgUrls.length ? 'V9 样图' : null,
            verified_at: verifiedAt,
          });
          imgUrls.forEach((imgUrl, uIdx) => {
            mediaQueue.push({
              source_id: source.id,
              source_sha: sha,
              card_id: id,
              bucket: 'styles',
              filename: uIdx === 0 ? `${id}.jpg` : `${id}-${uIdx + 1}.jpg`,
              image_index: uIdx,
              source_url: imgUrl,
              priority: 960 - mjIdx - uIdx * 0.1,
              note: 'V9 样图',
            });
          });
        }
      }
    }
  }
  return { cards, lexicon: [], mediaQueue };
}

async function parseDaiyixiang(source, sha, verifiedAt, manifest, { ghEnv = process.env } = {}) {
  const raw = curlText(githubRawUrl(source.repo, sha, 'data/works.json'), { manifest, sourceId: source.id });
  const data = JSON.parse(raw);
  const arr = Array.isArray(data) ? data : (data.works || data.items || []);
  const tree = getRepoTree(source.repo, sha, { ghEnv });
  const thumbs = new Map();
  for (const p of tree) {
    if (p.startsWith('docs/thumbs/')) {
      const base = p.split('/').pop().replace(/\.[^.]+$/, '');
      thumbs.set(base, p);
      thumbs.set(base.replace(/^img-/, ''), p);
    }
  }

  const cards = [];
  const mediaQueue = [];
  for (const w of arr) {
    const modelStr = String(w.model || '');
    if (!/midjourney/i.test(modelStr)) continue;
    const id = `dyx-${w.id}`;
    const allTagZh = Object.values(w.tags || {}).flat().filter(Boolean);
    const thumbPath = thumbs.get(String(w.id)) || null;
    const isImageMedium = w.medium === 'image' || String(w.id).startsWith('img-');
    const promptStr = String(w.prompt || '').trim();

    if (isImageMedium) {
      // Static Midjourney image work (NOT a video prompt! #15)
      const { body, params } = extractParamsFromPrompt(promptStr || w.desc_en || w.desc || w.title || '');
      const hasSrefOnly = /--sref\b/i.test(params) && (!body || body.length < 25);
      const detectedVer = detectModelVersion(`${modelStr} ${promptStr}`, 'unknown');
      cards.push({
        id,
        title: w.title_en || w.title || w.id,
        title_zh: w.title || w.title_en || w.id,
        type: hasSrefOnly ? 'sref' : 'prompt',
        text: body || w.desc || w.title || '',
        params,
        model_version: detectedVer,
        prompt_provenance: promptStr ? 'verbatim' : 'reference_doc',
        tags_zh: uniq(['MJ作品参考', ...allTagZh]),
        tags_en: uniq(['midjourney', w.orientation || 'image']),
        use_cases: uniq(Array.isArray(w.tags?.['用途']) && w.tags['用途'].length ? w.tags['用途'] : ['MJ 视觉参考']),
        source: makeSource(source, sha, 'data/works.json', w.url || null),
        preview: null,
        preview_note: thumbPath ? 'MJ 作品封面' : null,
        verified_at: verifiedAt,
        likes: w.likes || 0,
      });
      if (thumbPath) {
        mediaQueue.push({
          source_id: source.id,
          source_sha: sha,
          card_id: id,
          bucket: 'styles',
          filename: `${id}.jpg`,
          image_index: 0,
          source_url: githubRawUrl(source.repo, sha, thumbPath),
          priority: 860 + Math.min(40, Math.floor((w.likes || 0) / 1000)),
          note: 'MJ 作品封面',
        });
      }
      continue;
    }

    // Actual video work (#15 & #16: split cross-model vs pure MJ Video V1, keep video_prompt Video-V1-valid)
    const isCrossModel = /seedance|kling|higgsfield|minimax|wan\s*2|veo|runway|sora|pika/i.test(modelStr);
    const useCases = Array.isArray(w.tags?.['用途']) && w.tags['用途'].length
      ? w.tags['用途']
      : [isCrossModel ? 'MJ首帧+跨模型视频参考' : 'MJ 视频参考'];
    const cleanVid = promptStr ? sanitizeVideoPrompt(promptStr) : { body: '', params: '', strippedImageParams: '' };
    const startFramePrompt = cleanVid.strippedImageParams ? promptStr : undefined;

    cards.push({
      id,
      title: w.title_en || w.title || w.id,
      title_zh: w.title || w.title_en || w.id,
      type: 'video_prompt',
      text: cleanVid.body || w.desc || w.title || '',
      params: cleanVid.params,
      ...(startFramePrompt ? { start_frame_prompt: startFramePrompt } : {}),
      model_version: isCrossModel ? 'unknown' : 'video-v1',
      prompt_provenance: promptStr ? 'verbatim' : 'reference_doc',
      tags_zh: uniq(['视频', isCrossModel ? '跨模型参考' : 'Video V1', ...allTagZh]),
      tags_en: uniq(['video', isCrossModel ? 'cross-model' : 'midjourney-video', w.orientation || 'video']),
      use_cases: uniq(useCases),
      source: makeSource(source, sha, 'data/works.json', w.url || null),
      preview: null,
      preview_note: thumbPath ? (isCrossModel ? `跨模型视频封面（${modelStr}）` : 'MJ 视频封面') : null,
      verified_at: verifiedAt,
      likes: w.likes || 0,
    });

    if (thumbPath) {
      mediaQueue.push({
        source_id: source.id,
        source_sha: sha,
        card_id: id,
        bucket: 'frames',
        filename: `${id}.jpg`,
        image_index: 0,
        source_url: githubRawUrl(source.repo, sha, thumbPath),
        priority: 900 + Math.min(99, Math.floor((w.likes || 0) / 1000)),
        note: isCrossModel ? `跨模型视频封面（${modelStr}）` : 'MJ 视频封面',
      });
    }
  }
  return { cards, lexicon: [], mediaQueue };
}

async function parseRockbenben(source, sha, verifiedAt, manifest) {
  // Read BOTH prompt-zh.json AND prompt-en.json (#17)
  const rawZh = curlText(githubRawUrl(source.repo, sha, 'src/app/data/prompt/prompt-zh.json'), { manifest, sourceId: source.id });
  const rawEn = curlText(githubRawUrl(source.repo, sha, 'src/app/data/prompt/prompt-en.json'), { manifest, sourceId: source.id });
  const arrZh = JSON.parse(rawZh);
  const arrEn = JSON.parse(rawEn);
  const enByDisplay = new Map();
  for (const it of arrEn) {
    if (it?.displayName && !enByDisplay.has(it.displayName)) {
      enByDisplay.set(it.displayName, it);
    }
  }
  const lexicon = [];
  for (let i = 0; i < arrZh.length; i++) {
    const it = arrZh[i];
    const enMatch = arrEn[i]?.displayName === it.displayName ? arrEn[i] : enByDisplay.get(it.displayName);
    const catZh = [it.object, it.attribute].filter(Boolean).join(' / ');
    const catEn = enMatch ? [enMatch.object, enMatch.attribute].filter(Boolean).join(' / ') : '';
    lexicon.push({
      id: `rb-${String(i + 1).padStart(5, '0')}`,
      term_zh: it.langName || '',
      term_en: it.displayName || enMatch?.langName || '',
      category: catZh,
      ...(catEn ? { category_en: catEn } : {}),
      description: [it.description, enMatch?.description].filter(Boolean).join(' | ') || undefined,
      tags_zh: uniq([it.object, it.attribute]),
      tags_en: uniq([it.displayName, enMatch?.object, enMatch?.attribute]),
      source: makeSource(
        source,
        sha,
        'src/app/data/prompt/prompt-zh.json',
        null,
        enMatch ? ['src/app/data/prompt/prompt-en.json'] : [],
      ),
      verified_at: verifiedAt,
    });
  }
  return { cards: [], lexicon, mediaQueue: [] };
}

async function parseVigozhao(source, sha, verifiedAt, manifest) {
  // Read BOTH data/catalog.json AND site/styles-detail.json (#17)
  const rawCat = curlText(githubRawUrl(source.repo, sha, 'data/catalog.json'), { manifest, sourceId: source.id });
  const rawDetail = curlText(githubRawUrl(source.repo, sha, 'site/styles-detail.json'), { manifest, sourceId: source.id });
  const catalog = JSON.parse(rawCat);
  const detail = JSON.parse(rawDetail);
  const detailStyles = detail.styles || {};
  const zhTerms = detail.zhTerms || {};
  const styles = catalog.styles || [];
  const lexicon = [];

  for (const s of styles) {
    const d = detailStyles[s.slug] || {};
    const zh = s.summary_i18n?.['zh-CN'] || '';
    const anchors = Array.isArray(d.anchors) ? d.anchors : [];
    const variables = Array.isArray(d.variables) ? d.variables : [];
    const aspectRatios = Array.isArray(d.aspectRatios) ? d.aspectRatios : [];
    const similar = Array.isArray(d.similar) ? d.similar : [];
    const descParts = [
      zh || d.summary || s.summary || '',
      anchors.length ? `锚点: ${anchors.slice(0, 3).join(' ')}` : '',
      variables.length ? `变量: ${variables.join(', ')}` : '',
      aspectRatios.length ? `画幅: ${aspectRatios.join('/')}` : '',
    ].filter(Boolean);

    lexicon.push({
      id: `vigo-${s.slug}`,
      term_zh: zh.slice(0, 60) || s.slug,
      term_en: s.slug.replace(/-/g, ' '),
      category: '视觉风格词典',
      description: descParts.join('；'),
      anchors,
      variables,
      aspect_ratios: aspectRatios,
      similar_styles: similar,
      tags_zh: uniq(['视觉风格', ...(s.tags_zh || [])]),
      tags_en: uniq([s.slug, ...(s.tags || []), ...variables.map((v) => v.toLowerCase()), ...similar]),
      source: makeSource(
        source,
        sha,
        'data/catalog.json',
        null,
        detailStyles[s.slug] ? ['site/styles-detail.json'] : [],
      ),
      verified_at: verifiedAt,
    });
  }

  // Import zhTerms bilingual visual lookup map from site/styles-detail.json
  let termIdx = 0;
  for (const [zhKey, enList] of Object.entries(zhTerms)) {
    termIdx += 1;
    const enTerms = Array.isArray(enList) ? enList : [String(enList)];
    lexicon.push({
      id: `vigo-zhterm-${String(termIdx).padStart(3, '0')}`,
      term_zh: zhKey,
      term_en: enTerms.join(', '),
      category: '视觉词中英映射',
      description: `VigoZhao zhTerms 映射：${zhKey} → ${enTerms.join(' / ')}`,
      tags_zh: uniq(['视觉风格', '中英映射', zhKey]),
      tags_en: uniq(enTerms),
      source: makeSource(source, sha, 'site/styles-detail.json'),
      verified_at: verifiedAt,
    });
  }
  return { cards: [], lexicon, mediaQueue: [] };
}

async function parseSpecCrosscheck(source, sha, verifiedAt, manifest, { ghEnv = process.env } = {}) {
  const tree = getRepoTree(source.repo, sha, { ghEnv });
  const mdFiles = tree.filter((p) => p.endsWith('.md')).sort();
  const cards = [];
  for (const p of mdFiles.slice(0, 12)) {
    const md = curlText(githubRawUrl(source.repo, sha, p), { manifest, sourceId: source.id });
    const title = (md.match(/^#\s+(.+)/m)?.[1] || p).trim();
    const isSeedance = /seedance/i.test(p);
    const isOtherModel = /seedance|veo|kling|nano-banana|flux|sora|runway/i.test(p);
    const isMjDoc = /midjourney|parameter|prompt|style|v9|niji/i.test(p) && !isOtherModel;
    const summary = md.replace(/^#.*$/gm, '').replace(/```[\s\S]*?```/g, '').replace(/\s+/g, ' ').trim().slice(0, 260);

    // Do NOT label cross-model docs (Seedance/Veo/Kling) as video-v1, and mark ALL spec-crosscheck as reference_doc (#16)
    const modelVer = isOtherModel
      ? 'unknown'
      : (isMjDoc ? detectModelVersion(md, 'unknown') : 'unknown');

    cards.push({
      id: `${source.id}-${p.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase()}`,
      title,
      type: 'prompt',
      text: summary || title,
      params: '',
      model_version: modelVer,
      prompt_provenance: 'reference_doc',
      tags_zh: uniq(['规范对照', isSeedance ? 'Seedance路线' : (isOtherModel ? '跨模型参考' : '规范文档')]),
      tags_en: uniq(['spec-crosscheck', isSeedance ? 'seedance' : (isOtherModel ? 'cross-model' : 'midjourney')]),
      use_cases: [isSeedance ? 'MJ首帧+Mivo Seedance视频' : (isOtherModel ? '跨模型参考' : '官方规范对照')],
      source: makeSource(source, sha, p),
      preview: null,
      preview_note: null,
      verified_at: verifiedAt,
    });
  }
  return { cards, lexicon: [], mediaQueue: [] };
}

export async function parseJokerfree(source, sha, verifiedAt, manifest, { rawJson = null } = {}) {
  const raw = rawJson !== null
    ? (typeof rawJson === 'string' ? rawJson : JSON.stringify(rawJson))
    : curlText(githubRawUrl(source.repo, sha, 'data/srefs.json'), { manifest, sourceId: source.id });
  const data = JSON.parse(raw);
  const catZhMap = data.meta?.category_zh || {};
  const allowedSources = new Set(['sref-midjourney', 'srefhunt']);
  const filtered = (data.items || []).filter((it) => {
    if (!Array.isArray(it.sources)) return false;
    if (it.sources.some((s) => allowedSources.has(s))) return true;
    return it.sources.includes('midlibrary') && String(it.version || '').trim() === '8.2';
  });

  // Deduplicate by code first, then rank non-8.2 and 8.2 entries with separate preview quotas
  const deduped = [];
  const seenPre = new Set();
  for (const it of filtered) {
    const code = String(it.code || '').trim();
    if (!code || seenPre.has(code)) continue;
    seenPre.add(code);
    deduped.push(it);
  }

  const hasValidThumb = (it) => Boolean(it.thumb && /^assets\//.test(it.thumb));
  const quotaNon82 = Number.isInteger(source.preview_quota) ? source.preview_quota : 1500;
  const quotaV82 = Number.isInteger(source.preview_quota_v82) ? source.preview_quota_v82 : 0;

  const rankedNon82 = deduped
    .filter((it) => String(it.version || '').trim() !== '8.2' && hasValidThumb(it))
    .sort((a, b) => (b.favs || 0) - (a.favs || 0) || (b.likes || 0) - (a.likes || 0));
  const rankedV82 = deduped
    .filter((it) => String(it.version || '').trim() === '8.2' && hasValidThumb(it))
    .sort((a, b) => (b.pick === true ? 1 : 0) - (a.pick === true ? 1 : 0));

  const topCodes = new Set([
    ...rankedNon82.slice(0, quotaNon82).map((it) => String(it.code).trim()),
    ...rankedV82.slice(0, quotaV82).map((it) => String(it.code).trim()),
  ]);

  const cards = [];
  const mediaQueue = [];

  for (const it of deduped) {
    const code = String(it.code || '').trim();
    const id = `jf-sref-${code}`;
    const catZh = catZhMap[it.category] || '';
    const zhTokens = String(it.zh || '').split(/\s+/).filter(Boolean);
    const tagsZh = uniq([catZh, ...(it.tags || []), ...zhTokens]);
    const tagsEn = uniq([it.category, ...(it.keywords || [])]);
    const srefVer = String(it.version || '').trim() || null;
    const modelVer = srefVer === '8.2'
      ? 'v8'
      : (srefVer && srefVer.startsWith('7') ? 'v7' : 'unknown');
    const previewNote = srefVer === '8.2'
      ? 'V8.2 样图'
      : (srefVer === '4' ? '旧版码样图（sv4，MJ 8.2 不可复现）' : '版本未知样图');
    const { body, params } = extractParamsFromPrompt(it.prompt || `--sref ${code}`);

    cards.push({
      id,
      title: it.title || `SREF ${code}`,
      type: 'sref',
      text: body || `${it.title || 'style'} (${tagsEn.slice(0, 6).join(', ')})`,
      params: params || `--sref ${code}`,
      model_version: modelVer,
      sref_version: srefVer,
      prompt_provenance: 'verbatim',
      tags_zh: tagsZh,
      tags_en: tagsEn,
      use_cases: uniq([catZh || it.category || '风格码']),
      source: makeSource(source, sha, 'data/srefs.json', it.source_url || null),
      preview: null,
      preview_note: topCodes.has(code) ? previewNote : null,
      verified_at: verifiedAt,
      favs: it.favs || 0,
      likes: it.likes || 0,
    });

    if (topCodes.has(code)) {
      mediaQueue.push({
        source_id: source.id,
        source_sha: sha,
        card_id: id,
        bucket: 'styles',
        filename: `${id}.jpg`,
        image_index: 0,
        source_url: githubRawUrl(source.repo, sha, it.thumb),
        priority: srefVer === '8.2'
          ? (it.pick === true ? 950 : 900)
          : 500 + Math.min(400, Math.floor((it.favs || 0) / 50)),
        note: previewNote,
      });
    }
  }
  return { cards, lexicon: [], mediaQueue };
}

async function parseBloginya(source, sha, verifiedAt, manifest) {
  const raw = curlText(githubRawUrl(source.repo, sha, 'data.js'), { manifest, sourceId: source.id });
  const eqIdx = raw.indexOf('=');
  if (eqIdx < 0) throw new Error('Bloginya data.js 格式变化，找不到赋值符');
  let jsonStr = raw.slice(eqIdx + 1).trim();
  if (jsonStr.endsWith(';')) jsonStr = jsonStr.slice(0, -1).trim();
  const data = JSON.parse(jsonStr);
  const cards = [];
  const seen = new Set();

  const allBloginya = [
    ...(data.styles || []),
    ...(data.profiles || []),
    ...(data.combos || []),
  ];
  for (const s of allBloginya) {
    const kind = s.kind === 'profile' ? 'profile' : (s.kind === 'combo' ? 'combo' : 'sref');
    const rawCode = String(s.code || s.id || '').trim();
    if (!rawCode) continue;
    const slug = rawCode.replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 48);
    let id = `blg-${kind}-${slug}`;
    if (seen.has(id)) id = `${id}-${seen.size}`;
    seen.add(id);

    let params = '';
    if (kind === 'profile') params = `--p ${rawCode}`;
    else if (kind === 'combo') {
      const parts = [];
      if (Array.isArray(s.srefs) && s.srefs.length) parts.push(`--sref ${s.srefs.join(' ')}`);
      if (Array.isArray(s.profiles) && s.profiles.length) parts.push(s.profiles.map((p) => `--p ${p}`).join(' '));
      params = parts.length ? parts.join(' ') : (rawCode.startsWith('--') ? rawCode : `--sref ${rawCode}`);
    } else {
      params = `--sref ${rawCode}`;
    }

    const jobUrl = Array.isArray(s.ex) && s.ex[0] ? buildMjJobUrlFromEx(s.ex[0]) : null;
    const tagsEn = uniq(s.tags || []);

    cards.push({
      id,
      title: s.name || rawCode,
      type: kind,
      text: `${s.name || rawCode} — ${tagsEn.join(', ')}`.trim(),
      params,
      model_version: 'v8',
      prompt_provenance: 'verbatim',
      tags_zh: [],
      tags_en: tagsEn,
      use_cases: uniq(tagsEn.slice(0, 3)),
      source: makeSource(source, sha, 'data.js'),
      preview: null,
      preview_note: null,
      mj_job_url: jobUrl,
      verified_at: verifiedAt,
    });
  }
  return { cards, lexicon: [], mediaQueue: [] };
}

async function parseRareStyle(source, sha, verifiedAt, manifest) {
  const raw = curlText(githubRawUrl(source.repo, sha, 'style_library.json'), { manifest, sourceId: source.id });
  const data = JSON.parse(raw);
  const lexicon = [];
  const cards = [];

  for (const s of data.styles || []) {
    lexicon.push({
      id: `rare-${s.style_id}`,
      term_zh: s['中文风格名'] || '',
      term_en: s['English prompt tokens'] || '',
      category: s['类别'] || '冷门风格',
      description: [
        s['视觉DNA / 关键词'] ? `DNA: ${s['视觉DNA / 关键词']}` : '',
        s['材质/色彩/光线'] ? `质感: ${s['材质/色彩/光线']}` : '',
        s['建议强度'] ? `建议强度: ${s['建议强度']}` : '',
        s['容易翻车'] ? `避坑: ${s['容易翻车']}` : '',
        s['补救提示'] ? `补救: ${s['补救提示']}` : '',
      ].filter(Boolean).join('；'),
      tags_zh: uniq([s['类别'], s['组合角色'], ...(String(s['适合主体'] || '').split(/[、,，]/))]),
      tags_en: uniq(String(s['English prompt tokens'] || '').split(',').map((x) => x.trim())),
      source: makeSource(source, sha, 'style_library.json'),
      verified_at: verifiedAt,
    });
  }

  // Import 7 combo_grammar rules (#17)
  for (const [i, g] of (data.combo_grammar || []).entries()) {
    const layer = g.layer || `组合语法 #${i + 1}`;
    const desc = [
      g.pick_count ? `建议选数：${g.pick_count}` : '',
      g.role ? `作用：${g.role}` : '',
      g.candidate_categories ? `候选类别：${g.candidate_categories}` : '',
      g.rules ? `规则：${g.rules}` : '',
    ].filter(Boolean).join('；');
    cards.push({
      id: `rare-grammar-${String(i + 1).padStart(2, '0')}`,
      title: `组合语法：${layer}`,
      title_zh: `组合语法：${layer}`,
      type: 'combo',
      text: desc || JSON.stringify(g),
      params: '',
      model_version: 'unknown',
      prompt_provenance: 'verbatim',
      tags_zh: uniq(['冷门风格', '组合语法', '风格混搭', layer]),
      tags_en: ['rare-style', 'combo-grammar'],
      use_cases: ['中文风格混搭语法'],
      source: makeSource(source, sha, 'style_library.json'),
      preview: null,
      preview_note: null,
      verified_at: verifiedAt,
    });
  }

  // Import 7 prompt_templates (#17)
  for (const [i, tpl] of (data.prompt_templates || []).entries()) {
    const name = tpl.name || `混搭模板 #${i + 1}`;
    const useCase = tpl.use_case || '中文风格混搭';
    const templateStr = tpl.template || JSON.stringify(tpl);
    cards.push({
      id: `rare-tpl-${String(i + 1).padStart(2, '0')}`,
      title: `混搭模板：${name}`,
      title_zh: `混搭模板：${name}`,
      type: 'combo',
      text: templateStr,
      params: '',
      model_version: 'unknown',
      prompt_provenance: 'verbatim',
      tags_zh: uniq(['冷门风格', '混搭模板', '风格混搭', name, useCase]),
      tags_en: ['rare-style', 'prompt-template'],
      use_cases: uniq([useCase, '中文风格混搭模板']),
      source: makeSource(source, sha, 'style_library.json'),
      preview: null,
      preview_note: null,
      verified_at: verifiedAt,
    });
  }

  // Import 24 example_prompts
  for (const [i, ex] of (data.example_prompts || []).entries()) {
    const prompt = typeof ex === 'string' ? ex : (ex.prompt || ex.en || ex.example || JSON.stringify(ex));
    const title = typeof ex === 'object' ? (ex.title || ex.name || ex['主题'] || `冷门混搭示例 #${i + 1}`) : `冷门混搭示例 #${i + 1}`;
    const { body, params } = extractParamsFromPrompt(prompt);
    cards.push({
      id: `rare-ex-${String(i + 1).padStart(2, '0')}`,
      title,
      title_zh: title,
      type: 'combo',
      text: body,
      params,
      model_version: detectModelVersion(prompt, 'unknown'),
      prompt_provenance: 'verbatim',
      tags_zh: ['冷门风格', '风格混搭'],
      tags_en: ['rare-style', 'combo'],
      use_cases: ['中文风格混搭'],
      source: makeSource(source, sha, 'style_library.json'),
      preview: null,
      preview_note: null,
      verified_at: verifiedAt,
    });
  }
  return { cards, lexicon, mediaQueue: [] };
}

async function parseObserverfriendly(source, sha, verifiedAt, manifest) {
  const raw = curlText(githubRawUrl(source.repo, sha, 'data/keywords.json'), { manifest, sourceId: source.id });
  const arr = JSON.parse(raw);
  const lexicon = [];
  for (let i = 0; i < arr.length; i++) {
    const it = arr[i];
    lexicon.push({
      id: `obs-${String(i + 1).padStart(5, '0')}`,
      term_zh: '',
      term_en: it.keyword || '',
      category: [it.category, it.section].filter(Boolean).join(' / '),
      tags_zh: [],
      tags_en: uniq([it.category, it.section, it.keyword]),
      source: makeSource(source, sha, 'data/keywords.json'),
      verified_at: verifiedAt,
    });
  }
  return { cards: [], lexicon, mediaQueue: [] };
}

function isNonPromptVideoSnippet(rawText, lang = '') {
  const trimmed = String(rawText || '').trim();
  const l = String(lang || '').trim().toLowerCase();
  if (!trimmed || trimmed.length < 12) return true;
  if (/^(?:bash|sh|shell|zsh|json|yaml|yml|js|javascript|ts|typescript|python|py)$/i.test(l)) return true;
  // Pure comment lines (e.g. "# Low motion (default, subtle)")
  if (/^(?:#|\/\/|<!--)/.test(trimmed)) return true;
  // CLI commands (ffprobe / ffmpeg / curl / git / npm / python)
  if (/(?:^|\n)\s*(?:ffprobe|ffmpeg|curl|git|npm|node|python3?)\s+-/i.test(trimmed)) return true;
  // Cost/time formulas or handoff protocol templates
  if (/^[a-z_][a-z0-9_]*\s*=/i.test(trimmed)) return true;
  if (/^MIDJOURNEY VIDEO HANDOFF\b|Handoff revision:/i.test(trimmed)) return true;
  return false;
}

async function parseCalesthio(source, sha, verifiedAt, manifest) {
  const cards = [];
  for (const p of source.include) {
    const md = curlText(githubRawUrl(source.repo, sha, p), { manifest, sourceId: source.id });
    const sections = md.split(/^##\s+/m).slice(1);
    let idx = 0;
    for (const sec of sections) {
      const heading = sec.split(/\r?\n/)[0].trim();
      const blocks = [...sec.matchAll(/```([^\n]*)\r?\n([\s\S]*?)\r?\n```/g)];
      for (const b of blocks) {
        const lang = (b[1] || '').trim();
        const txt = b[2].trim();
        if (txt.length < 15 || isNonPromptVideoSnippet(txt, lang)) continue;
        idx += 1;
        const clean = sanitizeVideoPrompt(txt);
        const slug = p.endsWith('EVAL.md') ? 'eval' : 'skill';
        cards.push({
          id: `cal-${slug}-${String(idx).padStart(2, '0')}`,
          title: `Video V1 (${slug}): ${heading}`,
          type: 'video_prompt',
          text: clean.body.slice(0, 600),
          params: clean.params,
          ...(clean.strippedImageParams ? { start_frame_prompt: txt.slice(0, 600) } : {}),
          model_version: 'video-v1',
          prompt_provenance: 'verbatim',
          tags_zh: ['视频', 'Video V1', '运镜'],
          tags_en: ['video-v1', 'motion', 'midjourney-video'],
          use_cases: ['MJ 视频提示词'],
          source: makeSource(source, sha, p),
          preview: null,
          preview_note: null,
          verified_at: verifiedAt,
        });
      }
    }
  }
  return { cards, lexicon: [], mediaQueue: [] };
}

async function parseJawhnycooke(source, sha, verifiedAt, manifest) {
  const cards = [];
  const seen = new Set();

  // 1. sref-library.md
  const srefPath = 'plugins/anime-mj/docs/sref-library.md';
  const srefMd = curlText(githubRawUrl(source.repo, sha, srefPath), { manifest, sourceId: source.id });
  for (const line of srefMd.split(/\r?\n/)) {
    const m = line.match(/`?(\d{6,12})`?\s*\|\s*([^|]+)(?:\|\s*([^|]+))?/);
    if (!m) continue;
    const code = m[1];
    if (seen.has(code)) continue;
    seen.add(code);
    const name = m[2].trim();
    const desc = (m[3] || name).trim();
    cards.push({
      id: `jawhny-sref-${code}`,
      title: name,
      type: 'sref',
      text: `${name}: ${desc}`,
      params: `--sref ${code} --niji 8`,
      model_version: 'niji8',
      prompt_provenance: 'verbatim',
      tags_zh: ['动漫', '二次元', 'Niji'],
      tags_en: ['anime', 'niji', 'sref'],
      use_cases: ['动漫风格码'],
      source: makeSource(source, sha, srefPath),
      preview: null,
      preview_note: null,
      verified_at: verifiedAt,
    });
  }

  // 2. video-animation.md — cleanly split image-only character prompts vs Video V1 motion prompts (#15)
  const vidPath = 'plugins/anime-mj/docs/video-animation.md';
  const vidMd = curlText(githubRawUrl(source.repo, sha, vidPath), { manifest, sourceId: source.id });
  const sections = vidMd.split(/^###?\s+/m).slice(1);
  let vIdx = 0;
  for (const sec of sections) {
    const heading = sec.split(/\r?\n/)[0].trim();
    const codeMatch = sec.match(/```[^\n]*\r?\n([\s\S]*?)\r?\n```/);
    if (!codeMatch) continue;
    const rawBlock = codeMatch[1].trim();
    if (!/--motion|--loop|--raw|--bs|camera|dolly|pan|anime/i.test(rawBlock)) continue;

    // If block contains only image-generation flags (e.g. --niji 6 --ar 16:9 --cref) and no video flags, store as image start-frame prompt
    const hasVideoFlag = /--motion\b|--loop\b|--bs\b|--end\b|--video\b/i.test(rawBlock);
    const hasImageOnlyFlag = /--niji\b|--ar\b|--cref\b|--cw\b|--v\b/i.test(rawBlock);
    if (hasImageOnlyFlag && !hasVideoFlag) {
      vIdx += 1;
      const { body, params } = extractParamsFromPrompt(rawBlock.replace(/\r?\n+/g, ' '));
      cards.push({
        id: `jawhny-vid-ref-${String(vIdx).padStart(2, '0')}`,
        title: `动漫首帧/角色设定参考：${heading}`,
        type: 'prompt',
        text: body.slice(0, 500),
        params,
        model_version: detectModelVersion(rawBlock, 'unknown'),
        prompt_provenance: 'reference_doc',
        tags_zh: ['动漫', '首帧参考', '角色设定'],
        tags_en: ['anime', 'start-frame', 'reference'],
        use_cases: ['动漫视频首帧参考'],
        source: makeSource(source, sha, vidPath),
        preview: null,
        preview_note: null,
        verified_at: verifiedAt,
      });
      continue;
    }

    // Split multi-example blocks line-by-line when each line is a separate motion command, filtering comment lines (#15)
    const lines = rawBlock
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !/^(?:#|\/\/)/.test(l));
    const multiMotionLines = lines.length > 1 && lines.filter((l) => /--motion\b/i.test(l)).length >= 2;
    const itemsToEmit = multiMotionLines ? lines : [lines.join('\n').trim()];

    for (const itemText of itemsToEmit) {
      if (isNonPromptVideoSnippet(itemText)) continue;
      vIdx += 1;
      const clean = sanitizeVideoPrompt(itemText);
      if (!clean.body || isNonPromptVideoSnippet(clean.body)) continue;
      cards.push({
        id: `jawhny-vid-${String(vIdx).padStart(2, '0')}`,
        title: `动漫动效：${heading}`,
        type: 'video_prompt',
        text: clean.body.slice(0, 500),
        params: clean.params,
        ...(clean.strippedImageParams ? { start_frame_prompt: itemText.slice(0, 500) } : {}),
        model_version: 'video-v1',
        prompt_provenance: 'verbatim',
        tags_zh: ['动漫', '视频', '动效', '运镜'],
        tags_en: ['anime', 'video', 'motion', 'animation'],
        use_cases: ['动漫视频动效'],
        source: makeSource(source, sha, vidPath),
        preview: null,
        preview_note: null,
        verified_at: verifiedAt,
      });
    }
  }
  return { cards, lexicon: [], mediaQueue: [] };
}

async function parseSplitSecond(source, sha, verifiedAt, manifest) {
  const mdPath = 'midjourney_video_prompts.md';
  const md = curlText(githubRawUrl(source.repo, sha, mdPath), { manifest, sourceId: source.id });
  const videos = ['dispatch', 'escalation', 'immediate', 'secure'];
  const cards = [];
  const mediaQueue = [];

  for (const name of videos) {
    const id = `split-${name}`;
    const re = new RegExp(`##[^\\n]*${name}[\\s\\S]*?(?=\\n##\\s|$)`, 'i');
    const sec = md.match(re)?.[0] || '';
    const blocks = [...sec.matchAll(/```[^\n]*\r?\n([\s\S]*?)\r?\n```/g)].map((m) => m[1].trim());
    // Block 0 = Image prompt (start frame), Block 1 = Motion prompt (Video V1) (#15)
    const startFramePrompt = blocks[0] ? blocks[0].replace(/\s+/g, ' ').trim() : '';
    let rawMotion = blocks[1] || '';
    if (!rawMotion && blocks[2]) {
      const mMatch = blocks[2].match(/Motion:\s*([\s\S]+)$/i);
      rawMotion = mMatch ? mMatch[1].trim() : blocks[2];
    }
    const clean = sanitizeVideoPrompt(rawMotion || `Split Second scene: ${name} --motion low --raw`);
    const finalParams = clean.params || (/escalation|immediate/i.test(name) ? '--motion high --raw' : '--motion low --raw');

    cards.push({
      id,
      title: `Split Second — ${name}`,
      title_zh: `Split Second 场景：${name}`,
      type: 'video_prompt',
      text: clean.body,
      params: finalParams,
      ...(startFramePrompt ? { start_frame_prompt: startFramePrompt } : {}),
      model_version: 'video-v1',
      prompt_provenance: 'verbatim',
      tags_zh: ['视频', '三帧样图', '电影感', '运镜'],
      tags_en: ['video-v1', 'motion', 'cinematic', name],
      use_cases: ['电影镜头视频参考'],
      source: makeSource(source, sha, mdPath),
      preview: null,
      preview_note: '三帧横拼图（5%/50%/95%，MJ 生成属推断）',
      verified_at: verifiedAt,
    });
    mediaQueue.push({
      source_id: source.id,
      source_sha: sha,
      card_id: id,
      bucket: 'frames',
      kind: 'video-3frame',
      filename: `${id}.jpg`,
      image_index: 0,
      source_url: githubRawUrl(source.repo, sha, `assets/${name}.mp4`),
      priority: 1000,
      note: '三帧横拼图（5%/50%/95%，MJ 生成属推断）',
    });
  }
  return { cards, lexicon: [], mediaQueue };
}

async function parseShanyuKeyframe(source, sha, verifiedAt, manifest) {
  const path = source.include[0];
  const md = curlText(githubRawUrl(source.repo, sha, path), { manifest, sourceId: source.id });
  const sections = md.split(/^##\s+/m).slice(1);
  const cards = [];
  let idx = 0;

  for (const sec of sections) {
    const heading = sec.split(/\r?\n/)[0].trim();
    if (!/^\d+/.test(heading)) continue;
    const nlBlock = sec.match(/###\s*自然语言[\s\S]*?```[^\n]*\r?\n([\s\S]*?)\r?\n```/)?.[1]?.trim()
      || sec.match(/```[^\n]*\r?\n([\s\S]*?)\r?\n```/)?.[1]?.trim();
    if (!nlBlock) continue;
    idx += 1;
    const cleanHeading = heading.replace(/^\d+\.\s*/, '');
    cards.push({
      id: `shanyu-kf-${String(idx).padStart(2, '0')}`,
      title: cleanHeading,
      title_zh: cleanHeading,
      type: 'keyframe',
      text: nlBlock,
      params: '--end <end_frame_url> --motion low',
      model_version: 'video-v1',
      prompt_provenance: 'verbatim',
      tags_zh: uniq(['转场', '首尾帧', '关键帧', cleanHeading]),
      tags_en: ['keyframe', 'transition', 'first-last-frame', 'end-frame'],
      use_cases: ['MJ 视频 --end 首尾帧转场'],
      source: makeSource(source, sha, path),
      preview: null,
      preview_note: null,
      verified_at: verifiedAt,
    });
  }
  return { cards, lexicon: [], mediaQueue: [] };
}

async function parseSuperduperai(source, sha, verifiedAt, manifest) {
  const path = source.include[0];
  const md = curlText(githubRawUrl(source.repo, sha, path), { manifest, sourceId: source.id });
  const cards = [];
  let idx = 0;
  for (const m of md.matchAll(/```([^\n]*)\r?\n([\s\S]*?)\r?\n```/g)) {
    const lang = (m[1] || '').trim();
    const txt = m[2].trim();
    if (txt.length < 20 || txt.length > 800 || isNonPromptVideoSnippet(txt, lang)) continue;
    idx += 1;
    const clean = sanitizeVideoPrompt(txt);
    cards.push({
      id: `superduper-v1-${String(idx).padStart(2, '0')}`,
      title: `Midjourney Video V1 Prompt #${idx}`,
      type: 'video_prompt',
      text: clean.body,
      params: clean.params,
      ...(clean.strippedImageParams ? { start_frame_prompt: `${clean.body} ${clean.strippedImageParams}`.trim() } : {}),
      model_version: 'video-v1',
      prompt_provenance: 'verbatim',
      tags_zh: ['视频', '运镜', 'Video V1'],
      tags_en: ['video-v1', 'motion', 'micro-cinema'],
      use_cases: ['MJ 视频提示词样例'],
      source: makeSource(source, sha, path),
      preview: null,
      preview_note: null,
      verified_at: verifiedAt,
    });
  }
  // Extract genuine quoted video prompts (e.g. `- **Key:** "... --video"`) — do NOT ingest prose tips or links (#15)
  const sections = md.split(/^###\s+/m).slice(1);
  for (const sec of sections) {
    const secTitle = sec.split(/\r?\n/)[0].trim();
    for (const m of sec.matchAll(/^[-*]\s+\*\*(?:Key|Prompt|Example)[:：]?\*\*[:\s]+"([^"\n]{20,400})"/gim)) {
      const rawPrompt = m[1].trim();
      if (isNonPromptVideoSnippet(rawPrompt)) continue;
      idx += 1;
      const clean = sanitizeVideoPrompt(rawPrompt);
      cards.push({
        id: `superduper-v1-${String(idx).padStart(2, '0')}`,
        title: `Video V1 案例：${secTitle}`,
        type: 'video_prompt',
        text: clean.body,
        params: clean.params,
        ...(clean.strippedImageParams ? { start_frame_prompt: `${clean.body} ${clean.strippedImageParams}`.trim() } : {}),
        model_version: 'video-v1',
        prompt_provenance: 'verbatim',
        tags_zh: ['视频', '运镜', 'Video V1'],
        tags_en: ['video-v1', 'motion', 'micro-cinema'],
        use_cases: ['MJ 视频提示词样例'],
        source: makeSource(source, sha, path),
        preview: null,
        preview_note: null,
        verified_at: verifiedAt,
      });
    }
  }
  return { cards, lexicon: [], mediaQueue: [] };
}

function indexPromptSections(md) {
  const sections = new Map();
  let blocks = [];
  let report;
  let fence;
  let body;
  function flush() {
    if (report && blocks.length) sections.set(report, blocks.join('\n\n'));
  }
  for (const line of md.split(/\r?\n/)) {
    if (fence) {
      if (line.trim() === fence) {
        if (body?.length) blocks.push(body.join('\n').trim());
        fence = null;
      } else body?.push(line);
      continue;
    }
    const start = line.match(/^\s*(`{3,})(.*)$/);
    if (start) {
      fence = start[1];
      body = start[2].trim() === 'text' ? [] : null;
    } else if (/^##\s+\d+\.\s/.test(line)) {
      flush();
      blocks = [];
      report = null;
    } else {
      report ??= line.match(/benchmarks\/reports\/([\w.-]+\.md)\)/)?.[1];
    }
  }
  flush();
  return sections;
}

export async function parseXAiPrompts(source, sha, verifiedAt, manifest, {
  ghEnv = process.env,
  read = (path) => {
    const file = ghApiJson('repos/' + source.repo + '/contents/' + path + '?ref=' + sha, { env: ghEnv });
    if (file.encoding !== 'base64' || !file.content) throw new Error('上游文件缺失或无法读取：' + path);
    return Buffer.from(file.content, 'base64').toString('utf8');
  },
} = {}) {
  const seen = JSON.parse(await read('state/seen.json'));
  const entries = new Map();
  for (const [key, status] of [['entries', null], ['rejectedEntries', 'rejected'], ['watchlistEntries', 'watchlist']]) {
    if (!Array.isArray(seen?.[key])) throw new Error('seen.json 缺少列表 ' + key);
    for (const item of seen[key]) {
      if (typeof item?.slug !== 'string' || !item.slug.trim() || !AI_PROMPT_CATEGORIES.includes(item.category)) {
        throw new Error('seen.json 条目缺少 slug 或分类无效');
      }
      const resolvedStatus = status ?? item.status;
      if (!AI_PROMPT_STATUSES.includes(resolvedStatus)) throw new Error('seen.json 条目状态无效：' + item.slug);
      const prev = entries.get(item.slug);
      const benchmark = status ? item : item.benchmark;
      const reportPath = benchmark?.reportPath;
      if (!/^benchmarks\/reports\/[\w.-]+\.md$/.test(reportPath) || !Number.isFinite(benchmark.delta)) {
        throw new Error('seen.json 实测数据无效：' + item.slug);
      }
      entries.set(item.slug, {
        id: source.id + '-' + item.slug, type: 'ai_prompt', title: item.title, category: item.category,
        status: resolvedStatus, text: null, benchmark: { delta: benchmark.delta },
        short_summary: benchmark.shortSummary ?? prev?.short_summary ?? benchmark.reason ?? null,
        source_url: item.sourceUrl ?? prev?.source_url ?? null,
        report_url: 'https://github.com/' + source.repo + '/blob/' + sha + '/' + reportPath,
      });
    }
  }
  if (!entries.size) throw new Error('seen.json 合并后为空');
  const aiPrompts = [...entries.values()];
  for (const category of AI_PROMPT_CATEGORIES) {
    const accepted = aiPrompts.filter((row) => row.category === category && row.status === 'accepted');
    if (!accepted.length) continue;
    const sections = indexPromptSections(await read('prompts/' + category + '.md'));
    for (const row of accepted) {
      row.text = sections.get(row.report_url.split('/').at(-1)) || null;
      if (!row.text) row.text_missing = true;
    }
  }
  return { cards: [], lexicon: [], mediaQueue: [], aiPrompts };
}

export const PARSERS = {
  'x-ai-prompts': parseXAiPrompts,
  'nereo-v9-prompts': parseNereo,
  'jessemetcalfe-realism': parseJessemetcalfe,
  'mia-style-atlas': parseMia,
  'sue-mj-sref': parseSue,
  'seosoyoung-blog': parseSeosoyoung,
  'daiyixiang-video': parseDaiyixiang,
  'rockbenben-lexicon': parseRockbenben,
  'vigozhao-cookbook': parseVigozhao,
  'haaaappyday-spec': parseSpecCrosscheck,
  'farawayai-craft': parseSpecCrosscheck,
  'jokerfree-sref': parseJokerfree,
  'bloginya-sref': parseBloginya,
  'rare-style-explorer': parseRareStyle,
  'observerfriendly-keywords': parseObserverfriendly,
  'calesthio-video': parseCalesthio,
  'jawhnycooke-anime': parseJawhnycooke,
  'split-second-video': parseSplitSecond,
  'shanyu-keyframe': parseShanyuKeyframe,
  'superduperai-video': parseSuperduperai,
};

export async function syncUpstreams({
  sourceId = null,
  onlyDaily = false,
  dryRun = false,
  force = false,
  rootDir = ROOT_DIR,
  ghEnv = process.env,
  parsers = PARSERS,
  shaProvider = (source) => getRepoSha(source, { ghEnv }),
  shardLimit = DEFAULT_MANIFEST_SHARD_LIMIT,
} = {}) {
  const manifest = loadManifest(join(rootDir, 'upstream/manifest.json'));
  const statePath = join(rootDir, 'upstream/state.json');
  const state = loadState(statePath);
  const existingQueue = loadPreviewQueue(rootDir);
  const verifiedAt = todayShanghai();

  let targets = manifest.sources;
  if (sourceId) targets = targets.filter((s) => s.id === sourceId);
  if (onlyDaily) targets = targets.filter((s) => s.sync === 'daily');

  const summary = [];
  const errors = [];
  const stagedUpdates = [];
  const queueBySource = new Map();
  for (const item of existingQueue.items || []) {
    if (!queueBySource.has(item.source_id)) queueBySource.set(item.source_id, []);
    queueBySource.get(item.source_id).push(item);
  }

  for (const source of targets) {
    const parser = parsers[source.id];
    if (!parser) {
      errors.push(`未注册解析器：${source.id}`);
      continue;
    }
    try {
      const sha = shaProvider(source);
      const prev = state.sources?.[source.id];
      const hasCardFile = listJsonlFiles(join(rootDir, 'data/cards')).some((f) => f.includes(`/${source.id}`));
      const hasLexFile = listJsonlFiles(join(rootDir, 'data/lexicon')).some((f) => f.includes(`/${source.id}`));
      const hasOutput = source.kind === 'ai-prompt'
        ? existsSync(join(rootDir, 'data/ai-prompts', source.id + '.jsonl'))
        : hasCardFile || hasLexFile;
      const unchanged = !force && prev?.sha === sha && hasOutput;
      if (unchanged) {
        console.log(`[sync] 跳过未变更源：${source.id} (${sha.slice(0, 7)})`);
        summary.push({ id: source.id, sha, status: 'unchanged' });
        continue;
      }

      console.log(`[sync] 解析 ${source.id} (${source.repo}@${sha.slice(0, 7)})...`);
      const { cards, lexicon, mediaQueue, rejected, aiPrompts = [] } = await parser(source, sha, verifiedAt, manifest, { ghEnv });
      if (cards.length === 0 && lexicon.length === 0 && aiPrompts.length === 0) {
        throw new Error('解析结果为空（上游结构可能已变更）');
      }

      stagedUpdates.push({ source, sha, cards, lexicon, mediaQueue, aiPrompts });
      const counts = aiPrompts.length ? {
        ai_prompts: aiPrompts.length,
        text_missing: aiPrompts.filter((row) => row.text_missing).length,
      } : {};
      if (aiPrompts.length) console.log('  AI 提示词 ' + counts.ai_prompts + ' 条，缺正文 ' + counts.text_missing + ' 条');
      console.log(`  ✓ ${source.id}: cards=${cards.length}, lexicon=${lexicon.length}, media=${mediaQueue.length}`);
      summary.push({ id: source.id, sha, status: dryRun ? 'dry-run' : 'staged', cards: cards.length, lexicon: lexicon.length, media: mediaQueue.length, ...counts, ...(rejected?.length ? { rejected } : {}) });
    } catch (e) {
      console.error(`  ✗ ${source.id}: ${e.message}`);
      errors.push(`${source.id}: ${e.message}`);
      summary.push({ id: source.id, status: 'error', error: e.message });
    }
  }

  // Atomic batch commit (#10): only persist cards, lexicon, preview-queue, and state SHAs when ALL targets succeed!
  if (!dryRun && errors.length === 0 && stagedUpdates.length > 0) {
    const cardsDir = join(rootDir, 'data/cards');
    const lexDir = join(rootDir, 'data/lexicon');
    for (const upd of stagedUpdates) {
      const { source, sha, cards, lexicon, mediaQueue, aiPrompts } = upd;
      if (cards.length > 0) {
        const prevPreviews = new Map();
        const prevMultiPreviews = new Map();
        for (const cardFile of listJsonlFiles(cardsDir)) {
          if (!cardFile.includes(`/${source.id}`)) continue;
          for (const old of readJsonl(cardFile)) {
            if (old.id && old.preview && existsSync(join(rootDir, old.preview))) {
              prevPreviews.set(old.id, old.preview);
            }
            if (old.id && Array.isArray(old.previews)) {
              const valid = old.previews.filter((p) => existsSync(join(rootDir, p)));
              if (valid.length) prevMultiPreviews.set(old.id, valid);
            }
          }
        }
        for (const c of cards) {
          if (!c.preview && prevPreviews.has(c.id)) c.preview = prevPreviews.get(c.id);
          if (!c.previews && prevMultiPreviews.has(c.id)) c.previews = prevMultiPreviews.get(c.id);
        }
        writeShardedJsonl(cardsDir, source.id, cards);
      }
      if (lexicon.length > 0) {
        writeShardedJsonl(lexDir, source.id, lexicon);
      }
      if (aiPrompts.length) writeJsonl(join(rootDir, 'data/ai-prompts', source.id + '.jsonl'), aiPrompts);
      queueBySource.set(source.id, mediaQueue);
      state.sources[source.id] = {
        repo: source.repo,
        sync: source.sync,
        sha,
        cards: cards.length,
        lexicon: lexicon.length,
        ...(aiPrompts.length ? { ai_prompts: aiPrompts.length } : {}),
        media_candidates: mediaQueue.length,
        synced_at: new Date().toISOString(),
      };
      const entry = summary.find((x) => x.id === source.id && x.status === 'staged');
      if (entry) entry.status = 'updated';
    }

    // Write preview-queue first, then commit state.json last so an interrupted queue write never advances state SHA
    const mergedQueue = [...queueBySource.values()].flat();
    if (stagedUpdates.some(({ source }) => source.kind !== 'ai-prompt')) {
      writePreviewQueue(rootDir, mergedQueue, { updatedAt: new Date().toISOString(), shardLimit });
    }
    state.updated_at = new Date().toISOString();
    saveState(state, statePath);
  } else if (!dryRun && errors.length > 0) {
    for (const s of summary) {
      if (s.status === 'staged') s.status = 'aborted_on_batch_error';
    }
  }

  return { summary, errors };
}

async function main() {
  const args = process.argv.slice(2);
  let sourceId = null;
  let onlyDaily = false;
  let dryRun = false;
  let force = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--source' && args[i + 1]) sourceId = args[++i];
    else if (args[i] === '--only-daily') onlyDaily = true;
    else if (args[i] === '--dry-run') dryRun = true;
    else if (args[i] === '--force') force = true;
  }
  const { summary, errors } = await syncUpstreams({ sourceId, onlyDaily, dryRun, force });
  console.log(`\n[sync-upstream] 完成：处理 ${summary.length} 个源，失败 ${errors.length} 个`);
  if (errors.length > 0) {
    for (const e of errors) console.error(`  - ${e}`);
    process.exit(1);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main();
}
