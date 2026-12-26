#!/usr/bin/env node
import { verifiedOn } from './lib/media-recipe-source.mjs';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ROOT_DIR, SPEC_OVERVIEW_PATH, extractMjRules, loadAllCards,
} from './lib/common.mjs';

export const KITS_DIR = join(ROOT_DIR, 'data/kits');
export const VALID_KIT_STATUSES = Object.freeze(['草稿', '已实测', '锁定']);
export const KIT_ID_RE = /^[a-z0-9][a-z0-9_-]{1,63}$/;

const VALID_STATUS_SET = new Set(VALID_KIT_STATUSES);
const VALID_CHANNELS = new Set(['mivo', 'mj-web']);
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SREF_CODE_RE = /^\d+$/;
const RATIO_RE = /^(\d+):(\d+)$/;
const MINE_REF_RE = /^mine-[a-z0-9][a-z0-9-]*$/;
const MIVO_TASK_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EXTERNAL_LINK_RE = /(?:https?:\/\/|ftp:\/\/|file:\/\/|data:|\/\/[^\s]+|\bwww\.[^\s]+|\.(?:png|jpe?g|webp|gif|bmp|svg)(?=$|[^a-z0-9_]))/i;
const FORBIDDEN_CHANNEL_PARAM_FLAGS = new Set(['--sref', '--ar', '--aspect', '--v', '--version', '--niji']);
const ALLOWED_EXAMPLE_KEYS = new Set(['ref', 'note']);

