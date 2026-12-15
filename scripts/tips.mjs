#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ROOT_DIR, SPEC_OVERVIEW_PATH, extractMjRules, listJsonlFiles,
} from './lib/common.mjs';

export const TIPS_GUIDE_PATH = join(ROOT_DIR, 'docs/guide/tips.md');
export const VALID_TIP_STATUSES = Object.freeze(['待实测', '已实测', '已推翻']);
export const VALID_TIP_VERDICTS = Object.freeze(['有效', '无效']);

const VALID_STATUS_SET = new Set(VALID_TIP_STATUSES);
const VALID_VERDICT_SET = new Set(VALID_TIP_VERDICTS);
const TIP_ID_RE = /^T[1-9]\d*$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const QUOTED_TEXT_RE = /"[^"]*\S[^"]*"|“[^”]*\S[^”]*”/;
const ALLOWED_TRIGGER_KEYS = new Set([
  'any_of',
  'has_any_flag',
  'has_all_flags',
  'without_flags',
  'body_has_quotes',
  'body_regex',
  'not_body_regex',
  'min_body_words',
  'max_body_words',
]);

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

export function extractMjTips(tipsPath = TIPS_GUIDE_PATH) {
  if (!existsSync(tipsPath)) {
    throw new Error(`找不到选用建议文件：${tipsPath}`);
  }
  const md = readFileSync(tipsPath, 'utf8');
  const match = md.match(/```json\s+mj-tips\s*\r?\n([\s\S]*?)\r?\n```/);
  if (!match) {
    throw new Error(`未在 ${tipsPath} 中找到 \`\`\`json mj-tips 代码块`);
  }
  return JSON.parse(match[1]);
}

export function parseTipTarget(target) {
  if (typeof target !== 'string') return null;
  if (!target || /\s/.test(target)) return null;
  if (target.startsWith('mj-web-')) {
    const version = target.slice('mj-web-'.length);
    return version ? { channel: 'mj-web', version } : null;
  }
  if (target.startsWith('mivo-')) {
    const version = target.slice('mivo-'.length);
    return version ? { channel: 'mivo', version } : null;
  }
  return null;
}

function getKnownVersionsByChannel(rules) {
  const imageVersions = Object.keys(rules?.versions || {});
  const videoVersion = rules?.video?.model_version || null;
  const mjWebVersions = new Set(imageVersions);
  if (videoVersion) mjWebVersions.add(videoVersion);
  const mivoVersions = new Set(imageVersions);
  return {
    'mj-web': mjWebVersions,
    mivo: mivoVersions,
  };
}

function validateTriggerNode(node, label, errors, depth = 0) {
  if (!isPlainObject(node)) {
    errors.push(`${label}: trigger 须为对象`);
    return;
  }
  if (depth > 4) {
    errors.push(`${label}: trigger 嵌套层级过深`);
    return;
  }
  const keys = Object.keys(node);
  if (keys.length === 0) {
    errors.push(`${label}: trigger 不能为空对象`);
    return;
  }
  for (const k of keys) {
    if (!ALLOWED_TRIGGER_KEYS.has(k)) {
      errors.push(`${label}: trigger 含不认识的字段「${k}」`);
    }
  }
  if ('any_of' in node) {
    if (!Array.isArray(node.any_of) || node.any_of.length === 0) {
      errors.push(`${label}: trigger.any_of 须为非空数组`);
    } else {
      node.any_of.forEach((sub, idx) => {
        validateTriggerNode(sub, `${label}.any_of[${idx}]`, errors, depth + 1);
      });
    }
  }
  for (const flagKey of ['has_any_flag', 'has_all_flags', 'without_flags']) {
    if (flagKey in node) {
      const val = node[flagKey];
      if (!Array.isArray(val) || val.length === 0 || val.some((f) => typeof f !== 'string' || !f.startsWith('--'))) {
        errors.push(`${label}: trigger.${flagKey} 须为以 -- 开头的非空字符串数组`);
      }
    }
  }
  if ('body_has_quotes' in node && typeof node.body_has_quotes !== 'boolean') {
    errors.push(`${label}: trigger.body_has_quotes 须为布尔值`);
  }
  for (const regexKey of ['body_regex', 'not_body_regex']) {
    if (regexKey in node) {
      if (typeof node[regexKey] !== 'string' || !node[regexKey].trim()) {
        errors.push(`${label}: trigger.${regexKey} 须为非空正则字符串`);
      } else {
        try {
          // eslint-disable-next-line no-new
          new RegExp(node[regexKey], 'i');
        } catch (e) {
          errors.push(`${label}: trigger.${regexKey} 正则非法（${e.message}）`);
        }
      }
    }
  }
  for (const numKey of ['min_body_words', 'max_body_words']) {
    if (numKey in node) {
      if (typeof node[numKey] !== 'number' || !Number.isFinite(node[numKey]) || node[numKey] < 0) {
        errors.push(`${label}: trigger.${numKey} 须为非负数字`);
      }
    }
  }
}

export function validateTipsData(data, { rules = null, specPath = SPEC_OVERVIEW_PATH } = {}) {
  const errors = [];
  if (!isPlainObject(data)) {
    return { ok: false, errors: ['mj-tips 顶层须为 JSON 对象'], tipsCount: 0 };
  }
  if (!Number.isInteger(data.schema_version) || data.schema_version < 1) {
    errors.push(`mj-tips 缺少合法的 schema_version（收到 ${JSON.stringify(data.schema_version)}）`);
  }
  if (data.updated_at !== undefined && (typeof data.updated_at !== 'string' || !ISO_DATE_RE.test(data.updated_at))) {
    errors.push(`mj-tips updated_at 须为 YYYY-MM-DD（收到 ${JSON.stringify(data.updated_at)}）`);
  }
  if (!Array.isArray(data.tips) || data.tips.length === 0) {
    errors.push('mj-tips.tips 须为非空数组');
    return { ok: false, errors, tipsCount: 0 };
  }

  const r = rules || extractMjRules(specPath);
  const knownByChannel = getKnownVersionsByChannel(r);
  const seenIds = new Set();

  data.tips.forEach((tip, index) => {
    const hasStringId = isPlainObject(tip) && typeof tip.id === 'string';
    const rawId = hasStringId ? tip.id : null;
    const displayId = hasStringId && tip.id.trim() ? tip.id.trim() : null;
    const label = displayId ? `第 ${index + 1} 条（${displayId}）` : `第 ${index + 1} 条`;

    if (!isPlainObject(tip)) {
      errors.push(`${label}: 建议项须为对象`);
      return;
    }

    if (!rawId || !rawId.trim()) {
      errors.push(`${label}: 缺少必填字段 id`);
    } else if (rawId !== rawId.trim() || !TIP_ID_RE.test(rawId)) {
      errors.push(`${label}: id 格式非法（不得含空白且须形如 T1、T2，收到 ${JSON.stringify(rawId)}）`);
    } else if (seenIds.has(rawId)) {
      errors.push(`${label}: 存在重复 id「${rawId}」`);
    } else {
      seenIds.add(rawId);
    }

    if (typeof tip.text !== 'string' || !tip.text.trim()) {
      errors.push(`${label}: 缺少必填一句话内容 text`);
    }

    if (!Array.isArray(tip.applies_to) || tip.applies_to.length === 0) {
      errors.push(`${label}: applies_to 须为非空数组（如 ["mj-web-9"]）`);
    } else {
      for (const target of tip.applies_to) {
        if (typeof target !== 'string' || !target.trim()) {
          errors.push(`${label}: applies_to 含空值或非字符串（${JSON.stringify(target)}）`);
          continue;
        }
        const parsed = parseTipTarget(target);
        if (!parsed) {
          errors.push(`${label}: applies_to 含不认识的适用通道版本「${target}」（格式须为 mj-web-<版本> 或 mivo-<版本>）`);
          continue;
        }
        const allowedVersions = knownByChannel[parsed.channel];
        if (!allowedVersions || !allowedVersions.has(parsed.version)) {
          const validList = allowedVersions ? [...allowedVersions].map((v) => `${parsed.channel}-${v}`).join(' / ') : '';
          errors.push(`${label}: applies_to 含不认识的适用版本「${target}」（当前 ${parsed.channel} 可用：[${validList}]）`);
        }
      }
    }

    if (!isPlainObject(tip.source)) {
      errors.push(`${label}: 缺少 source 对象（须含 url 与 date）`);
    } else {
      if (typeof tip.source.url !== 'string' || !tip.source.url.trim()) {
        errors.push(`${label}: source.url 须为非空 URL`);
      } else {
        try {
          const u = new URL(tip.source.url);
          if (u.protocol !== 'http:' && u.protocol !== 'https:') {
            errors.push(`${label}: source.url 协议须为 http/https（收到 ${tip.source.url}）`);
          }
        } catch {
          errors.push(`${label}: source.url 格式非法（收到 ${tip.source.url}）`);
        }
      }
      if (typeof tip.source.date !== 'string' || !ISO_DATE_RE.test(tip.source.date)) {
        errors.push(`${label}: source.date 须为 YYYY-MM-DD（收到 ${JSON.stringify(tip.source.date)}）`);
      }
    }

    if (typeof tip.status !== 'string' || !VALID_STATUS_SET.has(tip.status)) {
      errors.push(
        `${label}: status 非法（收到 ${JSON.stringify(tip.status)}），仅允许：${VALID_TIP_STATUSES.join(' / ')}`,
      );
    }

    validateTriggerNode(tip.trigger, label, errors);
  });

  return { ok: errors.length === 0, errors, tipsCount: data.tips.length };
}

export function validateTipsFile(tipsPath = TIPS_GUIDE_PATH, { rules = null, specPath = SPEC_OVERVIEW_PATH } = {}) {
  let data;
  try {
    data = extractMjTips(tipsPath);
  } catch (e) {
    return { ok: false, errors: [e.message], tipsCount: 0 };
  }
  return validateTipsData(data, { rules, specPath });
}

export function countBodyWords(body) {
  const withoutUrls = String(body || '').replace(/https?:\/\/\S+/gi, ' ');
  const cjkMatches = withoutUrls.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g);
  const cjkCount = cjkMatches ? cjkMatches.length : 0;
  const nonCjk = withoutUrls.replace(/[\u4e00-\u9fff\u3400-\u4dbf]/g, ' ');
  const latinWords = nonCjk
    .split(/\s+/)
    .map((w) => w.replace(/^[^a-zA-Z0-9]+|[^a-zA-Z0-9]+$/g, ''))
    .filter(Boolean)
    .length;
  return latinWords + Math.ceil(cjkCount / 2);
}

