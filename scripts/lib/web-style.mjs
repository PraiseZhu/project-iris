import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { ROOT_DIR, SPEC_OVERVIEW_PATH, extractMjRules } from './common.mjs';
import { parseKitChannelTarget, queryKitRecipe } from '../kits.mjs';
import { buildCardsSrefIndex } from '../preflight.mjs';
import { queryResources } from '../query.mjs';

// 上游卡片可能混有旧版本参数、链接和推广文字。只接受一组连续的数字风格码。
function cardSrefFlag(card, version, rejected, rootDir) {
  const tokens = String(card.params || '').trim().split(/\s+/);
  const flags = tokens.map((t) => t.toLowerCase());
  const start = flags.indexOf('--sref');
  if (start < 0 || start !== flags.lastIndexOf('--sref')) {
    throw new Error(`风格卡「${card.id}」必须恰好包含一组 --sref`);
  }
  if (rejected.includes(String(card.sref_version))
    || flags.some((flag, i) => flag === '--sv' && rejected.includes(tokens[i + 1]))) {
    throw new Error(`风格卡「${card.id}」的 --sv 与目标版本不兼容`);
  }
  const codes = new Map();
  for (const token of tokens.slice(start + 1)) {
    if (token.startsWith('--')) break;
    const match = /^(\d+)(?:::(\d+(?:\.\d+)?|\.\d+))?$/.exec(token);
    if (!match) {
      if (/^[+\d.:-]|^random$/i.test(token)) throw new Error(`风格卡「${card.id}」风格码或权重无效`);
      break;
    }
    const [, code, weight = '1'] = match;
    if (!Number.isFinite(Number(weight)) || Number(weight) <= 0) {
      throw new Error(`风格卡「${card.id}」权重须为正数`);
    }
    if (codes.has(code)) throw new Error(`风格卡「${card.id}」风格码 ${code} 重复`);
    codes.set(code, token);
  }
  if (!codes.size) throw new Error(`风格卡「${card.id}」缺少数字风格码`);
  // 同一旧码可能也出现在未标版本的组合卡里。仅有目标版本证据时才优先采用它。
  if (rejected.length) {
    const cardsIndex = buildCardsSrefIndex(rootDir, { readParamVersion: true });
    for (const code of codes.keys()) {
      const versions = (cardsIndex.get(code) || []).map((entry) => String(entry.sref_version));
      if (!versions.includes(version) && versions.some((v) => rejected.includes(v))) {
        throw new Error(`风格卡「${card.id}」中风格码 ${code} 与目标版本不兼容`);
      }
    }
  }
  return '--sref ' + [...codes.values()].join(' ');
}

export function selectWebStyle({ card, kit, use, target, edit = false, rootDir = ROOT_DIR, rules } = {}) {
  if (card != null && kit != null) throw new Error('--card 和 --kit 不能同时指定');
  if (use != null && kit == null) throw new Error('--use 需要同时指定 --kit');
  if (card == null && kit == null && target == null) return null;
  const parsed = parseKitChannelTarget(target);
  const specPath = join(rootDir, 'docs/spec/00-overview.md');
  const r = rules || extractMjRules(existsSync(specPath) ? specPath : SPEC_OVERVIEW_PATH);
  if (parsed?.channel !== 'mj-web' || !Object.hasOwn(r.versions, parsed.version)) {
    throw new Error('请选择规则库中已有的网页通道和版本，如 mj-web-9');
  }
  // 套装仍按用户所选通道取用，风格兼容性按实际编辑模型校验。
  const engine = edit ? r.channels['mj-web'].versions[parsed.version].edit_model : parsed.version;
  const rejected = (r.sref_version_rejects?.[engine] || []).map(String);
  if (kit != null) {
    const recipe = queryKitRecipe(kit, { target, use, rootDir, rules: r });
    if (!recipe.ok) throw new Error(recipe.errors.join('；'));
    if (rejected.length) {
      const index = buildCardsSrefIndex(rootDir, { readParamVersion: true });
      for (const item of recipe.sref) {
        const selected = item.card_id && index.get(item.code)?.find((entry) => entry.card_id === item.card_id);
        if (rejected.includes(item.sref_version) || rejected.includes(String(selected?.sref_version))) {
          throw new Error('套装风格码 ' + item.code + ' 与模型 ' + engine + ' 不兼容');
        }
      }
    }
    const { sref_flag, params, ar } = recipe;
    return { card: null, kit: recipe, sref_flag, params, ar };
  }
  if (card == null) return null;
  if (typeof card !== 'string' || !card.trim()) throw new Error('--card 缺少风格卡编号');
  const matches = queryResources(card, {
    target, includeBlocked: true, limit: Infinity, rootDir, rules: r,
  }).results.filter((item) => item.id === card);
  if (matches.length !== 1) throw new Error(`风格卡编号「${card}」不存在或不唯一`);
  const hit = matches[0];
  if (hit.type !== 'sref') throw new Error(`卡片「${card}」的类型必须是 sref`);
  if (hit.compat === '不可用') throw new Error(`风格卡「${card}」与 ${target} 不兼容`);
  return {
    card: { id: hit.id, title: hit.title_zh || hit.title || hit.id, compat: hit.compat, preview: hit.preview || null },
    kit: null,
    sref_flag: cardSrefFlag(hit, engine, rejected, rootDir),
    params: '',
    ar: null,
  };
}