function hasPermutationSyntax(rawText) {
  const s = String(rawText || '');
  const stack = [];
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '\\') {
      i += 1;
      continue;
    }
    if (ch === '{') stack.push({ hasComma: false });
    else if (ch === ',') {
      if (stack.length > 0) stack[stack.length - 1].hasComma = true;
    } else if (ch === '}') {
      if (stack.length > 0 && stack.pop().hasComma) return true;
    }
  }
  return false;
}

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function isValidIsoDate(s) {
  if (typeof s !== 'string' || !ISO_DATE_RE.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function tokenizeParams(paramSegment) {
  const tokens = [];
  const rawParts = String(paramSegment || '').trim().split(/\s+/).filter(Boolean);
  let current = null;
  for (const part of rawParts) {
    if (part.startsWith('--')) {
      current = { flag: part.toLowerCase(), rawFlag: part, values: [] };
      tokens.push(current);
    } else if (current) {
      current.values.push(part);
    } else {
      tokens.push({ flag: null, rawFlag: part, values: [] });
    }
  }
  return tokens;
}

export function parseKitChannelTarget(target) {
  if (typeof target !== 'string') return null;
  const s = target.trim();
  if (!s || s !== target || /\s/.test(s)) return null;
  const idx = s.lastIndexOf('-');
  if (idx <= 0 || idx === s.length - 1) return null;
  const channel = s.slice(0, idx);
  const version = s.slice(idx + 1);
  if (!VALID_CHANNELS.has(channel) || !version) return null;
  return { channel, version };
}

export function buildCardsLookup(cardsOrRootDir = ROOT_DIR) {
  const cards = Array.isArray(cardsOrRootDir) ? cardsOrRootDir : loadAllCards(cardsOrRootDir);
  const cardsById = new Map();
  const cardsIndex = new Map();
  for (const card of cards) {
    if (!card || typeof card !== 'object') continue;
    if (card.id) cardsById.set(card.id, card);
    if (!card.params) continue;
    const tokens = tokenizeParams(String(card.params));
    for (const tok of tokens) {
      if (tok.flag !== '--sref') continue;
      for (const rawVal of tok.values) {
        const m = /^(\d+)(?:::.*)?$/.exec(String(rawVal || '').trim());
        if (!m) continue;
        const code = m[1];
        if (!cardsIndex.has(code)) cardsIndex.set(code, []);
        cardsIndex.get(code).push({
          card_id: card.id,
          sref_version: card.sref_version ?? null,
        });
      }
    }
  }
  return { cardsById, cardsIndex };
}

export function formatSrefEntry(entry) {
  const code = String(entry.code);
  if (entry.weight !== undefined && entry.weight !== null) {
    return `${code}::${entry.weight}`;
  }
  return code;
}

export function formatSrefFlag(srefList) {
  return `--sref ${(srefList || []).map(formatSrefEntry).join(' ')}`;
}

function validateParamValueForKit(flag, values, spec, verSpec, channel) {
  const errs = [];
  if (!spec) return errs;
  const valStr = values.join(' ').trim();
  if (spec.type === 'flag') {
    if (values.length > 0) errs.push(`参数 ${flag} 为开关参数，不应携带取值「${valStr}」`);
    return errs;
  }
  if (spec.type === 'optional_text') return errs;
  if (spec.type === 'optional_enum') {
    if (values.length === 0) return errs;
    const allowedValues = flag === '--tile' && Array.isArray(verSpec?.tile_directions)
      ? verSpec.tile_directions_by_channel?.[channel] ?? verSpec.tile_directions
      : (spec.values || []);
    if (allowedValues.length === 0 || values.length > 1 || !allowedValues.includes(values[0].toLowerCase())) {
      errs.push(`参数 ${flag} 取值「${valStr}」不合法`);
    }
    return errs;
  }
  if (values.length === 0) {
    errs.push(`参数 ${flag} 缺少取值`);
    return errs;
  }
  if (spec.type === 'text' || spec.type === 'string') return errs;
  if (spec.type === 'enum') {
    if (values.length > 1 || !spec.values.includes(values[0].toLowerCase())) {
      errs.push(`参数 ${flag} 取值「${valStr}」不在合法列表 [${spec.values.join(', ')}] 内`);
    }
    return errs;
  }
  if (spec.type === 'number' || spec.type === 'integer') {
    if (values.length > 1) {
      errs.push(`参数 ${flag} 后面出现多余文本「${values.slice(1).join(' ')}」`);
      return errs;
    }
    const num = Number(values[0]);
    if (!Number.isFinite(num) || (spec.type === 'integer' && !Number.isInteger(num))) {
      errs.push(`参数 ${flag} 需要${spec.type === 'integer' ? '整数' : '数值'}，收到「${values[0]}」`);
      return errs;
    }
    if (num < spec.min || num > spec.max) {
      errs.push(`参数 ${flag} 取值 ${values[0]} 超出范围 ${spec.min}–${spec.max}`);
    }
  }
  return errs;
}

export function validateKitObject(
  kit,
  {
    expectedId = null,
    fileLabel = null,
    rootDir = ROOT_DIR,
    cards = null,
    cardsIndex = null,
    cardsById = null,
    rules = null,
    specPath = SPEC_OVERVIEW_PATH,
    skipCardLookup = false,
  } = {},
) {
  const errors = [];
  const rawId = isPlainObject(kit) && typeof kit.id === 'string' && kit.id.trim()
    ? kit.id.trim()
    : (expectedId || fileLabel || '(未知套装)');
  const label = `套装「${rawId}」`;

  if (!isPlainObject(kit)) {
    return { ok: false, errors: [`${label}：顶层须为 JSON 对象`] };
  }

  const r = rules || extractMjRules(
    existsSync(join(rootDir, 'docs/spec/00-overview.md')) ? join(rootDir, 'docs/spec/00-overview.md') : specPath,
  );
  const lookup = skipCardLookup
    ? null
    : ((cardsIndex && cardsById) ? { cardsIndex, cardsById } : buildCardsLookup(cards || rootDir));

  if (kit.schema_version !== 1) {
    errors.push(`${label}：schema_version 须为 1（收到 ${JSON.stringify(kit.schema_version)}）`);
  }
  if (typeof kit.id !== 'string' || !KIT_ID_RE.test(kit.id)) {
    errors.push(`${label}：id 须匹配 ${KIT_ID_RE}（收到 ${JSON.stringify(kit.id)}）`);
  } else if (expectedId && kit.id !== expectedId) {
    errors.push(`${label}：id（${kit.id}）须与文件名一致（期望 ${expectedId}）`);
  }

  for (const field of ['name', 'project', 'description', 'template']) {
    if (typeof kit[field] !== 'string' || !kit[field].trim()) {
      errors.push(`${label}：缺少必填非空字符串字段 ${field}`);
    }
  }

  if (typeof kit.status !== 'string' || !VALID_STATUS_SET.has(kit.status)) {
    errors.push(
      `${label}：status 非法（收到 ${JSON.stringify(kit.status)}），仅允许：${VALID_KIT_STATUSES.join(' / ')}`,
    );
  }

  if (!isValidIsoDate(kit.updated_at)) {
    errors.push(`${label}：updated_at 须为合法 YYYY-MM-DD 日期（收到 ${JSON.stringify(kit.updated_at)}）`);
  }

  for (const wordListField of ['good_words', 'avoid_words']) {
    if (!Array.isArray(kit[wordListField])) {
      errors.push(`${label}：缺少数组字段 ${wordListField}`);
    } else {
      kit[wordListField].forEach((w, idx) => {
        if (typeof w !== 'string' || !w.trim()) {
          errors.push(`${label}：${wordListField}[${idx}] 须为非空字符串`);
        }
      });
    }
  }

  // Validate channels
  const hdChannels = [];
  if (!isPlainObject(kit.channels) || Object.keys(kit.channels).length === 0) {
    errors.push(`${label}：channels 须为非空对象（至少配置一个通道，如 mivo-8.2）`);
  } else {
    const knownVersions = new Set(Object.keys(r.versions || {}));
    for (const [targetKey, chSpec] of Object.entries(kit.channels)) {
      const parsedTarget = parseKitChannelTarget(targetKey);
      if (!parsedTarget) {
        errors.push(`${label}：通道键「${targetKey}」格式非法，须为 <mivo|mj-web>-<版本>（如 mivo-8.2、mj-web-9）`);
        continue;
      }
      if (!knownVersions.has(parsedTarget.version)) {
        errors.push(
          `${label}：通道「${targetKey}」的版本「${parsedTarget.version}」不在 mj-rules.versions（[${[...knownVersions].join(', ')}]）内`,
        );
        continue;
      }
      if (!isPlainObject(chSpec)) {
        errors.push(`${label}：通道「${targetKey}」配置须为对象`);
        continue;
      }

      const verSpec = r.versions[parsedTarget.version];
      const validParamSet = new Set(verSpec?.valid_params || []);
      const rejectedSrefVersions = new Set((r.sref_version_rejects?.[parsedTarget.version] || []).map(String));

      // Validate sref list
      if (!Array.isArray(chSpec.sref) || chSpec.sref.length === 0) {
        errors.push(`${label}：通道「${targetKey}」的 sref 须为非空数组`);
      } else {
        const seenCodes = new Set();
        chSpec.sref.forEach((entry, idx) => {
          const itemLabel = `${label} 通道「${targetKey}」sref[${idx}]`;
          if (!isPlainObject(entry)) {
            errors.push(`${itemLabel}：须为对象（含 code）`);
            return;
          }
          if (typeof entry.code !== 'string' || !SREF_CODE_RE.test(entry.code)) {
            errors.push(`${itemLabel}：code 须为纯数字字符串（收到 ${JSON.stringify(entry.code)}）`);
            return;
          }
          const code = entry.code;
          if (seenCodes.has(code)) {
            errors.push(`${label}：通道「${targetKey}」风格码 ${code} 重复`);
          }
          seenCodes.add(code);

          if (entry.weight !== undefined && entry.weight !== null) {
            if (typeof entry.weight !== 'number' || !Number.isFinite(entry.weight) || entry.weight <= 0) {
              errors.push(`${label}：通道「${targetKey}」风格码 ${code} 的 weight 须为正数（收到 ${JSON.stringify(entry.weight)}）`);
            }
          }

          let matchedCard = null;
          if (entry.card_id !== undefined && entry.card_id !== null) {
            if (typeof entry.card_id !== 'string' || !entry.card_id.trim()) {
              errors.push(`${label}：通道「${targetKey}」风格码 ${code} 的 card_id 须为非空字符串`);
            } else if (lookup) {
              matchedCard = lookup.cardsById.get(entry.card_id) || null;
              if (!matchedCard) {
                errors.push(`${label}：通道「${targetKey}」风格码 ${code} 引用的卡片「${entry.card_id}」不在资源库中`);
              } else {
                const cardTokens = tokenizeParams(String(matchedCard.params || ''));
                const cardHasCode = cardTokens.some(
                  (t) => t.flag === '--sref' && t.values.some((v) => {
                    const m = /^(\d+)(?:::.*)?$/.exec(String(v || '').trim());
                    return m && m[1] === code;
                  }),
                );
                if (!cardHasCode) {
                  errors.push(`${label}：通道「${targetKey}」卡片「${entry.card_id}」不包含风格码 ${code}`);
                }
              }
            }
          }

          let explicitSv = null;
          if (entry.sref_version !== undefined && entry.sref_version !== null) {
            if (typeof entry.sref_version !== 'string' || !entry.sref_version.trim() || entry.sref_version !== entry.sref_version.trim()) {
              errors.push(`${label}：通道「${targetKey}」风格码 ${code} 的 sref_version 须为无首尾空白的非空字符串`);
            } else {
              explicitSv = entry.sref_version;
            }
          }

          if (lookup) {
            const matchingCards = lookup.cardsIndex.get(code) || [];
            const hasCardMatch = Boolean(matchedCard) || matchingCards.length > 0;
            if (!hasCardMatch && !explicitSv) {
              errors.push(`${label}：通道「${targetKey}」风格码 ${code} 既未对上资源库卡片，也未写明 sref_version`);
            }
          }

          if (explicitSv && rejectedSrefVersions.has(explicitSv)) {
            errors.push(
              `${label}：通道「${targetKey}」风格码 ${code} 标注 sref_version=${explicitSv}，被 mj-rules sref_version_rejects[${parsedTarget.version}] 拒绝`,
            );
          }

          if (matchedCard && matchedCard.sref_version !== undefined && matchedCard.sref_version !== null) {
            const cardSv = String(matchedCard.sref_version);
            if (explicitSv && explicitSv !== cardSv) {
              errors.push(
                `${label}：通道「${targetKey}」风格码 ${code} 的 sref_version=${explicitSv} 与卡片「${entry.card_id}」记录的 sv${cardSv} 冲突`,
              );
            }
            if (rejectedSrefVersions.has(cardSv)) {
              errors.push(
                `${label}：通道「${targetKey}」风格码 ${code}（卡片 ${entry.card_id}）为旧版 sv${cardSv}，不兼容 ${targetKey}（被 mj-rules sref_version_rejects 拒绝）`,
              );
            }
          } else if (lookup) {
            const matchingCards = lookup.cardsIndex.get(code) || [];
            if (matchingCards.length > 0) {
              const hasExactTarget = matchingCards.some(
                (c) => c.sref_version != null && String(c.sref_version) === parsedTarget.version,
              );
              if (!hasExactTarget) {
                const rejectedCard = matchingCards.find(
                  (c) => c.sref_version != null && rejectedSrefVersions.has(String(c.sref_version)),
                );
                if (rejectedCard) {
                  errors.push(
                    `${label}：通道「${targetKey}」风格码 ${code}（卡片 ${rejectedCard.card_id}）为旧版 sv${rejectedCard.sref_version}，不兼容 ${targetKey}（被 mj-rules sref_version_rejects 拒绝）`,
                  );
                }
              }
            }
          }
        });
      }

      // Validate channel params
      if (chSpec.params !== undefined && chSpec.params !== null) {
        if (typeof chSpec.params !== 'string') {
          errors.push(`${label}：通道「${targetKey}」的 params 须为字符串`);
        } else if (chSpec.params.trim()) {
          const submitForbidden = new Set(
            (r.submit_mode?.forbidden_params || ['--r', '--repeat']).map((p) => p.toLowerCase()),
          );
          if (r.submit_mode?.forbid_permutations !== false && hasPermutationSyntax(chSpec.params)) {
            errors.push(`${label}：通道「${targetKey}」的 params 禁止使用 {a, b} 排列组合语法`);
          }
          const pTokens = tokenizeParams(chSpec.params);
          const pFlagSet = new Set();
          for (const t of pTokens) {
            if (!t.flag) {
              errors.push(`${label}：通道「${targetKey}」的 params 含非法非参数文本「${t.rawFlag}」`);
              continue;
            }
            pFlagSet.add(t.flag);
            if (FORBIDDEN_CHANNEL_PARAM_FLAGS.has(t.flag)) {
              errors.push(`${label}：通道「${targetKey}」的 params 不得包含 ${t.flag}（风格码放 sref，画幅放 uses，版本由通道键决定）`);
              continue;
            }
            if (submitForbidden.has(t.flag)) {
              errors.push(`${label}：通道「${targetKey}」的 params 禁止批量参数 ${t.flag}（mj-rules submit_mode.forbidden_params）`);
              continue;
            }
            if (t.flag === '--hd') hdChannels.push(targetKey);
            if (!validParamSet.has(t.flag)) {
              errors.push(`${label}：通道「${targetKey}」的 params 含 ${verSpec.label} 不支持的参数 ${t.flag}`);
              continue;
            }
            if (t.flag === '--sv') {
              for (const rawVal of t.values) {
                const svVal = String(rawVal || '').trim();
                if (rejectedSrefVersions.has(svVal)) {
                  errors.push(`${label}：通道「${targetKey}」的 params 含被拒绝的 --sv ${svVal}（mj-rules sref_version_rejects）`);
                }
              }
            }
            for (const ve of validateParamValueForKit(t.flag, t.values, r.ranges?.[t.flag], verSpec, parsedTarget.channel)) {
              errors.push(`${label}：通道「${targetKey}」params ${ve}`);
            }
          }
          for (const c of r.conflicts || []) {
            if (c.severity !== 'error') continue;
            const groups = c.aliases || c.params.map((p) => [p]);
            const matched = groups.every((g) => g.some((alias) => pFlagSet.has(alias)));
            if (matched) {
              errors.push(`${label}：通道「${targetKey}」的 params 含互斥参数：${c.reason}`);
            }
          }
        }
      }

      if (chSpec.template !== undefined && chSpec.template !== null) {
        if (typeof chSpec.template !== 'string' || !chSpec.template.trim()) {
          errors.push(`${label}：通道「${targetKey}」的 template 须为非空字符串`);
        }
      }
    }
  }

  // Validate uses and aspect ratios against mj-rules
  const arSpec = r.ranges?.['--ar'];
  if (!arSpec || typeof arSpec.max_ratio_sd !== 'number' || typeof arSpec.max_ratio_hd !== 'number') {
    errors.push(`${label}：无法从 mj-rules 读取 --ar 比例上限`);
  }
  if (!isPlainObject(kit.uses) || Object.keys(kit.uses).length === 0) {
    errors.push(`${label}：uses 须为非空对象（至少定义一个用途与画幅）`);
  } else {
    for (const [useName, useSpec] of Object.entries(kit.uses)) {
      if (!useName.trim() || useName !== useName.trim()) {
        errors.push(`${label}：uses 用途名「${useName}」不能为空或含首尾空白`);
        continue;
      }
      if (!isPlainObject(useSpec)) {
        errors.push(`${label}：用途「${useName}」配置须为对象（含 ar）`);
        continue;
      }
      if (typeof useSpec.ar !== 'string' || !RATIO_RE.test(useSpec.ar)) {
        errors.push(`${label}：用途「${useName}」的 ar 须为正整数比（如 16:9），收到 ${JSON.stringify(useSpec.ar)}`);
      } else if (arSpec) {
        const [, aStr, bStr] = RATIO_RE.exec(useSpec.ar);
        const a = Number(aStr);
        const b = Number(bStr);
        if (a <= 0 || b <= 0) {
          errors.push(`${label}：用途「${useName}」的 ar 分子分母须大于 0（收到 ${useSpec.ar}）`);
        } else {
          const ratio = Math.max(a / b, b / a);
          if (ratio > arSpec.max_ratio_sd) {
            errors.push(`${label}：用途「${useName}」画幅 ${useSpec.ar} 超过 mj-rules SD 上限 ${arSpec.max_ratio_sd}:1`);
          } else if (hdChannels.length > 0 && ratio > arSpec.max_ratio_hd) {
            errors.push(
              `${label}：用途「${useName}」画幅 ${useSpec.ar} 超过 mj-rules HD 上限 ${arSpec.max_ratio_hd}:1（通道 ${hdChannels.join('、')} 启用了 --hd）`,
            );
          }
        }
      }
      if (useSpec.note !== undefined && useSpec.note !== null && typeof useSpec.note !== 'string') {
        errors.push(`${label}：用途「${useName}」的 note 须为字符串`);
      }
      if (useSpec.template !== undefined && useSpec.template !== null) {
        if (typeof useSpec.template !== 'string' || !useSpec.template.trim()) {
          errors.push(`${label}：用途「${useName}」的 template 须为非空字符串`);
        }
      }
    }
  }

  // Validate examples: ONLY mine-* inbox record ID or Mivo task UUID, NO external image links
  if (!isPlainObject(kit.examples)) {
    errors.push(`${label}：缺少必填对象字段 examples（须含 good 与 bad 数组）`);
  } else {
    for (const k of Object.keys(kit.examples)) {
      if (k !== 'good' && k !== 'bad') {
        errors.push(`${label}：examples 含不允许的字段「${k}」（仅允许 good 与 bad）`);
      }
    }
    for (const bucket of ['good', 'bad']) {
      const list = kit.examples[bucket];
      if (!Array.isArray(list)) {
        errors.push(`${label}：examples.${bucket} 须为数组`);
        continue;
      }
      list.forEach((item, idx) => {
        const exLabel = `${label} examples.${bucket}[${idx}]`;
        if (typeof item === 'string') {
          if (EXTERNAL_LINK_RE.test(item)) {
            errors.push(`${exLabel}：禁止使用外部图片链接「${item}」，仅允许引用本库入箱记录编号（mine-...）或 Mivo 任务号`);
          } else {
            errors.push(`${exLabel}：须为对象 { ref, note? }（收到字符串 ${JSON.stringify(item)}）`);
          }
          return;
        }
        if (!isPlainObject(item)) {
          errors.push(`${exLabel}：须为对象 { ref, note? }`);
          return;
        }
        for (const [k, v] of Object.entries(item)) {
          if (!ALLOWED_EXAMPLE_KEYS.has(k)) {
            if (typeof v === 'string' && EXTERNAL_LINK_RE.test(v)) {
              errors.push(`${exLabel}：禁止通过字段 ${k} 引用外部图片链接「${v}」，仅允许 ref 引用本库入箱记录编号或 Mivo 任务号`);
            } else {
              errors.push(`${exLabel}：含不允许的字段「${k}」（仅允许 ref 与 note）`);
            }
          }
        }
        if (typeof item.ref !== 'string' || !item.ref.trim() || item.ref !== item.ref.trim()) {
          errors.push(`${exLabel}：缺少合法的 ref 字段（须为本库入箱记录编号 mine-... 或 Mivo 任务号 UUID）`);
        } else if (EXTERNAL_LINK_RE.test(item.ref)) {
          errors.push(`${exLabel}：ref 禁止外部图片链接「${item.ref}」，仅允许本库入箱记录编号（mine-...）或 Mivo 任务号`);
        } else if (!MINE_REF_RE.test(item.ref) && !MIVO_TASK_UUID_RE.test(item.ref)) {
          errors.push(
            `${exLabel}：ref「${item.ref}」格式非法，仅允许本库入箱记录编号（mine-...）或 Mivo 任务号（UUID）`,
          );
        }
        if (item.note !== undefined && item.note !== null) {
          if (typeof item.note !== 'string') {
            errors.push(`${exLabel}：note 须为字符串`);
          } else if (EXTERNAL_LINK_RE.test(item.note)) {
            errors.push(`${exLabel}：note 禁止包含外部图片链接「${item.note}」`);
          }
        }
      });
    }
  }

  return { ok: errors.length === 0, errors };
}

export function validateKitsDir(
  kitsDir = KITS_DIR,
  {
    rootDir = ROOT_DIR,
    cards = null,
    rules = null,
    specPath = SPEC_OVERVIEW_PATH,
  } = {},
) {
  const errors = [];
  if (!existsSync(kitsDir)) {
    return { ok: false, errors: [`找不到风格套装目录：${kitsDir}`], kitsCount: 0, kitIds: [] };
  }
  let entries;
  try {
    entries = readdirSync(kitsDir).sort();
  } catch (e) {
    return { ok: false, errors: [`读取风格套装目录失败（${kitsDir}）：${e.message}`], kitsCount: 0, kitIds: [] };
  }

  const jsonFiles = entries.filter((name) => name.endsWith('.json'));
  if (jsonFiles.length === 0) {
    return { ok: true, errors: [], kitsCount: 0, kitIds: [] };
  }

  const r = rules || extractMjRules(
    existsSync(join(rootDir, 'docs/spec/00-overview.md')) ? join(rootDir, 'docs/spec/00-overview.md') : specPath,
  );
  const lookup = buildCardsLookup(cards || rootDir);
  const seenIds = new Set();
  const kitIds = [];

  for (const name of jsonFiles) {
    const filePath = join(kitsDir, name);
    const expectedId = basename(name, '.json');
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(filePath, 'utf8'));
    } catch (e) {
      errors.push(`套装「${expectedId}」（${name}）：JSON 解析失败（${e.message}）`);
      continue;
    }
    const res = validateKitObject(parsed, {
      expectedId,
      fileLabel: name,
      rootDir,
      cardsIndex: lookup.cardsIndex,
      cardsById: lookup.cardsById,
      rules: r,
      specPath,
    });
    errors.push(...res.errors);
    if (isPlainObject(parsed) && typeof parsed.id === 'string' && parsed.id.trim()) {
      if (seenIds.has(parsed.id)) {
        errors.push(`套装「${parsed.id}」：编号重复`);
      }
      seenIds.add(parsed.id);
      kitIds.push(parsed.id);
    }
  }

  return { ok: errors.length === 0, errors, kitsCount: jsonFiles.length, kitIds };
}