function matchTriggerNode(node, ctx, depth = 0) {
  if (!isPlainObject(node) || depth > 4) return false;
  const keys = Object.keys(node);
  if (keys.length === 0) return false;
  for (const k of keys) {
    if (!ALLOWED_TRIGGER_KEYS.has(k)) return false;
  }

  if ('any_of' in node) {
    if (!Array.isArray(node.any_of) || node.any_of.length === 0) return false;
    const anyMatched = node.any_of.some((sub) => matchTriggerNode(sub, ctx, depth + 1));
    if (!anyMatched) return false;
  }
  if ('has_any_flag' in node) {
    if (!Array.isArray(node.has_any_flag) || node.has_any_flag.length === 0) return false;
    if (node.has_any_flag.some((f) => typeof f !== 'string' || !f.startsWith('--'))) return false;
    const ok = node.has_any_flag.some((f) => ctx.flagSet.has(f.toLowerCase()));
    if (!ok) return false;
  }
  if ('has_all_flags' in node) {
    if (!Array.isArray(node.has_all_flags) || node.has_all_flags.length === 0) return false;
    if (node.has_all_flags.some((f) => typeof f !== 'string' || !f.startsWith('--'))) return false;
    const ok = node.has_all_flags.every((f) => ctx.flagSet.has(f.toLowerCase()));
    if (!ok) return false;
  }
  if ('without_flags' in node) {
    if (!Array.isArray(node.without_flags) || node.without_flags.length === 0) return false;
    if (node.without_flags.some((f) => typeof f !== 'string' || !f.startsWith('--'))) return false;
    const hasForbidden = node.without_flags.some((f) => ctx.flagSet.has(f.toLowerCase()));
    if (hasForbidden) return false;
  }
  if ('body_has_quotes' in node) {
    if (typeof node.body_has_quotes !== 'boolean') return false;
    if (ctx.bodyHasQuotes !== node.body_has_quotes) return false;
  }
  if ('body_regex' in node) {
    if (typeof node.body_regex !== 'string' || !node.body_regex.trim()) return false;
    let re;
    try {
      re = new RegExp(node.body_regex, 'i');
    } catch {
      return false;
    }
    if (!re.test(ctx.body)) return false;
  }
  if ('not_body_regex' in node) {
    if (typeof node.not_body_regex !== 'string' || !node.not_body_regex.trim()) return false;
    let re;
    try {
      re = new RegExp(node.not_body_regex, 'i');
    } catch {
      return false;
    }
    if (re.test(ctx.body)) return false;
  }
  if ('min_body_words' in node) {
    if (typeof node.min_body_words !== 'number' || !Number.isFinite(node.min_body_words) || node.min_body_words < 0) {
      return false;
    }
    if (ctx.bodyWords < node.min_body_words) return false;
  }
  if ('max_body_words' in node) {
    if (typeof node.max_body_words !== 'number' || !Number.isFinite(node.max_body_words) || node.max_body_words < 0) {
      return false;
    }
    if (ctx.bodyWords > node.max_body_words) return false;
  }
  return true;
}

