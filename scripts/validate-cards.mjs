#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CARD_TYPES, MODEL_VERSIONS, ROOT_DIR, listJsonlFiles, readJsonl,
} from './lib/common.mjs';

export function validateCardRecord(card, { rootDir = ROOT_DIR, checkPreviewExists = true } = {}) {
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
  for (const field of ['tags_zh', 'tags_en', 'use_cases']) {
    if (!Array.isArray(card[field]) || card[field].some((x) => typeof x !== 'string')) {
      errors.push(`${id}: ${field} 须为字符串数组`);
    }
  }
  if (!card.source || typeof card.source !== 'object') {
    errors.push(`${id}: 缺少 source 对象`);
  } else {
    for (const key of ['repo', 'path', 'sha', 'url']) {
      if (typeof card.source[key] !== 'string' || !card.source[key]) {
        errors.push(`${id}: source.${key} 须为非空字符串`);
      }
    }
    if (!(card.source.license === null || typeof card.source.license === 'string')) {
      errors.push(`${id}: source.license 须为字符串或 null`);
    }
  }
  if (!(card.preview === null || typeof card.preview === 'string')) {
    errors.push(`${id}: preview 须为字符串或 null`);
  } else if (typeof card.preview === 'string' && card.preview.length > 0) {
    if (/^https?:\/\//i.test(card.preview)) {
      errors.push(`${id}: preview 必须是仓内相对路径，不得为外链 (${card.preview})`);
    } else if (checkPreviewExists && !existsSync(join(rootDir, card.preview))) {
      errors.push(`${id}: preview 文件不存在 (${card.preview})`);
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
  if (!entry.source || typeof entry.source.repo !== 'string') {
    errors.push(`${id}: 缺少 source.repo`);
  }
  return errors;
}

export function validateDataDir(rootDir = ROOT_DIR) {
  const errors = [];
  const seenCardIds = new Set();
  let cardCount = 0;
  let lexiconCount = 0;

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
        for (const err of validateCardRecord(row, { rootDir })) {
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

  return { errors, cardCount, lexiconCount };
}

function main() {
  const rootDir = process.argv[2] || ROOT_DIR;
  const { errors, cardCount, lexiconCount } = validateDataDir(rootDir);
  if (errors.length > 0) {
    console.error(`[validate-cards] 失败（展示前 ${errors.length} 处错误）：`);
    for (const err of errors) console.error(`  - ${err}`);
    process.exit(1);
  }
  console.log(`[validate-cards] 通过：资源卡 ${cardCount} 张，词条 ${lexiconCount} 条`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main();
}