export function resolveKitFilePath(kitRef, { rootDir = ROOT_DIR, kitsDir = null, allowPath = true } = {}) {
  const ref = String(kitRef ?? '').trim();
  if (!ref) {
    return { ok: false, kitLabel: '(空)', filePath: null, error: '套装编号不能为空' };
  }
  const effectiveKitsDir = kitsDir || join(rootDir, 'data/kits');
  const looksLikePath = ref.endsWith('.json') || ref.includes('/') || ref.includes('\\');
  if (looksLikePath) {
    if (!allowPath) {
      return {
        ok: false,
        kitLabel: ref,
        filePath: null,
        error: `非法风格套装编号「${ref}」（须为 data/kits 下的套装编号，不允许路径）`,
      };
    }
    if (!ref.endsWith('.json')) {
      return {
        ok: false,
        kitLabel: ref,
        filePath: null,
        error: `非法风格套装路径「${ref}」（仅支持 .json 文件）`,
      };
    }
    const abs = resolve(rootDir, ref);
    if (!existsSync(abs) || !statSync(abs).isFile()) {
      return {
        ok: false,
        kitLabel: ref,
        filePath: abs,
        error: `找不到风格套装「${ref}」（路径：${abs}）`,
      };
    }
    return { ok: true, kitLabel: basename(abs, '.json'), filePath: abs, error: null };
  }

  if (!KIT_ID_RE.test(ref)) {
    return {
      ok: false,
      kitLabel: ref,
      filePath: null,
      error: `非法风格套装编号「${ref}」（须匹配 ${KIT_ID_RE}）`,
    };
  }
  const filePath = join(effectiveKitsDir, `${ref}.json`);
  if (!existsSync(filePath) || !statSync(filePath).isFile()) {
    return {
      ok: false,
      kitLabel: ref,
      filePath,
      error: `找不到风格套装「${ref}」（未在 ${effectiveKitsDir} 中找到 ${ref}.json）`,
    };
  }
  return { ok: true, kitLabel: ref, filePath, error: null };
}