function isUsableRuntimeTip(tip) {
  if (!isPlainObject(tip)) return false;
  if (typeof tip.id !== 'string' || !tip.id.length || /\s/.test(tip.id)) return false;
  if (typeof tip.text !== 'string' || !tip.text.trim()) return false;
  if (typeof tip.status !== 'string' || !VALID_STATUS_SET.has(tip.status)) return false;
  if (tip.status === '已推翻') return false;
  if (!Array.isArray(tip.applies_to) || tip.applies_to.length === 0) return false;
  const triggerErrors = [];
  validateTriggerNode(tip.trigger, tip.id, triggerErrors);
  if (triggerErrors.length > 0) return false;
  return true;
}

export function evaluateTips({
  body = '',
  tokens = [],
  channel = 'mj-web',
  versionKey = null,
  tipsData = undefined,
  tipsPath = TIPS_GUIDE_PATH,
} = {}) {
  if (!channel || !versionKey) return [];
  let data = tipsData;
  if (data === null) return [];
  if (data === undefined) {
    try {
      if (typeof tipsPath !== 'string' || !tipsPath || !existsSync(tipsPath)) return [];
      data = extractMjTips(tipsPath);
    } catch {
      return [];
    }
  }
  let tipsList;
  try {
    tipsList = Array.isArray(data) ? data : (Array.isArray(data?.tips) ? data.tips : []);
  } catch {
    return [];
  }
  if (tipsList.length === 0) return [];

  const targetKey = `${channel}-${versionKey}`;
  const flagSet = new Set(
    (tokens || [])
      .map((t) => (typeof t === 'string' ? t.toLowerCase() : t?.flag?.toLowerCase()))
      .filter(Boolean),
  );
  const cleanedBody = String(body || '').replace(/https?:\/\/\S+/gi, ' ').trim();
  const ctx = {
    body: cleanedBody,
    flagSet,
    bodyHasQuotes: QUOTED_TEXT_RE.test(cleanedBody),
    bodyWords: countBodyWords(cleanedBody),
  };

  const hints = [];
  for (const tip of tipsList) {
    try {
      if (!isUsableRuntimeTip(tip)) continue;
      if (!tip.applies_to.includes(targetKey)) continue;
      if (matchTriggerNode(tip.trigger, ctx)) {
        hints.push({
          id: tip.id,
          text: tip.text,
          status: tip.status,
        });
      }
    } catch {
      // Skip malformed tip entry so tips never break or alter preflight outcome
    }
  }
  return hints;
}

