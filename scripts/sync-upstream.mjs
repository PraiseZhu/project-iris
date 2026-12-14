#!/usr/bin/env node
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  MANIFEST_PATH, ROOT_DIR, STATE_PATH, curlText, detectModelVersion,
  extractParamsFromPrompt, ghApiJson, githubRawUrl, isBlockedMjHost,
  listJsonlFiles, loadManifest, loadState, readJsonl, saveState,
  todayShanghai, writeShardedJsonl,
} from './lib/common.mjs';

const execFileAsync = promisify(execFile);

async function fetchRawAsync(url, timeoutSec = 25) {
  if (isBlockedMjHost(url, { allowDocs: false })) {
    throw new Error(`禁止请求 MJ 域名：${url}`);
  }
  const { stdout } = await execFileAsync(
    'curl',
    ['-fsSL', '--retry', '2', '--max-time', String(timeoutSec), url],
    { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 },
  );
  return stdout;
}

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

function getRepoSha(source) {
  if (source.sync === 'once' && source.pinned_sha) return source.pinned_sha;
  const branch = source.default_branch || 'main';
  const ref = ghApiJson(`repos/${source.repo}/git/ref/heads/${branch}`);
  return ref?.object?.sha;
}

function getRepoTree(repo, sha) {
  const data = ghApiJson(`repos/${repo}/git/trees/${sha}?recursive=1`, { maxBuffer: 64 * 1024 * 1024 });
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

function makeSource(source, sha, path, urlOverride = null) {
  return {
    repo: source.repo,
    path,
    sha,
    url: urlOverride || `https://github.com/${source.repo}/blob/${sha}/${path}`,
    license: source.license,
  };
}

function buildMjJobUrlFromEx(exStr) {
  if (!exStr || typeof exStr !== 'string') return null;
  const [uuid, idxPart] = exStr.split('/');
  if (!uuid || !/^[0-9a-f-]{32,40}$/i.test(uuid)) return null;
  const idx = idxPart && /^\d+_(\d+)$/.test(idxPart) ? idxPart.split('_')[1] : '0';
  const mj_job_url = `https://www.midjourney.com/jobs/${uuid}?index=${idx}`;
  return mj_job_url;
}

// ---------- Per-source parsers ----------

async function parseNereo(source, sha, verifiedAt, manifest) {
  const raw = curlText(githubRawUrl(source.repo, sha, 'data/cases.json'), { manifest });
  const data = JSON.parse(raw);
  const cards = [];
  const mediaQueue = [];
  for (const c of data.cases || []) {
    const id = `nereo-${c.id}`;
    const { body, params } = extractParamsFromPrompt(c.prompt || '');
    const titleZh = c.i18n?.['zh-CN']?.title || '';
    const { tags_zh, tags_en } = splitBilingualTags([c.category, ...(c.tags || []), titleZh ? 'V9原生' : '']);
    cards.push({
      id,
      title: c.title || c.id,
      title_zh: titleZh || undefined,
      type: 'prompt',
      text: body || c.prompt || '',
      params,
      model_version: 'v9',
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
        card_id: id,
        bucket: 'styles',
        filename: `${id}.jpg`,
        source_url: githubRawUrl(source.repo, sha, c.media_local),
        priority: 1000 + (c.likes || 0),
        note: 'V9 样图',
      });
    }
  }
  return { cards, lexicon: [], mediaQueue };
}