/**
 * 安全读取单个套装（供 query / preflight / intake 使用）：
 * 绝不抛未捕获异常，任何缺失、JSON 解析错误或结构损坏都返回带套装编号的中文错误。
 */
export function loadKitSafe(kitRef, { rootDir = ROOT_DIR, kitsDir = null, allowPath = true, rules = null, specPath = SPEC_OVERVIEW_PATH } = {}) {
  if (kitsDir !== null && kitsDir !== undefined && !String(kitsDir).trim()) {
    return { ok: false, kit: null, kitLabel: String(kitRef ?? '(空)'), filePath: null, errors: ['--kits-dir 不能为空'] };
  }
  const resolved = resolveKitFilePath(kitRef, { rootDir, kitsDir, allowPath });
  if (!resolved.ok) {
    return { ok: false, kit: null, kitLabel: resolved.kitLabel, filePath: resolved.filePath, errors: [resolved.error] };
  }
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(resolved.filePath, 'utf8'));
  } catch (e) {
    return {
      ok: false,
      kit: null,
      kitLabel: resolved.kitLabel,
      filePath: resolved.filePath,
      errors: [`风格套装「${resolved.kitLabel}」JSON 解析失败：${e.message}`],
    };
  }
  const expectedId = basename(resolved.filePath, '.json');
  const label = isPlainObject(parsed) && typeof parsed.id === 'string' && parsed.id.trim()
    ? parsed.id.trim()
    : expectedId;
  let valRes;
  try {
    valRes = validateKitObject(parsed, {
      expectedId,
      fileLabel: basename(resolved.filePath),
      rootDir,
      rules,
      specPath,
      skipCardLookup: true,
    });
  } catch (e) {
    return {
      ok: false,
      kit: null,
      kitLabel: label,
      filePath: resolved.filePath,
      errors: [`风格套装「${label}」校验失败：${e.message}`],
    };
  }
  if (!valRes.ok) {
    return { ok: false, kit: null, kitLabel: label, filePath: resolved.filePath, errors: valRes.errors };
  }
  return { ok: true, kit: parsed, kitLabel: parsed.id, filePath: resolved.filePath, errors: [] };
}

