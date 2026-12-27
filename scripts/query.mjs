#!/usr/bin/env node
import { verifiedOn } from './lib/media-recipe-source.mjs';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AI_PROMPT_CATEGORIES, AI_PROMPT_STATUSES, loadAllAiPrompts,
  ROOT_DIR, SPEC_OVERVIEW_PATH, extractMjRules, loadAllCards, loadAllLexicon,
} from './lib/common.mjs';
import { queryKitRecipe } from './kits.mjs';

const SYNONYM_GROUPS = [
  ['赛博朋克', '赛博', '赛博科幻', 'cyberpunk', 'neon', 'sci-fi', 'scifi', 'futuristic'],
  ['人像', '肖像', '人物', '美女', '少女', 'portrait', 'character', 'editorial', 'face', 'woman', 'man'],
  ['冷色', '冷调', '青蓝', '蓝调', '蓝青', 'cool', 'cold', 'cyan', 'blue', 'teal', 'indigo', 'muted blue'],
  ['暖色', '暖调', '金黄', '日落', 'warm', 'golden', 'amber', 'orange', 'sunset'],
  ['转场', '首尾帧', '关键帧', '过渡', 'transition', 'keyframe', 'morph', 'transform', 'seamless'],
  ['视频', '运镜', '动效', '镜头', 'video', 'motion', 'camera', 'dolly', 'pan', 'zoom', 'cinematic'],
  ['动漫', '二次元', '漫画', '日漫', 'anime', 'manga', 'niji', 'comic', 'cel'],
  ['写实', '摄影', '实拍', '照片', '胶片', 'realism', 'photorealistic', 'photo', 'photography', 'film', '35mm', 'analog'],
  ['电影', '电影感', '大片', 'cinematic', 'film still', 'cinema', 'movie'],
  ['油画', '厚涂', '绘画', '插画', 'painting', 'oil', 'impasto', 'illustration', 'painterly'],
  ['水彩', '水墨', '国风', '古风', 'watercolor', 'ink', 'wash', 'chinese', 'oriental'],
  ['暗黑', '哥特', '恐怖', '阴郁', 'dark', 'gothic', 'noir', 'moody', 'shadow'],
  ['复古', '怀旧', '胶片感', 'vintage', 'retro', '80s', '90s', 'nostalgic'],
  ['极简', '留白', '干净', 'minimal', 'minimalist', 'clean', 'simple'],
  ['海报', '排版', '字体', '平面', 'poster', 'typography', 'graphic', 'editorial'],
  ['建筑', '室内', '空间', '场景', 'architecture', 'interior', 'environment', 'landscape'],
  ['产品', '商业', '静物', '广告', 'product', 'commercial', 'studio', 'still life'],
  ['奇幻', '超现实', '梦境', '科幻', 'fantasy', 'surreal', 'dreamlike', 'ethereal'],
  ['可爱', '童话', '绘本', '治愈', 'cute', 'storybook', 'whimsical', 'pastel'],
  ['素描', '线稿', '黑白', 'sketch', 'line art', 'monochrome', 'hatching'],
  ['霓虹', '光影', '发光', 'neon', 'lighting', 'glow', 'dramatic lighting'],
  ['材质', '金属', '玻璃', '肌理', 'texture', 'chrome', 'metallic', 'glass'],
];

export function expandTerm(term) {
  const lower = term.toLowerCase();
  const expanded = new Set([lower]);
  for (const group of SYNONYM_GROUPS) {
    if (group.some((g) => g.toLowerCase() === lower || (lower.length >= 2 && g.toLowerCase().includes(lower)))) {
      for (const g of group) expanded.add(g.toLowerCase());
    }
  }
  return [...expanded];
}

export function buildHaystack(item, isLexicon) {
  if (isLexicon) {
    return [
      item.id,
      item.term_zh,
      item.term_en,
      item.category,
      item.category_en,
      item.description,
      ...(item.anchors || []),
      ...(item.variables || []),
      ...(item.tags_zh || []),
      ...(item.tags_en || []),
    ].filter(Boolean).join(' ').toLowerCase();
  }
  return [
    item.id,
    item.title,
    item.title_zh,
    item.text,
    item.params,
    item.start_frame_prompt,
    ...(item.tags_zh || []),
    ...(item.tags_en || []),
    ...(item.use_cases || []),
    item.source?.repo,
  ].filter(Boolean).join(' ').toLowerCase();
}