async function parseJessemetcalfe(source, sha, verifiedAt, manifest) {
  const tree = getRepoTree(source.repo, sha);
  const cards = [];
  const mediaQueue = [];

  // Parse examples.md
  const exPath = tree.find((p) => p.endsWith('skills/midjourney-realism/references/examples.md'))
    || tree.find((p) => p.endsWith('docs/examples.md'));
  if (exPath) {
    const md = curlText(githubRawUrl(source.repo, sha, exPath), { manifest });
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
        tags_zh: ['写实', '摄影', '去AI味', 'V9原生'],
        tags_en: ['realism', 'photography', 'natural', 'v9'],
        use_cases: ['写实摄影'],
        source: makeSource(source, sha, exPath),
        preview: null,
        preview_note: 'V9 样图',
        verified_at: verifiedAt,
      });
    }
  }

  // Parse gallery/*.md & gallery/images/*
  const galleryMds = tree.filter((p) => /^gallery\/[^/]+\.md$/i.test(p) && !p.endsWith('README.md'));
  const galleryImgs = new Set(tree.filter((p) => /^gallery\/images\/.+\.(?:jpg|jpeg|png|webp)$/i.test(p)));
  const usedImgs = new Set();

  for (const gPath of galleryMds) {
    const md = curlText(githubRawUrl(source.repo, sha, gPath), { manifest });
    const slug = gPath.replace(/^gallery\//, '').replace(/\.md$/i, '');
    const title = (md.match(/^#\s+(.+)/m)?.[1] || slug).trim();
    const codeMatch = md.match(/```(?:text|prompt)?\r?\n([\s\S]*?)\r?\n```/);
    const promptText = codeMatch ? codeMatch[1].trim() : title;
    const { body, params } = extractParamsFromPrompt(promptText);
    const imgMatches = [...md.matchAll(/images\/([a-zA-Z0-9._-]+\.(?:jpg|jpeg|png|webp))/g)].map((m) => `gallery/images/${m[1]}`);
    const primaryImg = imgMatches.find((p) => galleryImgs.has(p)) || null;
    const id = `jesse-gal-${slug}`;
    cards.push({
      id,
      title,
      type: 'prompt',
      text: body,
      params,
      model_version: detectModelVersion(promptText, 'v9'),
      tags_zh: ['写实', '实拍样图', '摄影', 'V9原生'],
      tags_en: ['realism', 'gallery', 'photography', 'v9'],
      use_cases: ['写实摄影'],
      source: makeSource(source, sha, gPath),
      preview: null,
      preview_note: 'V9 样图',
      verified_at: verifiedAt,
    });
    if (primaryImg) {
      usedImgs.add(primaryImg);
      mediaQueue.push({
        source_id: source.id,
        card_id: id,
        bucket: 'styles',
        filename: `${id}.jpg`,
        source_url: githubRawUrl(source.repo, sha, primaryImg),
        priority: 950,
        note: 'V9 样图',
      });
    }
  }

  // Also include any remaining gallery images not directly linked in gallery/*.md
  let extraIdx = 0;
  for (const imgPath of [...galleryImgs].sort()) {
    if (usedImgs.has(imgPath)) continue;
    extraIdx += 1;
    const base = imgPath.split('/').pop().replace(/\.[^.]+$/, '');
    const id = `jesse-img-${base}`;
    cards.push({
      id,
      title: `Midjourney Realism Gallery: ${base}`,
      type: 'prompt',
      text: `Realism study (${base.replace(/[-_]/g, ' ')})`,
      params: '--v 9 --raw',
      model_version: 'v9',
      tags_zh: ['写实', '摄影', 'V9原生'],
      tags_en: ['realism', 'photography', 'v9', base],
      use_cases: ['写实摄影'],
      source: makeSource(source, sha, imgPath),
      preview: null,
      preview_note: 'V9 样图',
      verified_at: verifiedAt,
    });
    mediaQueue.push({
      source_id: source.id,
      card_id: id,
      bucket: 'styles',
      filename: `${id}.jpg`,
      source_url: githubRawUrl(source.repo, sha, imgPath),
      priority: 900 - extraIdx,
      note: 'V9 样图',
    });
  }

  return { cards, lexicon: [], mediaQueue };
}

async function parseMia(source, sha, verifiedAt, manifest) {
  const raw = curlText(githubRawUrl(source.repo, sha, 'styles.json'), { manifest });
  const styles = JSON.parse(raw);
  const tree = getRepoTree(source.repo, sha);
  const imgFiles = tree.filter((p) => /^images\/.+\.(?:jpg|jpeg|png|webp)$/i.test(p));
  const cards = [];
  const mediaQueue = [];

  for (const s of styles) {
    const id = `mia-${s.id}`;
    const codeStr = String(s.code || '').trim();
    const srefMatch = codeStr.match(/--sref\s+(\d+)/);
    const srefNum = srefMatch ? srefMatch[1] : null;
    const type = /--profile\b|--p\b/.test(codeStr) && /--sref\b/.test(codeStr) ? 'combo' : 'sref';
    const colors = Array.isArray(s.colors) ? s.colors : [];
    cards.push({
      id,
      title: s.name || s.id,
      type,
      text: s.description || s.name || codeStr,
      params: codeStr,
      model_version: detectModelVersion(`${codeStr} ${s.medium || ''}`, 'v9'),
      tags_zh: uniq(['V9风格配方', s.use || '风格混搭']),
      tags_en: uniq(['v9', 'style-atlas', ...colors]),
      use_cases: uniq([s.use || 'V9 风格配方']),
      source: makeSource(source, sha, 'styles.json'),
      preview: null,
      preview_note: 'V9 样图',
      mj_job_url: s.url && /midjourney\.com\/jobs\//.test(s.url) ? s.url : null,
      verified_at: verifiedAt,
    });

    const candidates = imgFiles.filter((p) => {
      const f = p.toLowerCase();
      return f.includes(String(s.id).toLowerCase()) || (srefNum && f.includes(srefNum));
    });
    const cover = candidates.find((p) => /cover/i.test(p)) || candidates[0];
    if (cover) {
      mediaQueue.push({
        source_id: source.id,
        card_id: id,
        bucket: 'styles',
        filename: `${id}.jpg`,
        source_url: githubRawUrl(source.repo, sha, cover),
        priority: 980,
        note: 'V9 样图',
      });
    }
  }
  return { cards, lexicon: [], mediaQueue };
}

async function parseSue(source, sha, verifiedAt) {
  const tree = getRepoTree(source.repo, sha);
  const files = tree.filter((p) => p.startsWith('ai-prompts-mj-sref/') && p.endsWith('.md')).sort();
  const cards = [];

  await mapConcurrent(files, 16, async (path) => {
    const md = await fetchRawAsync(githubRawUrl(source.repo, sha, path), 20);
    const slug = path.split('/').pop().replace(/\.md$/i, '');
    const titleLine = (md.match(/^#\s+(.+)/m)?.[1] || slug).trim();
    const srefCodes = uniq([...md.matchAll(/--sref\s+([0-9\s]+)/g)].flatMap((m) => m[1].trim().split(/\s+/)).filter((x) => /^\d+$/.test(x)));
    const rawParams = md.match(/^>\s*(--.+)$/m)?.[1]?.trim()
      || (srefCodes.length ? `--sref ${srefCodes.join(' ')}` : '');
    const descMatch = md.match(/##\s*功能描述\s*\r?\n([\s\S]*?)(?:\r?\n##|\r?\n>|$)/);
    const desc = (descMatch?.[1] || titleLine).replace(/\s+/g, ' ').trim();
    const xUrl = md.match(/https:\/\/(?:x|twitter)\.com\/[^\s)]+/)?.[0] || null;
    const tagLine = md.match(/##\s*分类标签\s*\r?\n([^\n]+)/)?.[1] || '';
    const rawTags = [...tagLine.matchAll(/`([^`]+)`/g)].map((m) => m[1].trim());
    const { tags_zh, tags_en } = splitBilingualTags([...rawTags, ...slug.split('-')]);

    cards.push({
      id: `sue-${slug}`,
      title: titleLine,
      title_zh: titleLine,
      type: srefCodes.length > 1 ? 'combo' : 'sref',
      text: desc,
      params: rawParams,
      model_version: detectModelVersion(md, 'v8'),
      tags_zh: uniq(['中文风格码', ...tags_zh]),
      tags_en: uniq(['sref', ...tags_en]),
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

async function parseSeosoyoung(source, sha, verifiedAt, manifest) {
  const tree = getRepoTree(source.repo, sha);
  const files = tree.filter((p) => /^content\/gallery\/mj-.*\.md$/i.test(p)).sort();
  const cards = [];
  const mediaQueue = [];

  for (const path of files) {
    const md = curlText(githubRawUrl(source.repo, sha, path), { manifest });
    if (path.includes('mj-style-catalog-100')) {
      const figures = [...md.matchAll(/<figure>([\s\S]*?)<\/figure>/g)];
      let idx = 0;
      for (const m of figures) {
        idx += 1;
        const block = m[1];
        const imgUrl = block.match(/<img[^>]+src="([^"]+)"/)?.[1] || null;
        const alt = block.match(/alt="([^"]+)"/)?.[1] || '';
        const capRaw = block.match(/<figcaption>([\s\S]*?)<\/figcaption>/)?.[1] || '';
        const codeRaw = (capRaw.match(/<code>([\s\S]*?)<\/code>/)?.[1] || '').replace(/<[^>]+>/g, '').trim();
        const descText = capRaw.replace(/<code>[\s\S]*?<\/code>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() || alt;
        const srefNum = codeRaw.match(/--sref\s+(\d+)/)?.[1] || String(idx).padStart(3, '0');
        const id = `seo-cat100-${String(idx).padStart(3, '0')}-${srefNum}`;
        const ver = detectModelVersion(codeRaw, 'v7');
        const previewNote = ver === 'v9' ? 'V9 样图' : (ver === 'niji8' ? 'Niji 样图' : 'V7/Niji 同主体对比样图');
        cards.push({
          id,
          title: descText.slice(0, 80) || `Style Catalog #${idx}`,
          type: 'sref',
          text: `${descText} (同主体对照：library girl holding an old book)`,
          params: codeRaw,
          model_version: ver,
          tags_zh: uniq(['画风目录100', '同主体对比', '风格墙', '人像', /만화|애니|niji/i.test(descText + codeRaw) ? '动漫' : '插画']),
          tags_en: uniq(['style-catalog-100', 'sref', 'portrait', 'comparison', ver]),
          use_cases: ['同主体画风对比', '人像风格选择'],
          source: makeSource(source, sha, path),
          preview: null,
          preview_note: previewNote,
          verified_at: verifiedAt,
        });
        if (imgUrl && !isBlockedMjHost(imgUrl)) {
          mediaQueue.push({
            source_id: source.id,
            card_id: id,
            bucket: 'styles',
            filename: `${id}.jpg`,
            source_url: imgUrl,
            priority: 920 - idx,
            note: previewNote,
          });
        }
      }
    } else {
      // e.g. mj-v9-british-art-photo.md
      const sections = md.split(/^##\s+/m).slice(1);
      let idx = 0;
      for (const sec of sections) {
        const heading = sec.split(/\r?\n/)[0].trim();
        if (/메모|memo/i.test(heading)) continue;
        const codeBlock = sec.match(/```[^\n]*\r?\n([\s\S]*?)\r?\n```/)?.[1]?.trim();
        if (!codeBlock) continue;
        idx += 1;
        const cleanPrompt = codeBlock.replace(/^\[1단계[^\]]*\]\s*/m, '').trim();
        const { body, params } = extractParamsFromPrompt(cleanPrompt);
        const imgUrl = sec.match(/https:\/\/pub-[a-z0-9]+\.r2\.dev\/[^\s"')]+/)?.[0] || null;
        const id = `seo-v9-${String(idx).padStart(2, '0')}`;
        cards.push({
          id,
          title: `V9 英伦艺术摄影：${heading}`,
          title_zh: `V9 英伦艺术摄影：${heading}`,
          type: 'prompt',
          text: body,
          params: params || '--v 9',
          model_version: 'v9',
          tags_zh: ['V9原生', '艺术摄影', '人像', '胶片感'],
          tags_en: ['v9', 'editorial', 'art-photography', 'portrait', 'exp'],
          use_cases: ['商业/艺术摄影'],
          source: makeSource(source, sha, path),
          preview: null,
          preview_note: 'V9 样图',
          verified_at: verifiedAt,
        });
        if (imgUrl && !isBlockedMjHost(imgUrl)) {
          mediaQueue.push({
            source_id: source.id,
            card_id: id,
            bucket: 'styles',
            filename: `${id}.jpg`,
            source_url: imgUrl,
            priority: 960 - idx,
            note: 'V9 样图',
          });
        }
      }
    }
  }
  return { cards, lexicon: [], mediaQueue };
}

async function parseDaiyixiang(source, sha, verifiedAt, manifest) {
  const raw = curlText(githubRawUrl(source.repo, sha, 'data/works.json'), { manifest });
  const data = JSON.parse(raw);
  const arr = Array.isArray(data) ? data : (data.works || data.items || []);
  const tree = getRepoTree(source.repo, sha);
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
    if (!/midjourney/i.test(String(w.model || ''))) continue;
    const id = `dyx-${w.id}`;
    const allTagZh = Object.values(w.tags || {}).flat().filter(Boolean);
    const useCases = Array.isArray(w.tags?.['用途']) && w.tags['用途'].length ? w.tags['用途'] : ['MJ 视频参考'];
    const promptStr = String(w.prompt || '').trim();
    const { body, params } = extractParamsFromPrompt(promptStr || w.desc_en || w.desc || w.title || '');
    const thumbPath = thumbs.get(String(w.id)) || null;

    cards.push({
      id,
      title: w.title_en || w.title || w.id,
      title_zh: w.title || w.title_en || w.id,
      type: 'video_prompt',
      text: body || w.desc || w.title || '',
      params,
      model_version: 'video-v1',
      tags_zh: uniq(['视频', ...allTagZh]),
      tags_en: uniq(['video', 'midjourney-video', w.orientation || 'video']),
      use_cases: uniq(useCases),
      source: makeSource(source, sha, 'data/works.json', w.url || null),
      preview: null,
      preview_note: thumbPath ? 'MJ 视频封面' : null,
      verified_at: verifiedAt,
      likes: w.likes || 0,
    });

    if (thumbPath) {
      mediaQueue.push({
        source_id: source.id,
        card_id: id,
        bucket: 'frames',
        filename: `${id}.jpg`,
        source_url: githubRawUrl(source.repo, sha, thumbPath),
        priority: 900 + Math.min(99, Math.floor((w.likes || 0) / 1000)),
        note: 'MJ 视频封面',
      });
    }
  }
  return { cards, lexicon: [], mediaQueue };
}

async function parseRockbenben(source, sha, verifiedAt, manifest) {
  const rawZh = curlText(githubRawUrl(source.repo, sha, 'src/app/data/prompt/prompt-zh.json'), { manifest });
  const arr = JSON.parse(rawZh);
  const lexicon = [];
  for (let i = 0; i < arr.length; i++) {
    const it = arr[i];
    lexicon.push({
      id: `rb-${String(i + 1).padStart(5, '0')}`,
      term_zh: it.langName || '',
      term_en: it.displayName || '',
      category: [it.object, it.attribute].filter(Boolean).join(' / '),
      tags_zh: uniq([it.object, it.attribute]),
      tags_en: uniq([it.displayName]),
      source: makeSource(source, sha, 'src/app/data/prompt/prompt-zh.json'),
      verified_at: verifiedAt,
    });
  }
  return { cards: [], lexicon, mediaQueue: [] };
}

async function parseVigozhao(source, sha, verifiedAt, manifest) {
  const raw = curlText(githubRawUrl(source.repo, sha, 'data/catalog.json'), { manifest });
  const data = JSON.parse(raw);
  const styles = data.styles || [];
  const lexicon = [];
  for (const s of styles) {
    const zh = s.summary_i18n?.['zh-CN'] || '';
    lexicon.push({
      id: `vigo-${s.slug}`,
      term_zh: zh.slice(0, 60) || s.slug,
      term_en: s.slug.replace(/-/g, ' '),
      category: '视觉风格词典',
      description: zh || s.summary || '',
      tags_zh: uniq(['视觉风格', ...(s.tags_zh || [])]),
      tags_en: uniq([s.slug, ...(s.tags || [])]),
      source: makeSource(source, sha, 'data/catalog.json'),
      verified_at: verifiedAt,
    });
  }
  return { cards: [], lexicon, mediaQueue: [] };
}

async function parseSpecCrosscheck(source, sha, verifiedAt, manifest) {
  const tree = getRepoTree(source.repo, sha);
  const mdFiles = tree.filter((p) => p.endsWith('.md')).sort();
  const cards = [];
  for (const p of mdFiles.slice(0, 12)) {
    const md = curlText(githubRawUrl(source.repo, sha, p), { manifest });
    const title = (md.match(/^#\s+(.+)/m)?.[1] || p).trim();
    const isSeedance = /seedance/i.test(p);
    const isVideo = /video|seedance|veo|kling/i.test(p);
    const summary = md.replace(/^#.*$/gm, '').replace(/```[\s\S]*?```/g, '').replace(/\s+/g, ' ').trim().slice(0, 260);
    cards.push({
      id: `${source.id}-${p.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase()}`,
      title,
      type: isVideo ? 'video_prompt' : 'prompt',
      text: summary || title,
      params: '',
      model_version: isVideo ? 'video-v1' : detectModelVersion(md, 'v9'),
      tags_zh: uniq(['规范对照', isSeedance ? 'Seedance路线' : 'V9参考']),
      tags_en: uniq(['spec-crosscheck', isSeedance ? 'seedance' : 'midjourney']),
      use_cases: [isSeedance ? 'MJ首帧+Mivo Seedance视频' : '官方规范对照'],
      source: makeSource(source, sha, p),
      preview: null,
      preview_note: null,
      verified_at: verifiedAt,
    });
  }
  return { cards, lexicon: [], mediaQueue: [] };
}

async function parseJokerfree(source, sha, verifiedAt, manifest) {
  const raw = curlText(githubRawUrl(source.repo, sha, 'data/srefs.json'), { manifest });
  const data = JSON.parse(raw);
  const catZhMap = data.meta?.category_zh || {};
  const allowedSources = new Set(['sref-midjourney', 'srefhunt']);
  const filtered = (data.items || []).filter((it) => (
    Array.isArray(it.sources) && it.sources.some((s) => allowedSources.has(s))
  ));

  // Rank by favs desc, then likes desc, to pick top preview_quota (1500)
  const ranked = [...filtered].sort((a, b) => (b.favs || 0) - (a.favs || 0) || (b.likes || 0) - (a.likes || 0));
  const quota = source.preview_quota || 1500;
  const topCodes = new Set(ranked.slice(0, quota).map((it) => String(it.code)));

  const cards = [];
  const mediaQueue = [];
  const seen = new Set();

  for (const it of filtered) {
    const code = String(it.code || '').trim();
    if (!code || seen.has(code)) continue;
    seen.add(code);
    const id = `jf-sref-${code}`;
    const catZh = catZhMap[it.category] || '';
    const zhTokens = String(it.zh || '').split(/\s+/).filter(Boolean);
    const tagsZh = uniq([catZh, ...(it.tags || []), ...zhTokens]);
    const tagsEn = uniq([it.category, ...(it.keywords || [])]);
    const verStr = String(it.version || '');
    const modelVer = verStr.startsWith('8') ? 'v8' : (verStr.startsWith('7') ? 'v7' : 'v8');
    const { body, params } = extractParamsFromPrompt(it.prompt || `--sref ${code}`);

    cards.push({
      id,
      title: it.title || `SREF ${code}`,
      type: 'sref',
      text: body || `${it.title || 'style'} (${tagsEn.slice(0, 6).join(', ')})`,
      params: params || `--sref ${code}`,
      model_version: modelVer,
      tags_zh: tagsZh,
      tags_en: tagsEn,
      use_cases: uniq([catZh || it.category || '风格码']),
      source: makeSource(source, sha, 'data/srefs.json', it.source_url || null),
      preview: null,
      preview_note: topCodes.has(code) ? 'V8 样图' : null,
      verified_at: verifiedAt,
      favs: it.favs || 0,
      likes: it.likes || 0,
    });

    if (topCodes.has(code) && it.thumb && /^assets\//.test(it.thumb)) {
      mediaQueue.push({
        source_id: source.id,
        card_id: id,
        bucket: 'styles',
        filename: `${id}.jpg`,
        source_url: githubRawUrl(source.repo, sha, it.thumb),
        priority: 500 + Math.min(400, Math.floor((it.favs || 0) / 50)),
        note: 'V8 样图',
      });
    }
  }
  return { cards, lexicon: [], mediaQueue };
}

async function parseBloginya(source, sha, verifiedAt, manifest) {
  const raw = curlText(githubRawUrl(source.repo, sha, 'data.js'), { manifest });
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
  const raw = curlText(githubRawUrl(source.repo, sha, 'style_library.json'), { manifest });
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
        s['容易翻车'] ? `避坑: ${s['容易翻车']}` : '',
        s['补救提示'] ? `补救: ${s['补救提示']}` : '',
      ].filter(Boolean).join('；'),
      tags_zh: uniq([s['类别'], s['组合角色'], ...(String(s['适合主体'] || '').split(/[、,，]/))]),
      tags_en: uniq(String(s['English prompt tokens'] || '').split(',').map((x) => x.trim())),
      source: makeSource(source, sha, 'style_library.json'),
      verified_at: verifiedAt,
    });
  }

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
  const raw = curlText(githubRawUrl(source.repo, sha, 'data/keywords.json'), { manifest });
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

async function parseCalesthio(source, sha, verifiedAt, manifest) {
  const cards = [];
  for (const p of source.include) {
    const md = curlText(githubRawUrl(source.repo, sha, p), { manifest });
    const sections = md.split(/^##\s+/m).slice(1);
    let idx = 0;
    for (const sec of sections) {
      const heading = sec.split(/\r?\n/)[0].trim();
      const blocks = [...sec.matchAll(/```[^\n]*\r?\n([\s\S]*?)\r?\n```/g)];
      for (const b of blocks) {
        const txt = b[1].trim();
        if (txt.length < 15) continue;
        idx += 1;
        const { body, params } = extractParamsFromPrompt(txt);
        const slug = p.endsWith('EVAL.md') ? 'eval' : 'skill';
        cards.push({
          id: `cal-${slug}-${String(idx).padStart(2, '0')}`,
          title: `Video V1 (${slug}): ${heading}`,
          type: 'video_prompt',
          text: body.slice(0, 600),
          params,
          model_version: 'video-v1',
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
  const srefMd = curlText(githubRawUrl(source.repo, sha, srefPath), { manifest });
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
      tags_zh: ['动漫', '二次元', 'Niji'],
      tags_en: ['anime', 'niji', 'sref'],
      use_cases: ['动漫风格码'],
      source: makeSource(source, sha, srefPath),
      preview: null,
      preview_note: null,
      verified_at: verifiedAt,
    });
  }

  // 2. video-animation.md
  const vidPath = 'plugins/anime-mj/docs/video-animation.md';
  const vidMd = curlText(githubRawUrl(source.repo, sha, vidPath), { manifest });
  const sections = vidMd.split(/^###?\s+/m).slice(1);
  let vIdx = 0;
  for (const sec of sections) {
    const heading = sec.split(/\r?\n/)[0].trim();
    const codeMatch = sec.match(/```[^\n]*\r?\n([\s\S]*?)\r?\n```/);
    if (!codeMatch) continue;
    const txt = codeMatch[1].trim();
    if (!/--motion|--loop|--raw|--bs|camera|dolly|pan|anime/i.test(txt)) continue;
    vIdx += 1;
    const { body, params } = extractParamsFromPrompt(txt);
    cards.push({
      id: `jawhny-vid-${String(vIdx).padStart(2, '0')}`,
      title: `动漫动效：${heading}`,
      type: 'video_prompt',
      text: body.slice(0, 500),
      params,
      model_version: 'video-v1',
      tags_zh: ['动漫', '视频', '动效', '运镜'],
      tags_en: ['anime', 'video', 'motion', 'animation'],
      use_cases: ['动漫视频动效'],
      source: makeSource(source, sha, vidPath),
      preview: null,
      preview_note: null,
      verified_at: verifiedAt,
    });
  }
  return { cards, lexicon: [], mediaQueue: [] };
}

async function parseSplitSecond(source, sha, verifiedAt, manifest) {
  const mdPath = 'midjourney_video_prompts.md';
  const md = curlText(githubRawUrl(source.repo, sha, mdPath), { manifest });
  const videos = ['dispatch', 'escalation', 'immediate', 'secure'];
  const cards = [];
  const mediaQueue = [];

  for (const name of videos) {
    const id = `split-${name}`;
    const re = new RegExp(`##[^\\n]*${name}[\\s\\S]*?(?=\\n##\\s|$)`, 'i');
    const sec = md.match(re)?.[0] || '';
    const blocks = [...sec.matchAll(/```[^\n]*\r?\n([\s\S]*?)\r?\n```/g)].map((m) => m[1].trim());
    const motionPrompt = blocks.find((b) => /--motion/i.test(b)) || blocks[blocks.length - 1] || `Split Second scene: ${name} --motion low --raw`;
    const { body, params } = extractParamsFromPrompt(motionPrompt);
    cards.push({
      id,
      title: `Split Second — ${name}`,
      title_zh: `Split Second 场景：${name}`,
      type: 'video_prompt',
      text: body,
      params: params || '--motion low --raw',
      model_version: 'video-v1',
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
      card_id: id,
      bucket: 'frames',
      kind: 'video-3frame',
      filename: `${id}.jpg`,
      source_url: githubRawUrl(source.repo, sha, `assets/${name}.mp4`),
      priority: 1000,
      note: '三帧横拼图（5%/50%/95%，MJ 生成属推断）',
    });
  }
  return { cards, lexicon: [], mediaQueue };
}

async function parseShanyuKeyframe(source, sha, verifiedAt, manifest) {
  const path = source.include[0];
  const md = curlText(githubRawUrl(source.repo, sha, path), { manifest });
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
  const md = curlText(githubRawUrl(source.repo, sha, path), { manifest });
  const cards = [];
  let idx = 0;
  // Extract quoted or code-block motion prompts
  for (const m of md.matchAll(/```[^\n]*\r?\n([\s\S]*?)\r?\n```/g)) {
    const txt = m[1].trim();
    if (txt.length < 20 || txt.length > 800) continue;
    idx += 1;
    const { body, params } = extractParamsFromPrompt(txt);
    cards.push({
      id: `superduper-v1-${String(idx).padStart(2, '0')}`,
      title: `Midjourney Video V1 Prompt #${idx}`,
      type: 'video_prompt',
      text: body,
      params,
      model_version: 'video-v1',
      tags_zh: ['视频', '运镜', 'Video V1'],
      tags_en: ['video-v1', 'motion', 'micro-cinema'],
      use_cases: ['MJ 视频提示词样例'],
      source: makeSource(source, sha, path),
      preview: null,
      preview_note: null,
      verified_at: verifiedAt,
    });
  }
  // Also extract bulleted quoted prompts if code blocks were sparse
  if (cards.length < 10) {
    for (const m of md.matchAll(/^[-*]\s+\*\*([^*]+)\*\*[:\s]+["`]?([^\n"`]{25,400})["`]?/gm)) {
      idx += 1;
      const { body, params } = extractParamsFromPrompt(m[2].trim());
      cards.push({
        id: `superduper-v1-${String(idx).padStart(2, '0')}`,
        title: m[1].trim(),
        type: 'video_prompt',
        text: body,
        params,
        model_version: 'video-v1',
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

const PARSERS = {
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
} = {}) {
  const manifest = loadManifest(join(rootDir, 'upstream/manifest.json'));
  const statePath = join(rootDir, 'upstream/state.json');
  const state = loadState(statePath);
  const queuePath = join(rootDir, 'data/preview-queue.json');
  const existingQueue = existsSync(queuePath) ? JSON.parse(readFileSync(queuePath, 'utf8')) : { items: [] };
  const verifiedAt = todayShanghai();

  let targets = manifest.sources;
  if (sourceId) targets = targets.filter((s) => s.id === sourceId);
  if (onlyDaily) targets = targets.filter((s) => s.sync === 'daily');

  const summary = [];
  const errors = [];
  const queueBySource = new Map();
  for (const item of existingQueue.items || []) {
    if (!queueBySource.has(item.source_id)) queueBySource.set(item.source_id, []);
    queueBySource.get(item.source_id).push(item);
  }

  for (const source of targets) {
    const parser = PARSERS[source.id];
    if (!parser) {
      errors.push(`未注册解析器：${source.id}`);
      continue;
    }
    try {
      const sha = getRepoSha(source);
      const prev = state.sources?.[source.id];
      const hasCardFile = listJsonlFiles(join(rootDir, 'data/cards')).some((f) => f.includes(`/${source.id}`));
      const hasLexFile = listJsonlFiles(join(rootDir, 'data/lexicon')).some((f) => f.includes(`/${source.id}`));
      const unchanged = !force && prev?.sha === sha && (hasCardFile || hasLexFile);
      if (unchanged) {
        console.log(`[sync] 跳过未变更源：${source.id} (${sha.slice(0, 7)})`);
        summary.push({ id: source.id, sha, status: 'unchanged' });
        continue;
      }

      console.log(`[sync] 解析 ${source.id} (${source.repo}@${sha.slice(0, 7)})...`);
      const { cards, lexicon, mediaQueue } = await parser(source, sha, verifiedAt, manifest);
      if (cards.length === 0 && lexicon.length === 0) {
        throw new Error(`解析结果为空（上游结构可能已变更）`);
      }

      if (!dryRun) {
        if (cards.length > 0) {
          // Preserve existing local preview paths for matching card ids
          const cardsDir = join(rootDir, 'data/cards');
          const prevPreviews = new Map();
          for (const cardFile of listJsonlFiles(cardsDir)) {
            if (!cardFile.includes(`/${source.id}`)) continue;
            for (const old of readJsonl(cardFile)) {
              if (old.id && old.preview && existsSync(join(rootDir, old.preview))) {
                prevPreviews.set(old.id, old.preview);
              }
            }
          }
          for (const c of cards) {
            if (!c.preview && prevPreviews.has(c.id)) c.preview = prevPreviews.get(c.id);
          }
          writeShardedJsonl(cardsDir, source.id, cards);
        }
        if (lexicon.length > 0) {
          writeShardedJsonl(join(rootDir, 'data/lexicon'), source.id, lexicon);
        }
        queueBySource.set(source.id, mediaQueue);
        state.sources[source.id] = {
          repo: source.repo,
          sync: source.sync,
          sha,
          cards: cards.length,
          lexicon: lexicon.length,
          media_candidates: mediaQueue.length,
          synced_at: new Date().toISOString(),
        };
      }
      console.log(`  ✓ ${source.id}: cards=${cards.length}, lexicon=${lexicon.length}, media=${mediaQueue.length}`);
      summary.push({ id: source.id, sha, status: dryRun ? 'dry-run' : 'updated', cards: cards.length, lexicon: lexicon.length, media: mediaQueue.length });
    } catch (e) {
      console.error(`  ✗ ${source.id}: ${e.message}`);
      errors.push(`${source.id}: ${e.message}`);
      summary.push({ id: source.id, status: 'error', error: e.message });
    }
  }

  if (!dryRun) {
    state.updated_at = new Date().toISOString();
    saveState(state, statePath);
    const mergedQueue = [...queueBySource.values()].flat();
    mkdirSync(join(rootDir, 'data'), { recursive: true });
    writeFileSync(queuePath, `${JSON.stringify({ updated_at: new Date().toISOString(), items: mergedQueue }, null, 2)}\n`, 'utf8');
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