export function resolveKitChannel(
  kit,
  {
    target = null,
    channel = null,
    versionKey = null,
  } = {},
) {
  const available = Object.keys(kit.channels || {});
  if (available.length === 0) {
    return { ok: false, targetKey: null, channelSpec: null, error: `风格套装「${kit.id}」未配置任何通道` };
  }

  if (target !== null && target !== undefined) {
    const targetStr = String(target).trim();
    if (!targetStr) {
      return { ok: false, targetKey: null, channelSpec: null, error: '--target 不能为空' };
    }
    const parsed = parseKitChannelTarget(targetStr);
    if (!parsed) {
      return {
        ok: false,
        targetKey: null,
        channelSpec: null,
        error: `非法 --target 参数「${target}」，格式须为 <通道>-<版本>（通道仅限 mivo / mj-web，如 mivo-8.2、mj-web-9）`,
      };
    }
    if (!Object.hasOwn(kit.channels, targetStr)) {
      return {
        ok: false,
        targetKey: null,
        channelSpec: null,
        error: `风格套装「${kit.id}」未配置通道「${targetStr}」（可用通道：${available.join('、')}）`,
      };
    }
    return { ok: true, targetKey: targetStr, channelSpec: kit.channels[targetStr], error: null };
  }

  if (channel || versionKey) {
    if (!channel || !versionKey) {
      return {
        ok: false,
        targetKey: null,
        channelSpec: null,
        error: `风格套装「${kit.id}」缺少完整的通道或版本信息（可用通道：${available.join('、')}）`,
      };
    }
    const exactKey = `${channel}-${versionKey}`;
    if (Object.hasOwn(kit.channels, exactKey)) {
      return { ok: true, targetKey: exactKey, channelSpec: kit.channels[exactKey], error: null };
    }
    return {
      ok: false,
      targetKey: null,
      channelSpec: null,
      error: `风格套装「${kit.id}」未配置通道「${exactKey}」（可用通道：${available.join('、')}）`,
    };
  }

  if (available.length === 1) {
    return { ok: true, targetKey: available[0], channelSpec: kit.channels[available[0]], error: null };
  }

  return {
    ok: false,
    targetKey: null,
    channelSpec: null,
    error: `风格套装「${kit.id}」包含多个通道（${available.join('、')}），请指定匹配的 --target`,
  };
}