const VALID_TARGET_CHANNELS = new Set(['mivo', 'mj-web']);

export function parseTarget(target) {
  if (!target) return null;
  const s = String(target).trim();
  const idx = s.lastIndexOf('-');
  if (idx <= 0 || idx === s.length - 1) {
    throw new Error(`非法 --target 参数「${target}」，格式须为 <通道>-<版本>（通道仅限 mivo / mj-web，如 mivo-8.2、mj-web-9）`);
  }
  const channel = s.slice(0, idx);
  const version = s.slice(idx + 1).trim();
  if (!VALID_TARGET_CHANNELS.has(channel) || !version) {
    throw new Error(`非法 --target 参数「${target}」：通道仅允许 mivo 或 mj-web，且版本不能为空`);
  }
  return { channel, version };
}

export function queryResources(
  queryText = '',
  {
    type = null,
    category = null,
    status = null,
    version = null,
    tag = null,
    hasPreview = false,
    limit = 10,
    rootDir = ROOT_DIR,
    target = null,
    includeBlocked = false,
    rules = null,
    publicRows = null,
  } = {},
) {
  if (type === 'ai_prompt') {
    if (category !== null && !AI_PROMPT_CATEGORIES.includes(category)) throw new Error('未知提示词分类');
    if (status !== null && !AI_PROMPT_STATUSES.includes(status)) throw new Error('未知实测结论');
    const keywords = queryText.toLowerCase().split(/\s+/).filter(Boolean);
    const rows = (publicRows ?? loadAllAiPrompts(rootDir)).filter((row) => {
      if (row.status !== (status ?? 'accepted') || (category && row.category !== category)) return false;
      const text = [row.title, row.text, row.short_summary, row.id].join(' ').toLowerCase();
      return keywords.every((word) => text.includes(word));
    }).sort((a, b) => b.benchmark.delta - a.benchmark.delta);
    return {
      total_matched: rows.length,
      results: rows.slice(0, limit).map((row) => ({ ...row, delta: row.benchmark.delta })),
    };
  }
  if (category !== null || status !== null) throw new Error('--category 和 --status 仅用于 --type ai_prompt');
  const isLexicon = type === 'lexicon';
  const items = publicRows ?? (isLexicon ? loadAllLexicon(rootDir) : loadAllCards(rootDir));
  const terms = String(queryText || '').trim().split(/\s+/).filter(Boolean);
  const expandedGroups = terms.map((t) => ({ raw: t.toLowerCase(), alts: expandTerm(t) }));
  const tagLower = tag ? String(tag).toLowerCase() : null;
  const parsedTarget = !isLexicon ? parseTarget(target) : null;

  let rejectedSrefVersions = new Set();
  const verifiedCardIds = new Set();
  if (parsedTarget) {
    const specPath = join(rootDir, 'docs/spec/00-overview.md');
    const r = rules || extractMjRules(existsSync(specPath) ? specPath : SPEC_OVERVIEW_PATH);
    rejectedSrefVersions = new Set((r.sref_version_rejects?.[parsedTarget.version] || []).map(String));
    const targetKey = parsedTarget.channel + '-' + parsedTarget.version;
    for (const item of items) {
      if (item.card_id && verifiedOn(item, targetKey)) verifiedCardIds.add(item.card_id);
    }
  }

  const scored = [];
  for (const item of items) {
    if (!isLexicon) {
      if (type && item.type !== type) continue;
      if (version && item.model_version !== version) continue;
      if (hasPreview && !item.preview) continue;
      if (tagLower) {
        const allTags = [...(item.tags_zh || []), ...(item.tags_en || []), ...(item.use_cases || [])]
          .map((x) => x.toLowerCase());
        if (!allTags.some((t) => t.includes(tagLower))) continue;
      }
    } else if (tagLower) {
      const cat = String(item.category || '').toLowerCase();
      if (!cat.includes(tagLower)) continue;
    }

    let compat = null;
    if (parsedTarget) {
      const sv = item.sref_version !== undefined && item.sref_version !== null
        ? String(item.sref_version)
        : null;
      if (sv !== null && rejectedSrefVersions.has(sv)) {
        compat = '不可用';
        if (!includeBlocked) continue;
      } else if (verifiedCardIds.has(item.id)) {
        compat = '已实测';
      } else if (sv !== null && sv === parsedTarget.version) {
        compat = '同版本样图';
      } else {
        compat = '未验证';
      }
    }

    const hay = buildHaystack(item, isLexicon);
    let score = 0;
    let matchedTerms = 0;
    for (const grp of expandedGroups) {
      if (hay.includes(grp.raw)) {
        score += 10;
        matchedTerms += 1;
      } else if (grp.alts.some((alt) => hay.includes(alt))) {
        score += 6;
        matchedTerms += 1;
      }
    }
    if (expandedGroups.length > 0 && matchedTerms === 0) continue;

    // Bonus for matching ALL query terms
    if (expandedGroups.length > 1 && matchedTerms === expandedGroups.length) score += 8;
    // Bonus for V9, mine, preview availability, and popularity
    if (!isLexicon) {
      if (/(?:^|\/)data\/mine\//.test(String(item._file || '').replace(/\\/g, '/'))) score += 6;
      if (item.model_version === 'v9') score += 4;
      if (item.preview) score += 3;
      if (item.favs > 0) score += Math.min(4, Math.log10(item.favs + 1));
      if (compat === '已实测') score += 8;
      else if (compat === '同版本样图') score += 5;
    }

    const clean = { ...item };
    delete clean._file;
    scored.push({ score, matchedTerms, compat, item: clean });
  }

  scored.sort((a, b) => (
    b.matchedTerms - a.matchedTerms
    || b.score - a.score
    || String(a.item.id).localeCompare(String(b.item.id))
  ));

  return {
    total_matched: scored.length,
    results: scored.slice(0, limit).map((x) => ({
      score: Number(x.score.toFixed(2)),
      ...x.item,
      ...(x.compat ? { compat: x.compat } : {}),
    })),
  };
}

export { queryKitRecipe };

function parseCli(argv) {
  const opts = {
    query: [],
    type: null,
    version: null,
    tag: null,
    hasPreview: false,
    limit: 10,
    json: false,
    target: null,
    includeBlocked: false,
    kit: null,
    use: null,
    kitsDir: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--type' && argv[i + 1]) opts.type = argv[++i];
    else if (a === '--category' || a === '--status') {
      if (!argv[i + 1] || argv[i + 1].startsWith('--')) throw new Error(a + ' 缺少参数');
      opts[a.slice(2)] = argv[++i];
    } else if (a === '--version' && argv[i + 1]) opts.version = argv[++i];
    else if (a === '--tag' && argv[i + 1]) opts.tag = argv[++i];
    else if (a === '--limit' && argv[i + 1]) opts.limit = Number(argv[++i]) || 10;
    else if (a === '--target') {
      if (i + 1 >= argv.length || !argv[i + 1].trim() || argv[i + 1].startsWith('--')) throw new Error('--target 缺少通道版本参数');
      opts.target = argv[++i];
    } else if (a === '--kit') {
      if (i + 1 >= argv.length || !argv[i + 1].trim() || argv[i + 1].startsWith('--')) throw new Error('--kit 缺少套装编号');
      opts.kit = argv[++i];
    } else if (a === '--use') {
      if (i + 1 >= argv.length || !argv[i + 1].trim() || argv[i + 1].startsWith('--')) throw new Error('--use 缺少用途名称');
      opts.use = argv[++i];
    } else if (a === '--kits-dir') {
      if (i + 1 >= argv.length || !argv[i + 1].trim() || argv[i + 1].startsWith('--')) throw new Error('--kits-dir 缺少目录路径');
      opts.kitsDir = argv[++i];
    } else if (a === '--include-blocked') opts.includeBlocked = true;
    else if (a === '--has-preview') opts.hasPreview = true;
    else if (a === '--json') opts.json = true;
    else opts.query.push(a);
  }
  return opts;
}

function main() {
  const rawArgs = process.argv.slice(2);
  const wantJson = rawArgs.includes('--json');
  try {
    const opts = parseCli(rawArgs);
    if (opts.use && !opts.kit) {
      throw new Error('使用 --use 时必须同时指定 --kit <套装编号>');
    }
    if (opts.kit) {
      const res = queryKitRecipe(opts.kit, {
        use: opts.use,
        target: opts.target,
        kitsDir: opts.kitsDir,
      });
      if (!res.ok) {
        if (opts.json) {
          console.log(JSON.stringify(res, null, 2));
        } else {
          console.error('[query] 风格套装查询失败：');
          for (const err of res.errors) console.error(`  ✗ ${err}`);
        }
        process.exit(1);
      }
      if (opts.json) {
        console.log(JSON.stringify(res, null, 2));
        return;
      }
      console.log(`风格套装：${res.name}（${res.kit}，项目：${res.project}，状态：${res.status}）`);
      console.log(`  通道：${res.target}`);
      if (res.use) {
        console.log(`  用途：${res.use}（${res.ar_flag}）`);
      } else {
        const usesSummary = Object.entries(res.uses || {}).map(([k, v]) => `${k} ${v.ar}`).join(' / ');
        console.log(`  用途：${usesSummary}`);
      }
      console.log(`  风格码：${res.sref_flag}`);
      console.log(`  参数：${res.params || '（无额外参数）'}`);
      if (res.ar_flag) console.log(`  画幅：${res.ar_flag}`);
      console.log(`  模板：${res.template}`);
      console.log(`  配方骨架：${res.skeleton}`);
      if (res.good_words.length > 0) console.log(`  好用词：${res.good_words.join('、')}`);
      if (res.avoid_words.length > 0) console.log(`  避用词：${res.avoid_words.join('、')}`);
      return;
    }

    const q = opts.query.join(' ');
    const out = queryResources(q, opts);
    if (opts.json) {
      console.log(JSON.stringify(out, null, 2));
      return;
    }
    console.log(`命中 ${out.total_matched} 条，展示前 ${out.results.length} 条（查询="${q}"${opts.type ? ` type=${opts.type}` : ''}${opts.version ? ` version=${opts.version}` : ''}${opts.target ? ` target=${opts.target}` : ''}）：\n`);
    for (const [idx, r] of out.results.entries()) {
      if (opts.type === 'ai_prompt') {
        console.log(idx + 1 + '. [' + r.category + ' | ' + r.status + ' | Δ ' + r.delta + '] ' + r.title);
        console.log(r.short_summary || '暂无摘要');
        console.log(r.text || '暂无正文');
        console.log('出处：' + (r.source_url || '上游未提供'));
        console.log('实测报告：' + r.report_url);
        continue;
      }
      if (opts.type === 'lexicon') {
        console.log(`${idx + 1}. [${r.category || '词条'}] ${r.term_zh || ''} / ${r.term_en || ''} (${r.source?.repo})`);
        if (r.description) console.log(`   ${r.description.slice(0, 120)}`);
        continue;
      }
      const tags = [...(r.tags_zh || []).slice(0, 4), ...(r.tags_en || []).slice(0, 4)].join(', ');
      const compatPrefix = r.compat ? `[兼容:${r.compat}] ` : '';
      console.log(`${compatPrefix}${idx + 1}. [${r.type}|${r.model_version}] ${r.id}${r.preview ? ` 🖼 ${r.preview}` : ''}`);
      if (r.title_zh || r.title) console.log(`   标题：${r.title_zh || r.title}`);
      if (r.params) console.log(`   参数：${r.params}`);
      if (r.text) console.log(`   正文：${r.text.replace(/\s+/g, ' ').slice(0, 140)}`);
      if (tags) console.log(`   标签：${tags}`);
      if (r.mj_job_url) console.log(`   作品页：${r.mj_job_url}`);
    }
  } catch (e) {
    if (wantJson) {
      console.log(JSON.stringify({ ok: false, errors: [e.message] }, null, 2));
    } else {
      console.error(`[query] 失败：${e.message}`);
    }
    process.exit(1);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main();
}
