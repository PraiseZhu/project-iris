import { queryResources, expandTerm, buildHaystack } from '../../query.mjs';
import { appliesTo } from './schema.mjs';
import { CARD_TYPES } from '../common.mjs';
import { requireValid } from './sources.mjs';

export const types = [...CARD_TYPES, 'lexicon', 'ai_prompt', 'method'];
export function grams(text) {
  const chars = Array.from(text.toLowerCase());
  const keys = new Set(chars);
  for (let i = 1; i < chars.length; i++) keys.add(chars[i - 1] + chars[i]);
  return keys;
}

export function searchable({ item, type }) {
  if (type === 'method') return [item.title, ...item.goal, item.action, ...(item.aliases ?? [])].join(' ');
  if (type === 'ai_prompt') return [item.title, item.text, item.short_summary, item.id].join(' ');
  return buildHaystack(item, type === 'lexicon');
}

// 每个词取最短的候选表，最终仍由原文判定。无法安全分词时不裁剪。
export function candidates({ type, query = '' }, postings) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length || type === 'method' || /[\uD800-\uDFFF]/.test(query)) return null;
  const groups = words.map(word => {
    const union = new Set();
    for (const term of type === 'ai_prompt' ? [word] : expandTerm(word)) {
      let best;
      for (const gram of grams(term)) {
        const list = postings(gram);
        if (!best || list.length < best.length) best = list;
      }
      for (const index of best) union.add(index);
    }
    return union;
  });
  if (type === 'ai_prompt') return new Set([...groups[0]].filter(i => groups.every(g => g.has(i))));
  return new Set(groups.flatMap(g => [...g]));
}

function methods(rows, opts, relaxed = false) {
  const { stage, facts = [], query = '', channel, model } = opts;
  requireValid(Array.isArray(facts) && facts.every(x => typeof x === 'string'));
  const raw = query.toLowerCase().split(/\s+/).filter(Boolean);
  const words = relaxed ? [...new Set(raw.flatMap(expandTerm))].filter(x => !raw.includes(x)) : raw;
  let pending = false;
  const scored = [];
  for (const item of rows) {
    if (item.excludes.some(x => facts.includes(x)) || (stage && !item.stage.includes(stage))) continue;
    if ((channel && item.channels?.length && !item.channels.includes(channel)) ||
        (model && item.models?.length && !item.models.includes(model))) continue;
    const fields = [item.goal, item.stage, [item.action, item.title], item.aliases ?? []];
    const scores = fields.map(values => words.filter(word =>
      values.some(x => x.toLowerCase().includes(word) ||
        (/\p{Script=Han}/u.test(x) && x.length >= 2 && word.includes(x.toLowerCase())))).length);
    if (raw.length && !scores.some(Boolean)) continue;
    if (!appliesTo(item, { stage, facts }) || (item.channels?.length && !channel) || (item.models?.length && !model)) {
      pending = true;
      continue;
    }
    scored.push({ item, scores });
  }
  // 仅直接检索无结果时扩展一轮。阶段、能力、事实和禁项不参与扩展。
  if (!relaxed && !scored.length && !pending && words.some(word => expandTerm(word).length > 1)) {
    return methods(rows, opts, true);
  }
  scored.sort((a, b) => {
    for (let i = 0; i < a.scores.length; i++) {
      if (a.scores[i] !== b.scores[i]) return b.scores[i] - a.scores[i];
    }
    return a.item.id.localeCompare(b.item.id);
  });
  return { results: scored.map(x => x.item), pending: pending && !scored.length };
}

export function rank(rows, opts, rules) {
  if (opts.type === 'method') return methods(rows, opts);
  const { type, category, tag, version, hasPreview, target } = opts;
  return queryResources(opts.query, { type, category, tag, version, hasPreview, target,
    rules, publicRows: rows, limit: Infinity });
}

const excerpt = (value, n) => Array.from(value || '').slice(0, n).join('');
export function brief(item, ref) {
  const { type } = ref;
  const limits = type === 'method'
    ? [...item.requires.map(x => '需要：' + x), ...item.excludes.map(x => '排除：' + x),
      ...(item.channels ?? []).map(x => '通道：' + x), ...(item.models ?? []).map(x => '模型：' + x)]
    : [item.compat, item.source?.license || '仅供自用，复用前核对许可'].filter(Boolean);
  return { ref, title: excerpt(item.title_zh || item.title || item.term_zh || item.term_en || item.id, 48),
    summary: excerpt(item.summary || item.short_summary || item.description || item.text || item.term_en, 72),
    reason: type === 'method' ? item.goal.join('、') : item.compat || type, limits };
}

export function fit(generation, items, { compare, budget, limit } = {}, expand = false, pending = false, total = items.length) {
  const wide = expand || compare === true;
  const bytes = Math.min(budget ?? Infinity, wide ? 8192 : 2048);
  const count = Math.min(limit ?? Infinity, expand ? 2 : wide ? 10 : 3);
  requireValid(Number.isSafeInteger(bytes) && bytes >= 0 && Number.isSafeInteger(count) && count > 0);
  const result = { schema: 1, generation, status: pending ? 'pending' : 'ok',
    total, truncated: total > 0, items: [] };
  for (const item of items.slice(0, count)) {
    result.items.push(item);
    result.truncated = result.items.length < total;
    if (Buffer.byteLength(JSON.stringify(result)) + 1 > bytes) {
      result.items.pop();
      result.truncated = true;
      break;
    }
  }
  if ((!result.items.length && items.length) || Buffer.byteLength(JSON.stringify(result)) + 1 > bytes) {
    result.status = 'budget_exceeded';
  }
  return result;
}

export function regressed(group) {
  return ['coldMs', 'processMs'].map(key => {
    const old = group.old[key].p95;
    const measured = group.brief[key].p95;
    requireValid([old, measured].every(n => Number.isFinite(n) && n >= 0));
    return measured > old * 1.1 && measured - old > 10;
  }).some(Boolean);
}

// 只返回召回选择，不接受外部路径、授权条件或预先填好的结论。
export function fallbackGroups(report, generation, expected) {
  requireValid(report.status === 'ok' && report.generation === generation &&
    report.warmup === 3 && report.runs === 30 && Array.isArray(report.groups) && report.groups.length === 5);
  for (const [i, group] of report.groups.entries()) {
    requireValid(group.type === expected[i].type && group.query === expected[i].query);
  }
  return report.groups.filter(regressed).map(({ type, query }) => ({ type, query }));
}