function evidenceStatus(rootDir, id, target) {
  return loadAllCards(rootDir).some(item => item.kit === id && verifiedOn(item, target)) ? '已实测' : '未验证';
}

export function queryKitRecipe(
  kitRef,
  {
    use = null,
    target = null,
    rootDir = ROOT_DIR,
    kitsDir = null,
    rules = null,
    specPath = SPEC_OVERVIEW_PATH,
    cardsIndex = null,
  } = {},
) {
  const loaded = loadKitSafe(kitRef, { rootDir, kitsDir, allowPath: true, rules, specPath });
  if (!loaded.ok) {
    return { ok: false, kit: loaded.kitLabel, errors: loaded.errors };
  }
  const kit = loaded.kit;
  const chRes = resolveKitChannel(kit, { target });
  if (!chRes.ok) {
    return { ok: false, kit: kit.id, errors: [chRes.error] };
  }
  const targetKey = chRes.targetKey;
  const chSpec = chRes.channelSpec;
  const parsedTarget = parseKitChannelTarget(targetKey);

  // Enforce mj-rules sref_version_rejects consistency with query.mjs --target
  const r = rules || extractMjRules(
    existsSync(join(rootDir, 'docs/spec/00-overview.md')) ? join(rootDir, 'docs/spec/00-overview.md') : specPath,
  );
  const rejectedSrefVersions = new Set((r.sref_version_rejects?.[parsedTarget.version] || []).map(String));
  if (rejectedSrefVersions.size > 0) {
    const idx = cardsIndex || buildCardsLookup(rootDir).cardsIndex;
    const compatErrors = [];
    for (const s of chSpec.sref) {
      if (s.sref_version != null && rejectedSrefVersions.has(String(s.sref_version))) {
        compatErrors.push(`风格套装「${kit.id}」通道「${targetKey}」含不兼容风格码 ${s.code}（sv${s.sref_version}）`);
        continue;
      }
      const entries = idx.get(s.code) || [];
      if (entries.length > 0) {
        const hasExact = entries.some((e) => e.sref_version != null && String(e.sref_version) === parsedTarget.version);
        if (!hasExact) {
          const rej = entries.find((e) => e.sref_version != null && rejectedSrefVersions.has(String(e.sref_version)));
          if (rej) {
            compatErrors.push(
              `风格套装「${kit.id}」通道「${targetKey}」含不兼容旧版风格码 ${s.code}（卡片 ${rej.card_id}，sv${rej.sref_version}）`,
            );
          }
        }
      }
    }
    if (compatErrors.length > 0) {
      return { ok: false, kit: kit.id, target: targetKey, errors: compatErrors };
    }
  }

  let useName = null;
  let useSpec = null;
  let ar = null;
  if (use !== null && use !== undefined) {
    useName = String(use).trim();
    if (!useName) {
      return {
        ok: false,
        kit: kit.id,
        target: targetKey,
        errors: ['--use 不能为空'],
      };
    }
    useSpec = Object.hasOwn(kit.uses, useName) ? kit.uses[useName] : null;
    if (!useSpec) {
      return {
        ok: false,
        kit: kit.id,
        target: targetKey,
        errors: [`风格套装「${kit.id}」未定义用途「${useName}」（可用用途：${Object.keys(kit.uses).join('、')}）`],
      };
    }
    ar = useSpec.ar;
  }

  const sref = chSpec.sref.map((entry) => ({
    code: entry.code,
    ...(entry.weight !== undefined && entry.weight !== null ? { weight: entry.weight } : {}),
    ...(entry.card_id ? { card_id: entry.card_id } : {}),
    ...(entry.sref_version ? { sref_version: entry.sref_version } : {}),
    token: formatSrefEntry(entry),
  }));
  const srefFlag = formatSrefFlag(chSpec.sref);
  const params = String(chSpec.params || '').trim();
  const arFlag = ar ? `--ar ${ar}` : null;
  const template = String(useSpec?.template || chSpec.template || kit.template).trim();
  const skeletonParts = [template, srefFlag, params, arFlag].filter(Boolean);

  return {
    ok: true,
    kit: kit.id,
    name: kit.name,
    project: kit.project,
    description: kit.description,
    status: evidenceStatus(rootDir, kit.id, targetKey),
    kit_status: kit.status,
    target: targetKey,
    use: useName,
    sref,
    sref_flag: srefFlag,
    params,
    ar,
    ar_flag: arFlag,
    template,
    skeleton: skeletonParts.join(' '),
    good_words: Array.isArray(kit.good_words) ? kit.good_words : [],
    avoid_words: Array.isArray(kit.avoid_words) ? kit.avoid_words : [],
    uses: kit.uses,
    available_channels: Object.keys(kit.channels),
  };
}

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchAvoidWords(body, avoidWords) {
  if (!Array.isArray(avoidWords) || avoidWords.length === 0) return [];
  const cleanedBody = String(body || '').replace(/https?:\/\/\S+/gi, ' ');
  const bodyLower = cleanedBody.toLowerCase();
  const matched = [];
  for (const rawWord of avoidWords) {
    if (typeof rawWord !== 'string') continue;
    const w = rawWord.trim();
    if (!w) continue;
    const isAsciiWord = /^[a-z0-9][a-z0-9\s_-]*[a-z0-9]$|^[a-z0-9]$/i.test(w);
    if (isAsciiWord) {
      const re = new RegExp(`(?<![a-z0-9])${escapeRegExp(w)}(?![a-z0-9])`, 'i');
      if (re.test(cleanedBody)) matched.push(w);
    } else if (bodyLower.includes(w.toLowerCase())) {
      matched.push(w);
    }
  }
  return matched;
}

