#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AI_PROMPT_CATEGORIES, AI_PROMPT_STATUSES,
  CARD_TYPES, MODEL_VERSIONS, ROOT_DIR, SPEC_OVERVIEW_PATH,
  extractMjRules, listJsonlFiles, readJsonl,
} from './lib/common.mjs';
import { preflightPrompt } from './preflight.mjs';

const VALID_PROVENANCE = new Set(['verbatim', 'inferred', 'reference_doc']);

/**
 * 判断路径或 URL pathname 是否把多个文件路径用 `+` 拼接成一个（#23）。
 * 仅作用于路径文本，不限制 URL 查询参数（如 `?q=light+blue`）或片段。
 */
export function hasConcatenatedSourcePath(pathStr) {
  const s = String(pathStr || '');
  if (!s.includes('+')) return false;
  if (/\.[a-z0-9]{1,8}\+/i.test(s)) return true;
  if (/[^+]\+[^+/\s][^+\s]*\.[a-z0-9]{1,8}(?:$|\+)/i.test(s)) return true;
  if (/(?:^|\/)[^+/\s]+\+[^+/\s]+\//i.test(s)) return true;
  if (/\s+\+\s+/.test(s)) return true;
  return false;
}

function parseAndValidateSourceUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return { ok: false, reason: '为空或非字符串' };
  }
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, reason: 'URL 格式非法' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, reason: `协议非法 (${parsed.protocol})` };
  }
  if (!parsed.hostname) {
    return { ok: false, reason: '缺少主机名' };
  }
  let decodedPath = parsed.pathname;
  try {
    decodedPath = decodeURIComponent(parsed.pathname);
  } catch {
    // Keep raw pathname if percent-encoding is malformed
  }
  if (hasConcatenatedSourcePath(decodedPath) || hasConcatenatedSourcePath(parsed.pathname)) {
    return { ok: false, reason: 'pathname 含多路径 + 拼接' };
  }
  return { ok: true, parsed, decodedPath };
}

function validateSourceFields(id, source, { requireSha = true, requireLicenseField = true } = {}) {
  const errors = [];
  if (!source || typeof source !== 'object') {
    errors.push(`${id}: 缺少 source 对象`);
    return errors;
  }
  const requiredKeys = requireSha ? ['repo', 'path', 'sha', 'url'] : ['repo', 'path', 'url'];
  for (const key of requiredKeys) {
    if (typeof source[key] !== 'string' || !source[key]) {
      errors.push(`${id}: source.${key} 须为非空字符串`);
    }
  }
  if (typeof source.path === 'string' && source.path && hasConcatenatedSourcePath(source.path)) {
    errors.push(`${id}: source.path 不得使用 + 拼接多文件 (${source.path})`);
  }
  if (typeof source.url === 'string' && source.url) {
    const check = parseAndValidateSourceUrl(source.url);
    if (!check.ok) {
      errors.push(`${id}: source.url 非法（${check.reason}：${source.url}）`);
    }
  }
  if (source.paths !== undefined) {
    if (!Array.isArray(source.paths) || source.paths.length === 0) {
      errors.push(`${id}: source.paths 须为非空字符串数组`);
    } else {
      for (const p of source.paths) {
        if (typeof p !== 'string' || !p || hasConcatenatedSourcePath(p)) {
          errors.push(`${id}: source.paths 含非法或拼接路径 (${p})`);
        }
      }
      if (typeof source.path === 'string' && !source.paths.includes(source.path)) {
        errors.push(`${id}: source.path (${source.path}) 未包含在 source.paths 中`);
      }
    }
  }
  if (source.urls !== undefined) {
    if (!Array.isArray(source.urls) || source.urls.length === 0) {
      errors.push(`${id}: source.urls 须为非空 URL 数组`);
    } else {
      const parsedUrls = [];
      for (const u of source.urls) {
        const check = parseAndValidateSourceUrl(u);
        if (!check.ok) {
          errors.push(`${id}: source.urls 含非法项（${check.reason}：${u}）`);
        } else {
          parsedUrls.push(check);
        }
      }
      if (typeof source.url === 'string' && !source.urls.includes(source.url)) {
        errors.push(`${id}: source.url (${source.url}) 未包含在 source.urls 中`);
      }
      if (Array.isArray(source.paths) && source.paths.length === source.urls.length && parsedUrls.length === source.urls.length) {
        for (let i = 0; i < source.paths.length; i++) {
          const normPath = String(source.paths[i]).replace(/^\/+/, '');
          const normDecoded = parsedUrls[i].decodedPath.replace(/^\/+/, '');
          if (!normDecoded.endsWith(normPath)) {
            errors.push(`${id}: source.urls[${i}] 路径与 source.paths[${i}] (${normPath}) 不匹配`);
          }
        }
      } else if (Array.isArray(source.paths) && source.paths.length !== source.urls.length) {
        errors.push(`${id}: source.paths (${source.paths.length}) 与 source.urls (${source.urls.length}) 长度不一致`);
      }
    }
  }
  if (requireLicenseField && !(source.license === null || typeof source.license === 'string')) {
    errors.push(`${id}: source.license 须为字符串或 null`);
  }
  return errors;
}