function readJsonlSafe(filePath) {
  const rows = [];
  let raw;
  try {
    raw = readFileSync(filePath, 'utf8');
  } catch {
    return rows;
  }
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      rows.push(JSON.parse(trimmed));
    } catch {
      // Skip malformed JSONL line without failing read-only report
    }
  }
  return rows;
}

function collectFeedbackRecords(rootDir) {
  const records = [];
  const seenIds = new Set();

  const pushRecord = (rec, source) => {
    if (!isPlainObject(rec)) return;
    if (typeof rec.id === 'string' && rec.id.trim()) {
      if (seenIds.has(rec.id)) return;
      seenIds.add(rec.id);
    }
    records.push({ record: rec, source });
  };

  const mineDir = join(rootDir, 'data/mine');
  if (existsSync(mineDir)) {
    for (const file of listJsonlFiles(mineDir)) {
      for (const item of readJsonlSafe(file)) {
        pushRecord(item, file);
      }
    }
  }

  const inboxDir = join(rootDir, 'inbox');
  if (existsSync(inboxDir)) {
    for (const dirent of readdirSync(inboxDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (dirent.name.startsWith('.')) continue;
      const fullPath = join(inboxDir, dirent.name);
      if (dirent.isDirectory()) {
        const entryFile = join(fullPath, 'entry.json');
        if (existsSync(entryFile)) {
          try {
            pushRecord(JSON.parse(readFileSync(entryFile, 'utf8')), entryFile);
          } catch {
            // Skip malformed incomplete inbox entry without modifying disk
          }
        }
      } else if (dirent.isFile() && dirent.name.endsWith('.json')) {
        try {
          const parsed = JSON.parse(readFileSync(fullPath, 'utf8'));
          if (Array.isArray(parsed)) {
            for (const item of parsed) pushRecord(item, fullPath);
          } else {
            pushRecord(parsed, fullPath);
          }
        } catch {
          // Skip malformed file without modifying disk
        }
      } else if (dirent.isFile() && dirent.name.endsWith('.jsonl')) {
        for (const item of readJsonlSafe(fullPath)) pushRecord(item, fullPath);
      }
    }
  }

  return records;
}

export function buildTipsReport({
  rootDir = ROOT_DIR,
  tipsPath = null,
} = {}) {
  const resolvedTipsPath = tipsPath
    || (existsSync(join(rootDir, 'docs/guide/tips.md')) ? join(rootDir, 'docs/guide/tips.md') : TIPS_GUIDE_PATH);
  const data = extractMjTips(resolvedTipsPath);
  const statsMap = new Map();

  for (const tip of data.tips || []) {
    statsMap.set(tip.id, {
      id: tip.id,
      text: tip.text,
      status: tip.status,
      applies_to: tip.applies_to || [],
      effective: 0,
      ineffective: 0,
      total: 0,
      action: '样本不足',
    });
  }

  const unknownTipCounts = new Map();
  const feedbackRecords = collectFeedbackRecords(rootDir);
  let matchedRecords = 0;

  for (const { record } of feedbackRecords) {
    const tipId = typeof record.tip === 'string' ? record.tip.trim() : '';
    const verdict = typeof record.verdict === 'string' ? record.verdict.trim() : '';
    if (!tipId || !VALID_VERDICT_SET.has(verdict)) continue;
    matchedRecords += 1;
    let bucket = statsMap.get(tipId);
    if (!bucket) {
      if (!unknownTipCounts.has(tipId)) {
        unknownTipCounts.set(tipId, { id: tipId, effective: 0, ineffective: 0, total: 0 });
      }
      bucket = unknownTipCounts.get(tipId);
    }
    if (verdict === '有效') bucket.effective += 1;
    else bucket.ineffective += 1;
    bucket.total += 1;
  }

  const items = [];
  const recommendations = [];
  for (const item of statsMap.values()) {
    if (item.status === '已推翻') {
      item.action = (item.effective >= 2 && item.ineffective === 0) ? '待复核' : '维持已推翻';
    } else if (item.ineffective > 0) {
      item.action = '待复核';
    } else if (item.effective >= 2) {
      item.action = item.status === '已实测' ? '维持已实测' : '建议改已实测';
    } else {
      item.action = item.status === '已实测' ? '维持已实测' : '样本不足';
    }
    items.push(item);
    if (item.action === '建议改已实测' || item.action === '待复核') {
      recommendations.push({
        id: item.id,
        status: item.status,
        effective: item.effective,
        ineffective: item.ineffective,
        action: item.action,
      });
    }
  }

  return {
    tips_path: resolvedTipsPath,
    records_scanned: feedbackRecords.length,
    tip_records: matchedRecords,
    items,
    recommendations,
    unknown_tips: [...unknownTipCounts.values()],
  };
}

function parseArgs(argv) {
  const cmd = argv[0] || '';
  const opts = {
    cmd,
    tipsPath: null,
    rootDir: ROOT_DIR,
    json: false,
  };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') opts.json = true;
    else if (a === '--tips') {
      if (i + 1 >= argv.length || argv[i + 1].startsWith('--')) {
        throw new Error('--tips 缺少路径参数');
      }
      opts.tipsPath = argv[++i];
    } else if (a === '--root') {
      if (i + 1 >= argv.length || argv[i + 1].startsWith('--')) {
        throw new Error('--root 缺少目录参数');
      }
      opts.rootDir = argv[++i];
    } else if (!a.startsWith('-') && cmd === 'validate' && !opts.tipsPath) opts.tipsPath = a;
  }
  return opts;
}

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`[tips] 参数错误：${e.message}`);
    process.exit(1);
  }
  if (opts.cmd === 'validate') {
    const targetPath = opts.tipsPath || TIPS_GUIDE_PATH;
    const res = validateTipsFile(targetPath);
    if (opts.json) {
      console.log(JSON.stringify(res, null, 2));
    } else if (res.ok) {
      console.log(`[tips] 校验通过：共 ${res.tipsCount} 条选用建议（${targetPath}）`);
    } else {
      console.error(`[tips] 校验失败（${res.errors.length} 处错误）：`);
      for (const e of res.errors) console.error(`  - ${e}`);
    }
    process.exit(res.ok ? 0 : 1);
  }

  if (opts.cmd === 'report') {
    let report;
    try {
      report = buildTipsReport({ rootDir: opts.rootDir, tipsPath: opts.tipsPath });
    } catch (e) {
      console.error(`[tips] 统计失败：${e.message}`);
      process.exit(1);
    }
    if (opts.json) {
      console.log(JSON.stringify(report, null, 2));
      process.exit(0);
    }
    console.log(`[tips] 实测统计（共扫描 ${report.records_scanned} 条记录，含建议评价 ${report.tip_records} 条）：`);
    for (const item of report.items) {
      console.log(
        `  - ${item.id}（当前：${item.status}）| 有效=${item.effective}，无效=${item.ineffective} | 结论：${item.action}`,
      );
    }
    if (report.recommendations.length > 0) {
      console.log('\n[tips] 建议改状态清单：');
      for (const rec of report.recommendations) {
        console.log(`  - ${rec.id}：${rec.action}（当前 ${rec.status}，有效 ${rec.effective} 次，无效 ${rec.ineffective} 次）`);
      }
    } else {
      console.log('\n[tips] 建议改状态清单：无');
    }
    if (report.unknown_tips.length > 0) {
      console.log('\n[tips] 未在 mj-tips 中登记的编号：');
      for (const u of report.unknown_tips) {
        console.log(`  - ${u.id}：有效=${u.effective}，无效=${u.ineffective}`);
      }
    }
    process.exit(0);
  }

  console.error('用法：node scripts/tips.mjs <validate|report> [--tips <路径>] [--root <目录>] [--json]');
  process.exit(1);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main();
}