function parsePromptSrefTokens(tokens) {
  const entries = [];
  const invalid = [];
  const seen = new Set();
  const duplicates = [];

  for (const t of tokens || []) {
    if (t.flag !== '--sref') continue;
    for (const raw of t.values || []) {
      const v = String(raw || '').trim();
      if (!v) continue;
      const m = /^(\d+)(?:::([+-]?(?:\d+(?:\.\d+)?|\.\d+)))?$/.exec(v);
      if (!m) {
        invalid.push(v);
        continue;
      }
      const code = m[1];
      const weight = m[2] !== undefined ? Number(m[2]) : 1;
      if (!Number.isFinite(weight) || weight <= 0) {
        invalid.push(v);
        continue;
      }
      if (seen.has(code)) duplicates.push(code);
      seen.add(code);
      entries.push({ code, weight, raw: v });
    }
  }
  return { entries, invalid, duplicates };
}

/**
 * 在 preflight 中按风格套装校验 --sref、--ar 并生成避用词 hints。
 * 返回 { errors, warnings, hints, kit_id, target }，绝不抛未捕获异常。
 */
export function evaluateKitPreflight({
  kitRef = null,
  kit = null,
  use = null,
  target = null,
  channel = null,
  versionKey = null,
  defaultAr = '1:1',
  body = '',
  tokens = [],
  rootDir = ROOT_DIR,
  kitsDir = null,
  rules = null,
  specPath = SPEC_OVERVIEW_PATH,
} = {}) {
  const errors = [];
  const warnings = [];
  const hints = [];

  let resolvedKit = kit;
  if (!resolvedKit) {
    const loaded = loadKitSafe(kitRef, { rootDir, kitsDir, allowPath: true, rules, specPath });
    if (!loaded.ok) {
      return { ok: false, errors: loaded.errors, warnings, hints, kit_id: loaded.kitLabel, target: null };
    }
    resolvedKit = loaded.kit;
  } else {
    const valRes = validateKitObject(resolvedKit, { rootDir, rules, specPath, skipCardLookup: true });
    if (!valRes.ok) {
      return {
        ok: false,
        errors: valRes.errors,
        warnings,
        hints,
        kit_id: isPlainObject(resolvedKit) && typeof resolvedKit.id === 'string' ? resolvedKit.id : '(未知套装)',
        target: null,
      };
    }
  }

  const kitLabel = `风格套装「${resolvedKit.id}」`;
  const chRes = resolveKitChannel(resolvedKit, { target, channel, versionKey });
  if (!chRes.ok) {
    return { ok: false, errors: [chRes.error], warnings, hints, kit_id: resolvedKit.id, target: null };
  }
  const targetKey = chRes.targetKey;
  const chSpec = chRes.channelSpec;

  // 1. Compare --sref combination & weights
  const expectedSrefFlag = formatSrefFlag(chSpec.sref);
  const expectedMap = new Map(
    chSpec.sref.map((e) => [e.code, e.weight !== undefined && e.weight !== null ? Number(e.weight) : 1]),
  );
  const { entries: actualSrefs, invalid: invalidSrefs, duplicates: dupSrefs } = parsePromptSrefTokens(tokens);

  if (actualSrefs.length === 0 && invalidSrefs.length === 0) {
    errors.push(`${kitLabel}（通道 ${targetKey}）风格码不一致：提示词缺少 --sref（期望：${expectedSrefFlag}）`);
  } else {
    if (invalidSrefs.length > 0) {
      errors.push(
        `${kitLabel}（通道 ${targetKey}）风格码不一致：含非套装风格码「${invalidSrefs.join('、')}」（期望：${expectedSrefFlag}）`,
      );
    }
    if (dupSrefs.length > 0) {
      errors.push(
        `${kitLabel}（通道 ${targetKey}）风格码不一致：重复指定风格码 ${dupSrefs.join('、')}（期望：${expectedSrefFlag}）`,
      );
    }
    const actualMap = new Map(actualSrefs.map((e) => [e.code, e.weight]));
    const missingCodes = [...expectedMap.keys()].filter((c) => !actualMap.has(c));
    const extraCodes = [...actualMap.keys()].filter((c) => !expectedMap.has(c));
    const weightDiffs = [];
    for (const [code, expW] of expectedMap.entries()) {
      if (!actualMap.has(code)) continue;
      const actW = actualMap.get(code);
      if (Math.abs(actW - expW) > 1e-9) {
        weightDiffs.push(`${code}（期望权重 ${expW}，实际 ${actW}）`);
      }
    }
    if (missingCodes.length > 0 || extraCodes.length > 0 || weightDiffs.length > 0) {
      const details = [];
      if (missingCodes.length > 0) details.push(`缺少 ${missingCodes.join('、')}`);
      if (extraCodes.length > 0) details.push(`多出 ${extraCodes.join('、')}`);
      if (weightDiffs.length > 0) details.push(`权重不符：${weightDiffs.join('、')}`);
      errors.push(
        `${kitLabel}（通道 ${targetKey}）风格码不一致：${details.join('；')}（期望：${expectedSrefFlag}）`,
      );
    }
  }

  // 2. Compare --ar / --aspect against --use (or allowed uses, including implicit defaultAr)
  const arTokens = (tokens || []).filter((t) => t.flag === '--ar' || t.flag === '--aspect');
  const actualArValues = arTokens.map((t) => (t.values[0] || '').trim()).filter(Boolean);
  const useProvided = use !== null && use !== undefined;
  const useName = useProvided ? String(use).trim() : null;
  const effectiveDefaultAr = String(defaultAr || '1:1');

  if (useProvided && !useName) {
    errors.push(`${kitLabel}：--use 不能为空`);
  } else if (useName) {
    const useSpec = Object.hasOwn(resolvedKit.uses, useName) ? resolvedKit.uses[useName] : null;
    if (!useSpec) {
      errors.push(`${kitLabel}未定义用途「${useName}」（可用用途：${Object.keys(resolvedKit.uses).join('、')}）`);
    } else {
      const expectedAr = useSpec.ar;
      if (arTokens.length === 0) {
        if (expectedAr !== effectiveDefaultAr) {
          errors.push(
            `${kitLabel}用途「${useName}」画幅不一致：未写 --ar（默认 ${effectiveDefaultAr}），期望 --ar ${expectedAr}`,
          );
        }
      } else if (actualArValues.length > 0) {
        const mismatched = actualArValues.filter((v) => v !== expectedAr);
        if (mismatched.length > 0) {
          errors.push(
            `${kitLabel}用途「${useName}」画幅不一致：提示词为 --ar ${mismatched.join('、')}，期望 --ar ${expectedAr}`,
          );
        }
      }
    }
  } else {
    const allowedArs = [...new Set(Object.values(resolvedKit.uses).map((u) => u.ar))];
    if (arTokens.length === 0) {
      if (!allowedArs.includes(effectiveDefaultAr)) {
        errors.push(
          `${kitLabel}画幅不一致：未写 --ar（默认 ${effectiveDefaultAr}），不在套装允许用途画幅 [${allowedArs.join(', ')}] 内`,
        );
      }
    } else if (actualArValues.length > 0) {
      const disallowed = actualArValues.filter((v) => !allowedArs.includes(v));
      if (disallowed.length > 0) {
        errors.push(
          `${kitLabel}画幅不一致：提示词为 --ar ${disallowed.join('、')}，不在套装允许用途画幅 [${allowedArs.join(', ')}] 内`,
        );
      }
    }
  }

  // 3. Avoid words -> hints only (never change ok / exitCode)
  const matchedAvoid = matchAvoidWords(body, resolvedKit.avoid_words);
  if (matchedAvoid.length > 0) {
    hints.push({
      id: `kit:${resolvedKit.id}:avoid`,
      text: `套装「${resolvedKit.id}」建议避用词命中：${matchedAvoid.join('、')}`,
      status: evidenceStatus(rootDir, resolvedKit.id, targetKey),
    });
  }

  return { ok: errors.length === 0, errors, warnings, hints, kit_id: resolvedKit.id, target: targetKey };
}