export function validateCardRecord(card, { rootDir = ROOT_DIR, checkPreviewExists = true, rules = null } = {}) {
  const errors = [];
  if (!card || typeof card !== 'object') return ['记录不是对象'];
  const id = card.id || '(missing-id)';
  if (typeof card.id !== 'string' || !card.id.trim()) errors.push(`${id}: 缺少 id`);
  if (!CARD_TYPES.includes(card.type)) errors.push(`${id}: 非法 type=${card.type}`);
  if (typeof card.text !== 'string') errors.push(`${id}: text 须为字符串`);
  if (typeof card.params !== 'string') errors.push(`${id}: params 须为字符串`);
  if (!MODEL_VERSIONS.includes(card.model_version)) {
    errors.push(`${id}: 非法 model_version=${card.model_version}`);
  }
  if (card.sref_version !== undefined) {
    const allowsSrefVersion = card.type === 'sref' || card.type === 'combo';
    if (!allowsSrefVersion) {
      if (card.sref_version !== null) {
        errors.push(`${id}: type=${card.type} 不允许设置非空 sref_version (${card.sref_version})`);
      }
    } else if (
      card.sref_version !== null
      && (typeof card.sref_version !== 'string' || !/^\d+(\.\d+)?$/.test(card.sref_version))
    ) {
      errors.push(`${id}: sref_version 须为 null 或形如 4 / 8.2 的数字串，收到 ${JSON.stringify(card.sref_version)}`);
    }
  }
  if (card.sref_version === '4') {
    if (card.model_version !== 'unknown') {
      errors.push(`${id}: sref_version=4 的旧版风格码 model_version 须为 unknown（实际 ${card.model_version}）`);
    }
    if (card.preview_note !== null && card.preview_note !== undefined && !String(card.preview_note).includes('旧版')) {
      errors.push(`${id}: sref_version=4 的旧版风格码 preview_note 须为 null 或包含「旧版」（实际 ${card.preview_note}）`);
    }
  }
  if (card.prompt_provenance !== undefined && !VALID_PROVENANCE.has(card.prompt_provenance)) {
    errors.push(`${id}: 非法 prompt_provenance=${card.prompt_provenance}`);
  }
  if (card.start_frame_prompt !== undefined && card.start_frame_prompt !== null && typeof card.start_frame_prompt !== 'string') {
    errors.push(`${id}: start_frame_prompt 须为字符串`);
  }
  for (const field of ['tags_zh', 'tags_en', 'use_cases']) {
    if (!Array.isArray(card[field]) || card[field].some((x) => typeof x !== 'string')) {
      errors.push(`${id}: ${field} 须为字符串数组`);
    }
  }
  errors.push(...validateSourceFields(id, card.source, { requireSha: true, requireLicenseField: true }));
  if (!(card.preview === null || typeof card.preview === 'string')) {
    errors.push(`${id}: preview 须为字符串或 null`);
  } else if (typeof card.preview === 'string' && card.preview.length > 0) {
    if (/^https?:\/\//i.test(card.preview)) {
      errors.push(`${id}: preview 必须是仓内相对路径，不得为外链 (${card.preview})`);
    } else if (checkPreviewExists && !existsSync(join(rootDir, card.preview))) {
      errors.push(`${id}: preview 文件不存在 (${card.preview})`);
    }
  }
  if (card.previews !== undefined) {
    if (!Array.isArray(card.previews) || card.previews.some((p) => typeof p !== 'string' || !p)) {
      errors.push(`${id}: previews 须为非空字符串数组`);
    } else {
      for (const p of card.previews) {
        if (/^https?:\/\//i.test(p)) {
          errors.push(`${id}: previews 不得含外链 (${p})`);
        } else if (checkPreviewExists && !existsSync(join(rootDir, p))) {
          errors.push(`${id}: previews 文件不存在 (${p})`);
        }
      }
    }
  }
  if (!(card.preview_note === null || card.preview_note === undefined || typeof card.preview_note === 'string')) {
    errors.push(`${id}: preview_note 须为字符串或 null`);
  }
  if (card.mj_job_url !== undefined && card.mj_job_url !== null && typeof card.mj_job_url !== 'string') {
    errors.push(`${id}: mj_job_url 须为字符串或 null`);
  }
  if (typeof card.verified_at !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(card.verified_at)) {
    errors.push(`${id}: verified_at 须为 YYYY-MM-DD`);
  }

  // Enforce every video_prompt card passes Video V1 preflight and is not a comment/CLI snippet (#15)
  if (card.type === 'video_prompt') {
    const trimmedText = String(card.text || '').trim();
    if (/^(?:#|\/\/)/.test(trimmedText)) {
      errors.push(`${id}: video_prompt 仅为注释行，不应入库为视频提示词`);
    }
    if (/\b(?:ffprobe|ffmpeg)\s+-/i.test(trimmedText)) {
      errors.push(`${id}: video_prompt 为命令行代码（ffprobe/ffmpeg），不应入库为视频提示词`);
    }
    if (rules) {
      const combined = `${card.text || ''} ${card.params || ''}`.trim();
      const res = preflightPrompt(combined, { video: true, rules });
      if (!res.ok) {
        errors.push(`${id}: video_prompt 未通过视频预检 (${res.errors[0]})`);
      }
    }
  }
  // Enforce every V9 verbatim card passes image preflight (#16)
  if (
    rules
    && card.model_version === 'v9'
    && card.prompt_provenance !== 'reference_doc'
    && card.prompt_provenance !== 'inferred'
    && ['prompt', 'sref', 'combo', 'profile'].includes(card.type)
  ) {
    const combined = `${card.text || ''} ${card.params || ''}`.trim();
    const res = preflightPrompt(combined, { rules });
    if (!res.ok) {
      errors.push(`${id}: V9 原文卡未通过图片预检 (${res.errors[0]})`);
    }
  }
  return errors;
}

export function validateLexiconRecord(entry) {
  const errors = [];
  if (!entry || typeof entry !== 'object') return ['词条不是对象'];
  const id = entry.id || '(missing-id)';
  if (typeof entry.id !== 'string' || !entry.id) errors.push(`${id}: 缺少 id`);
  if (typeof entry.term_en !== 'string' && typeof entry.term_zh !== 'string') {
    errors.push(`${id}: term_en 与 term_zh 至少须有一项`);
  }
  errors.push(...validateSourceFields(id, entry.source, { requireSha: false, requireLicenseField: false }));
  return errors;
}

export function validateAiPromptRecord(row) {
  const errors = [];
  if (!row || typeof row.id !== 'string' || !row.id.trim()) return ['缺少提示词 id'];
  if (row.type !== 'ai_prompt') errors.push('type 须为 ai_prompt');
  if (!AI_PROMPT_CATEGORIES.includes(row.category)) errors.push('无效 category');
  if (!AI_PROMPT_STATUSES.includes(row.status)) errors.push('无效 status');
  if (!Number.isFinite(row.benchmark?.delta)) errors.push('benchmark.delta 须为数字');
  if (!/^https:\/\/github\.com\/MagicLizi\/x-ai-prompts\/blob\/[a-f0-9]{40}\/benchmarks\/reports\/[\w.-]+\.md$/.test(row.report_url)) {
    errors.push('report_url 须指向上游固定提交的报告');
  }
  if (row.status === 'accepted' && !(typeof row.text === 'string' && row.text.trim()) && row.text_missing !== true) {
    errors.push('收录条缺 text 或 text_missing');
  }
  return errors.map((error) => row.id + ': ' + error);
}

export function validateDataDir(rootDir = ROOT_DIR) {
  const errors = [];
  const seenCardIds = new Set();
  let cardCount = 0;
  let lexiconCount = 0;
  let aiPromptCount = 0;
  const specPath = join(rootDir, 'docs/spec/00-overview.md');
  const rules = existsSync(specPath)
    ? extractMjRules(specPath)
    : (existsSync(SPEC_OVERVIEW_PATH) ? extractMjRules(SPEC_OVERVIEW_PATH) : null);

  for (const dir of [join(rootDir, 'data/mine'), join(rootDir, 'data/cards')]) {
    for (const file of listJsonlFiles(dir)) {
      let rows;
      try {
        rows = readJsonl(file);
      } catch (e) {
        errors.push(`${file}: JSONL 解析失败 (${e.message})`);
        continue;
      }
      for (const row of rows) {
        cardCount += 1;
        if (seenCardIds.has(row?.id)) {
          errors.push(`${file}: 重复卡 id=${row.id}`);
        } else if (row?.id) {
          seenCardIds.add(row.id);
        }
        for (const err of validateCardRecord(row, { rootDir, rules })) {
          errors.push(`${file}: ${err}`);
          if (errors.length >= 50) return { errors, cardCount, lexiconCount };
        }
      }
    }
  }

  for (const file of listJsonlFiles(join(rootDir, 'data/lexicon'))) {
    let rows;
    try {
      rows = readJsonl(file);
    } catch (e) {
      errors.push(`${file}: JSONL 解析失败 (${e.message})`);
      continue;
    }
    for (const row of rows) {
      lexiconCount += 1;
      for (const err of validateLexiconRecord(row)) {
        errors.push(`${file}: ${err}`);
        if (errors.length >= 50) return { errors, cardCount, lexiconCount };
      }
    }
  }

  const promptIds = new Set();
  for (const file of listJsonlFiles(join(rootDir, 'data/ai-prompts'))) {
    try {
      for (const row of readJsonl(file)) {
        aiPromptCount++;
        if (promptIds.has(row?.id)) errors.push(file + ': 重复提示词 id=' + row.id);
        promptIds.add(row?.id);
        for (const error of validateAiPromptRecord(row)) errors.push(file + ': ' + error);
      }
    } catch (e) {
      errors.push(file + ': JSONL 解析失败 (' + e.message + ')');
    }
  }
  return { errors, cardCount, lexiconCount, aiPromptCount };
}

function main() {
  const rootDir = process.argv[2] || ROOT_DIR;
  const { errors, cardCount, lexiconCount, aiPromptCount } = validateDataDir(rootDir);
  if (errors.length > 0) {
    console.error(`[validate-cards] 失败（展示前 ${errors.length} 处错误）：`);
    for (const err of errors) console.error(`  - ${err}`);
    process.exit(1);
  }
  console.log(`[validate-cards] 通过：资源卡 ${cardCount} 张，词条 ${lexiconCount} 条，AI 提示词 ${aiPromptCount} 条（含 video_prompt 全量预检）`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main();
}