function parseCli(argv) {
  const opts = { command: null, dir: null, root: null, json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!opts.command && !a.startsWith('-')) {
      opts.command = a;
    } else if (a === '--dir') {
      if (i + 1 >= argv.length || !argv[i + 1].trim() || argv[i + 1].startsWith('--')) {
        throw new Error('--dir 缺少目录路径');
      }
      opts.dir = argv[++i];
    } else if (a === '--root') {
      if (i + 1 >= argv.length || !argv[i + 1].trim() || argv[i + 1].startsWith('--')) {
        throw new Error('--root 缺少目录路径');
      }
      opts.root = argv[++i];
    } else if (a === '--json') {
      opts.json = true;
    } else {
      throw new Error(`不认识的参数：${a}`);
    }
  }
  return opts;
}

function main() {
  const rawArgs = process.argv.slice(2);
  const wantJson = rawArgs.includes('--json');
  let opts;
  try {
    opts = parseCli(rawArgs);
  } catch (e) {
    if (wantJson) {
      console.log(JSON.stringify({ ok: false, errors: [e.message], kitsCount: 0, kitIds: [] }, null, 2));
    } else {
      console.error(`[kits] 参数错误：${e.message}`);
    }
    process.exit(1);
  }

  if (opts.command === 'validate') {
    const rootDir = opts.root !== null ? resolve(opts.root) : ROOT_DIR;
    const kitsDir = opts.dir !== null ? resolve(opts.dir) : join(rootDir, 'data/kits');
    const res = validateKitsDir(kitsDir, { rootDir });
    if (opts.json) {
      console.log(JSON.stringify(res, null, 2));
    } else if (res.ok) {
      console.log(`[kits] 校验通过：共 ${res.kitsCount} 套风格套装（${kitsDir}）`);
    } else {
      console.error(`[kits] 校验失败（${res.errors.length} 项）：`);
      for (const err of res.errors) console.error(`  - ${err}`);
    }
    process.exit(res.ok ? 0 : 1);
  }

  const usage = '用法：node scripts/kits.mjs validate [--dir <目录>] [--root <仓根目录>] [--json]';
  if (wantJson) {
    console.log(JSON.stringify({ ok: false, errors: [usage], kitsCount: 0, kitIds: [] }, null, 2));
  } else {
    console.error(usage);
  }
  process.exit(1);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main();
}
