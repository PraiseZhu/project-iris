#!/usr/bin/env node
import { FORMAL_ID, validateFormalEnvelope, buildFormalCall } from './lib/mivo-v9.mjs';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ROOT_DIR, SPEC_OVERVIEW_PATH, extractMjRules, loadAllCards } from './lib/common.mjs';
import { TIPS_GUIDE_PATH, evaluateTips } from './tips.mjs';
import { evaluateKitPreflight } from './kits.mjs';

export function tokenizeParams(paramSegment) {
  const tokens = [];
  const rawParts = paramSegment.trim().split(/\s+/).filter(Boolean);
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

/**
 * 检测 Midjourney 排列组合语法 `{a, b}`（支持嵌套与 `\,` 转义逗号）。
 * 只要存在一对平衡花括号内部包含未转义逗号，就会在一次提交中拆出多个任务。
 */
export function hasPermutationSyntax(rawText) {
  const s = String(rawText || '');
  const stack = [];
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '\\') {
      i += 1;
      continue;
    }
    if (ch === '{') {
      stack.push({ hasComma: false });
    } else if (ch === ',') {
      if (stack.length > 0) stack[stack.length - 1].hasComma = true;
    } else if (ch === '}') {
      if (stack.length > 0) {
        const frame = stack.pop();
        if (frame.hasComma) return true;
      }
    }
  }
  return false;
}

function matchVersionByAlias(candidate, rules) {
  const norm = String(candidate || '').trim().toLowerCase();
  if (!norm) return null;
  for (const [key, spec] of Object.entries(rules.versions || {})) {
    if (key.toLowerCase() === norm) return key;
    if (Array.isArray(spec.aliases) && spec.aliases.some((a) => String(a).toLowerCase() === norm)) {
      return key;
    }
  }
  return null;
}

export function resolveVersionKey(tokens, rules) {
  const nijiTok = tokens.find((t) => t.flag === '--niji');
  const vTok = tokens.find((t) => t.flag === '--v' || t.flag === '--version');
  if (nijiTok) {
    const val = (nijiTok.values[0] || '').trim();
    const matched = matchVersionByAlias(`niji${val}`, rules) || matchVersionByAlias(`niji ${val}`, rules);
    if (matched) return { key: matched, explicit: true, known: true, rawVersion: `--niji ${val}` };
    return { key: null, explicit: true, known: false, rawVersion: `--niji ${val || '(空)'}` };
  }
  if (vTok) {
    const val = (vTok.values[0] || '').trim();
    const matched = matchVersionByAlias(val, rules);
    if (matched) return { key: matched, explicit: true, known: true, rawVersion: `${vTok.flag} ${val}` };
    return { key: null, explicit: true, known: false, rawVersion: `${vTok.flag} ${val || '(空)'}` };
  }
  return { key: rules.default_version, explicit: false, known: true, rawVersion: null };
}

function checkValueAgainstSpec(flag, values, spec, { isHd = false, verSpec = null, channel } = {}) {
  const errs = [];
  if (!spec) return errs;
  const valStr = values.join(' ').trim();
  if (spec.type === 'flag') {
    if (values.length > 0) {
      errs.push(`参数 ${flag} 为开关参数，不应携带多余值「${valStr}」（参数后不可再接正文）`);
    }
    return errs;
  }
  if (spec.type === 'optional_text') return errs;
  if (spec.type === 'optional_enum') {
    if (values.length === 0) return errs;
    const allowedValues = flag === '--tile' && Array.isArray(verSpec?.tile_directions)
      ? verSpec.tile_directions_by_channel?.[channel] ?? verSpec.tile_directions
      : (spec.values || []);
    if (allowedValues.length === 0) {
      errs.push(`${verSpec?.label || '当前版本'} 当前通道仅放行无参数值的 ${flag}（不支持方向值「${valStr}」，单向 --tile x/y 适用于 MJ 8.X 及之后版本，具体以通道规则为准）`);
      return errs;
    }
    if (values.length > 1 || !allowedValues.includes(values[0].toLowerCase())) {
      errs.push(`参数 ${flag} 可选值仅限 ${allowedValues.join(' / ')}（或不带值），收到「${valStr}」`);
    }
    return errs;
  }
  if (values.length === 0) {
    errs.push(`参数 ${flag} 缺少取值`);
    return errs;
  }
  if (spec.type === 'text' || spec.type === 'string') return errs;
  if (spec.type === 'enum') {
    const v = values[0].toLowerCase();
    if (values.length > 1) {
      errs.push(`参数 ${flag} 后面出现多余文本「${values.slice(1).join(' ')}」（参数必须放在末尾）`);
    }
    if (!spec.values.includes(v)) {
      errs.push(`参数 ${flag} 取值「${values[0]}」不在合法列表 [${spec.values.join(', ')}] 内`);
    }
    return errs;
  }
  if (spec.type === 'ratio') {
    if (values.length > 1) {
      errs.push(`参数 ${flag} 后面出现多余文本「${values.slice(1).join(' ')}」`);
    }
    const m = /^(\d+):(\d+)$/.exec(values[0]);
    if (!m) {
      errs.push(`参数 ${flag} 画幅须为整数比（如 16:9、139:100，禁止小数或标点），收到「${values[0]}」`);
      return errs;
    }
    const a = Number(m[1]);
    const b = Number(m[2]);
    if (a <= 0 || b <= 0) {
      errs.push(`参数 ${flag} 比例分子分母须大于 0`);
      return errs;
    }
    const ratio = Math.max(a / b, b / a);
    const limit = isHd ? spec.max_ratio_hd : spec.max_ratio_sd;
    if (ratio > limit) {
      errs.push(`参数 ${flag} 比例 ${values[0]} 超过${isHd ? 'HD' : 'SD'}上限 ${limit}:1`);
    }
    return errs;
  }
  if (spec.type === 'number' || spec.type === 'integer') {
    if (values.length > 1) {
      errs.push(`参数 ${flag} 后面出现多余文本「${values.slice(1).join(' ')}」`);
    }
    const raw = values[0];
    const num = Number(raw);
    if (!Number.isFinite(num) || (spec.type === 'integer' && !Number.isInteger(num))) {
      errs.push(`参数 ${flag} 需要${spec.type === 'integer' ? '整数' : '数值'}，收到「${raw}」`);
      return errs;
    }
    if (num < spec.min || num > spec.max) {
      errs.push(`参数 ${flag} 取值 ${raw} 超出范围 ${spec.min}–${spec.max}`);
    }
    return errs;
  }
  return errs;
}

/**
 * 剥离正文中的合法 HTTP(S) 网址：
 * - 先完整解析 URL，路径/查询/片段/IPv6 中含 `::` 或 `::数字`（如 `/pic::123`、`?range=01::03`、`/pic::front.jpg`）均放行；
 * - 仅在 URL 无查询/片段且明确以文件扩展名附着权重（如 `.jpg::2`、`.png::-0.5`）或裸 `::` 结尾时保留尾部权重后缀供后续规则拦截（#14）。
 */
export function stripUrlsPreserveTrailingWeight(text) {
  return String(text || '').replace(/https?:\/\/\S+/gi, (token) => {
    let core = token;
    const trailingPunct = core.match(/[.,;!?)\]]+$/);
    const punct = trailingPunct ? trailingPunct[0] : '';
    if (punct) core = core.slice(0, -punct.length);

    // Parse full URL first so valid URLs with ::digits in path/query/hash are never misread as weights (#14)
    let parsed;
    try {
      parsed = new URL(core);
    } catch {
      return token;
    }
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) {
      return token;
    }

    // Only strip explicit trailing MJ weight attached to an image/file URL without query/hash:
    // 1. Bare trailing :: (e.g. https://example.org/pic.jpg:: or https://example.org/pic.jpg:: 2)
    // 2. File extension + ::<number> (e.g. https://example.org/pic.jpg::2, https://example.org/pic::front.jpg::2, .png::-0.5)
    if (!parsed.search && !parsed.hash) {
      if (parsed.pathname.endsWith('::')) {
        return `::${punct}`;
      }
      const extWeightMatch = parsed.pathname.match(/\.[a-z0-9]{2,5}(::[+-]?(?:\d+(?:\.\d+)?|\.\d+))$/i);
      if (extWeightMatch) {
        return `${extWeightMatch[1]}${punct}`;
      }
    }

    return punct;
  });
}

function checkSubmitModeConstraints(raw, tokens, r, { errors, warnings, suggestions }) {
  const cfg = r.submit_mode || {};
  const forbidden = new Set((cfg.forbidden_params || ['--r', '--repeat']).map((p) => p.toLowerCase()));
  for (const t of tokens) {
    if (t.flag && forbidden.has(t.flag)) {
      errors.push(`代点提交模式（--submit）禁止参数 ${t.flag}：单次提交只能对应 1 个任务，用户要几组请逐次提交`);
      suggestions.push(`移除 ${t.flag}，按用户需要的组数逐次单任务提交（常规每次 1 组 4 张图）`);
    }
  }
  if (cfg.forbid_permutations !== false && hasPermutationSyntax(raw)) {
    errors.push('代点提交模式（--submit）禁止 `{a, b}` 排列组合语法：一次提交会展开为多个任务');
    suggestions.push('展开花括号排列组合，拆为单条确定提示词逐次提交');
  }
  if (tokens.some((t) => t.flag === '--draft')) {
    warnings.push('代点提示：--draft 下 V7 出 4 张、V8.X 与 V9 一次出 24 张（依据 2026-12-15 官方快照），代点前务必核对网页 Draft 开关与模型设置并确认符合用户要求张数');
  }
}

export function preflightPrompt(
  prompt,
  {
    video = false,
    submit = false,
    channel = 'mj-web',
    webEdit = false,
    rules = null,
    specPath = SPEC_OVERVIEW_PATH,
    tips = undefined,
    tipsPath = TIPS_GUIDE_PATH,
    kit = null,
    use = null,
    rootDir = ROOT_DIR,
    kitsDir = null,
  } = {},
) {
  const r = rules || extractMjRules(specPath);
  const raw = String(prompt || '').trim();
  const errors = [];
  const warnings = [];
  const suggestions = [];

  if (!raw) {
    return {
      ok: false,
      mode: video ? 'video' : 'image',
      submit,
      version: video ? (r.video?.model_version || 'video-v1') : `V${r.default_version}`,
      errors: ['提示词为空'],
      warnings,
      suggestions,
      hints: [],
    };
  }

  // Detect glued parameters like "portrait--ar 2:3"
  if (/[^\s]--[a-zA-Z]/.test(raw.replace(/https?:\/\/\S+/g, ''))) {
    errors.push('检测到紧贴正文的参数（如 word--ar），参数 -- 前必须保留空格');
    suggestions.push('在参数 -- 前添加空格');
  }

  const firstParamIdx = raw.search(/(?:^|\s)--[a-zA-Z]/);
  const body = firstParamIdx >= 0 ? raw.slice(0, firstParamIdx).trim() : raw;
  const paramSegment = firstParamIdx >= 0 ? raw.slice(firstParamIdx).trim() : '';
  const tokens = paramSegment ? tokenizeParams(paramSegment) : [];
  const flagSet = new Set(tokens.map((t) => t.flag).filter(Boolean));

  // Check trailing punctuation inside parameter values (except --no and URLs)
  for (const t of tokens) {
    if (!t.flag || t.flag === '--no' || t.flag === '--end' || t.flag === '--sref') continue;
    for (const v of t.values) {
      if (/[,.!?;，。；！]$/.test(v) && !/^https?:\/\//.test(v)) {
        errors.push(`参数 ${t.flag} 取值尾部包含标点「${v}」`);
        suggestions.push(`移除 ${t.flag} 参数后的标点符号`);
      }
    }
  }

  // Submit mode guardrails (#1): applies to both image and video modes
  if (submit) {
    checkSubmitModeConstraints(raw, tokens, r, { errors, warnings, suggestions });
  }

  const videoWhitelist = new Set(r.video?.whitelist || []);
  const videoAutoDetect = new Set(r.video?.auto_detect_params || []);
  const inferredVideo = video || tokens.some((t) => t.flag && videoAutoDetect.has(t.flag));

  if (inferredVideo) {
    for (const t of tokens) {
      if (!t.flag) continue;
      if (!videoWhitelist.has(t.flag)) {
        errors.push(`视频模式仅允许白名单参数 [${[...videoWhitelist].join(', ')}]，不允许 ${t.flag}`);
        suggestions.push(`移除视频不支持的参数 ${t.flag}`);
        continue;
      }
      const vSpec = r.video?.ranges?.[t.flag];
      for (const e of checkValueAgainstSpec(t.flag, t.values, vSpec)) {
        errors.push(e);
      }
    }
    for (const c of r.conflicts || []) {
      const groups = c.aliases || c.params.map((p) => [p]);
      const matched = groups.every((g) => g.some((alias) => flagSet.has(alias)));
      if (matched) {
        if (c.severity === 'error') errors.push(c.reason);
        else warnings.push(c.reason);
      }
    }
    const videoVersion = r.video?.model_version || 'video-v1';
    if (kit !== null && kit !== undefined) {
      errors.push('视频模式不支持 --kit 风格套装校验');
    } else if (use !== null && use !== undefined) {
      errors.push('使用 --use 时必须同时指定 --kit <套装编号>');
    }
    const hints = evaluateTips({
      body,
      tokens,
      channel: 'mj-web',
      versionKey: videoVersion,
      tipsData: tips,
      tipsPath,
    });
    return {
      ok: errors.length === 0,
      mode: 'video',
      submit,
      version: videoVersion,
      errors,
      warnings,
      suggestions: [...new Set(suggestions)],
      hints,
    };
  }

  if (use !== null && use !== undefined && (kit === null || kit === undefined)) {
    errors.push('使用 --use 时必须同时指定 --kit <套装编号>');
  }

  // Image mode: resolve version strictly from mj-rules; NEVER silently fall back on unknown explicit version (#14)
  const ver = resolveVersionKey(tokens, r);
  if (!ver.known) {
    const supportedLabels = Object.values(r.versions || {}).map((v) => v.label).join(' / ');
    errors.push(`未在规则库中定义的模型版本「${ver.rawVersion}」：当前仅支持校验 [${supportedLabels}]，已停止判断以防误判`);
    suggestions.push(`请改用受支持版本（默认 V${r.default_version}，或 --v 8.2 / --v 7 / --niji 8）`);
    return {
      ok: false,
      mode: 'image',
      submit,
      version: `unknown(${ver.rawVersion})`,
      errors,
      warnings,
      suggestions: [...new Set(suggestions)],
      hints: [],
    };
  }

  const verSpec = r.versions?.[ver.key];
  const isV9 = ver.key === r.default_version;
  const webVersion = channel === 'mj-web' ? r.channels?.['mj-web']?.versions?.[ver.key] : null;
  if (webVersion) {
    const versionCount = tokens.filter((t) => ['--version', '--v', '--niji'].includes(t.flag)).length;
    if (versionCount > 1) errors.push('网页提示词只能指定一个版本');
    for (const flag of webVersion.unsupported || []) {
      if (flagSet.has(flag)) errors.push(verSpec.label + ' 网页端不支持 ' + flag);
    }
    if (tokens.filter((t) => ['--ar', '--aspect'].includes(t.flag)).length > 1) {
      errors.push('网页提示词只能指定一个画幅');
    }
    if (flagSet.has('--draft') && (flagSet.has('--hd') || flagSet.has('--sd'))) {
      errors.push('Draft、Standard 和 HD 只能选择一种');
    }
    const edit = webEdit || flagSet.has('--edit');
    const engine = edit ? webVersion.edit_model : ver.key;
    if (edit && engine !== ver.key && r.versions[engine]) {
      const valid = new Set(r.versions[engine].valid_params);
      for (const flag of flagSet) {
        if (!valid.has(flag)) errors.push('实际编辑模型 V' + engine + ' 不支持 ' + flag);
      }
    }
    const codes = tokens.filter((t) => t.flag === '--sref').flatMap((t) => t.values)
      .map((s) => s.split('::')[0]).filter((s) => /^(?:\d+|random)$/i.test(s));
    const rejected = (r.sref_version_rejects?.[engine] || []).map(String);
    const sv = tokens.find((t) => t.flag === '--sv')?.values[0];
    if (sv && rejected.includes(sv)) errors.push('模型 ' + engine + ' 不兼容 --sv ' + sv);
    if (sv && codes.length && webVersion.code_sv && !webVersion.code_sv.includes(sv)) {
      errors.push('该版本的数字风格码或 random 仅支持 --sv ' + webVersion.code_sv.join(' 或 '));
    }
    if (sv && !webVersion.code_sv && !rejected.includes(sv)) {
      warnings.push('当前模型的 --sv 兼容性尚未确认，提交前请核对网页');
    }
    if (codes.length && rejected.length) {
      const index = buildCardsSrefIndex(rootDir, { readParamVersion: true });
      for (const code of codes) {
        const versions = (index.get(code) || []).map((entry) => String(entry.sref_version));
        if (!versions.includes(engine) && versions.some((v) => rejected.includes(v))) {
          errors.push('风格码 ' + code + ' 与模型 ' + engine + ' 不兼容');
        }
      }
    }
    if (flagSet.has('--oref')) {
      const omni = r.channels['mj-web'].references.omni;
      const images = tokens.filter((t) => t.flag === '--oref').flatMap((t) => t.values);
      if (images.length !== omni.max_images || !body) errors.push('Omni Reference 需要一张图和文字正文');
      for (const flag of omni.conflicts) {
        if (flagSet.has(flag)) errors.push('Omni Reference 不兼容 ' + flag);
      }
      if (tokens.some((t) => ['--q', '--quality'].includes(t.flag) && omni.blocked_quality.includes(t.values[0]))) {
        errors.push('Omni Reference 不兼容 --q 4');
      }
    }
  }

  // Check :: multi-prompt weights in prompt body (parameter-level --sref weights live in paramSegment and remain allowed).
  // Recognize full parseable HTTP(S) URLs (even when path/query/IPv6 contains ::), while still catching trailing ::weight (#14).
  const bodyWithoutUrls = stripUrlsPreserveTrailingWeight(body);
  if (/::/.test(bodyWithoutUrls)) {
    if (verSpec && verSpec.supports_multi_prompt_weights === false) {
      errors.push(`${verSpec.label} 不支持 :: 多重提示词权重语法`);
      if (r.removed_in_v9?.['::']) suggestions.push(r.removed_in_v9['::']);
    }
  }

  const validSet = new Set(verSpec?.valid_params || []);
  const isHd = flagSet.has('--hd');

  for (const t of tokens) {
    if (!t.flag) continue;
    if (isV9 && r.removed_in_v9?.[t.flag]) {
      errors.push(`参数 ${t.flag} 在 V9 已移除或不支持：${r.removed_in_v9[t.flag]}`);
      suggestions.push(r.removed_in_v9[t.flag]);
      continue;
    }
    if (!validSet.has(t.flag)) {
      if (r.removed_in_v9?.[t.flag]) {
        errors.push(`参数 ${t.flag} 不适用于 ${verSpec?.label || ver.key}：${r.removed_in_v9[t.flag]}`);
        suggestions.push(r.removed_in_v9[t.flag]);
      } else {
        errors.push(`参数 ${t.flag} 不在 ${verSpec?.label || ver.key} 合法参数列表内`);
      }
      continue;
    }
    let spec = r.ranges?.[t.flag];
    if (t.flag === '--iw' && webVersion?.iw_max != null) spec = { ...spec, max: webVersion.iw_max };
    if (['--q', '--quality'].includes(t.flag) && webVersion?.quality) spec = { ...spec, values: webVersion.quality };
    for (const e of checkValueAgainstSpec(t.flag, t.values, spec, { isHd, verSpec, channel })) {
      errors.push(e);
    }
  }

  if (flagSet.has('--sref') && !body) {
    if (webVersion) errors.push('网页风格参考必须同时提供文本提示词正文');
    else warnings.push('使用 --sref 时官方建议同时提供文本提示词正文');
  }

  for (const c of r.conflicts || []) {
    const groups = c.aliases || c.params.map((p) => [p]);
    const matched = groups.every((g) => g.some((alias) => flagSet.has(alias)));
    if (matched) {
      if (c.severity === 'error') errors.push(c.reason);
      else warnings.push(c.reason);
    }
  }

  const hints = evaluateTips({
    body,
    tokens,
    channel: 'mj-web',
    versionKey: ver.key,
    tipsData: tips,
    tipsPath,
  });

  let kitId = null;
  let kitChannel = null;
  if (kit !== null && kit !== undefined) {
    const kitRes = evaluateKitPreflight({
      kitRef: typeof kit === 'string' ? kit : null,
      kit: typeof kit === 'object' ? kit : null,
      use,
      channel: 'mj-web',
      versionKey: ver.key,
      defaultAr: '1:1',
      body,
      tokens,
      rootDir,
      kitsDir,
      rules: r,
      specPath,
    });
    kitId = kitRes.kit_id || null;
    kitChannel = kitRes.target || null;
    for (const e of kitRes.errors) errors.push(e);
    for (const w of kitRes.warnings) warnings.push(w);
    for (const h of kitRes.hints) hints.push(h);
  }

  const result = {
    ok: errors.length === 0,
    mode: 'image',
    submit,
    version: verSpec?.label || ver.key,
    errors,
    warnings,
    suggestions: [...new Set(suggestions)],
    hints,
  };
  if (kit !== null && kit !== undefined) {
    result.kit = kitId;
    result.kit_channel = kitChannel;
  }
  return result;
}

const DENY_SEGMENT_ALIASES = Object.freeze({
  q: ['--q', '--quality'],
  s: ['--s', '--stylize'],
  p: ['--p', '--profile'],
});

export function buildCardsSrefIndex(cardsOrRootDir = ROOT_DIR, { readParamVersion = false } = {}) {
  const cards = Array.isArray(cardsOrRootDir) ? cardsOrRootDir : loadAllCards(cardsOrRootDir);
  const index = new Map();
  for (const card of cards) {
    if (!card || typeof card !== 'object' || !card.params) continue;
    const tokens = tokenizeParams(String(card.params));
    // 部分旧卡片只在原始参数中记录 --sv。网页预检要在剥离参数前保留该信息。
    const paramVersion = readParamVersion ? tokens.find((t) => t.flag === '--sv')?.values[0] : null;
    for (const tok of tokens) {
      if (tok.flag !== '--sref') continue;
      for (const rawVal of tok.values) {
        const m = /^(\d+)(?:::.*)?$/.exec(String(rawVal || '').trim());
        if (!m) continue;
        const code = m[1];
        if (!index.has(code)) index.set(code, []);
        index.get(code).push({
          card_id: card.id,
          sref_version: card.sref_version ?? paramVersion ?? null,
        });
      }
    }
  }
  return index;
}

function normalizeEnabledVersion(raw) {
  return String(raw || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

function mapEnabledVersionToRuleKey(enabledVersion) {
  const norm = normalizeEnabledVersion(enabledVersion);
  let m = /^--(?:v|version)\s+(\S+)$/.exec(norm);
  if (m) return { ruleKey: m[1], displayVersion: m[1] };
  m = /^--niji\s+(\S+)$/.exec(norm);
  if (m) return { ruleKey: `niji${m[1]}`, displayVersion: `niji ${m[1]}` };
  return { ruleKey: null, displayVersion: norm };
}

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function unwrapMivoAbility(rawAbility, expectedCapability) {
  if (!isPlainObject(rawAbility)) {
    return { schema: null, error: '能力文件不是合法 JSON 对象' };
  }

  if (isPlainObject(rawAbility.result) && 'capability' in rawAbility.result) {
    const error = validateFormalEnvelope(rawAbility);
    return { schema: error ? null : rawAbility.result.capability, error, formal: true };
  }

  // Shape 1: bare schema ({ id, models, request, ... })
  if ('id' in rawAbility && 'models' in rawAbility) {
    return { schema: rawAbility, error: null };
  }

  // Shape 2: plugin tool envelope ({ id, schema })
  if ('schema' in rawAbility && !('result' in rawAbility)) {
    if (rawAbility.id !== expectedCapability) {
      return {
        schema: null,
        error: `能力文件外层 id 不匹配：期望 ${expectedCapability}，实际 ${String(rawAbility.id ?? '(空)')}`,
      };
    }
    if (!isPlainObject(rawAbility.schema)) {
      return { schema: null, error: '能力文件缺少合法的 schema 对象' };
    }
    return { schema: rawAbility.schema, error: null };
  }

  // Shape 3: ghost_call envelope ({ ok, result: { id, schema } })
  if ('ok' in rawAbility || 'result' in rawAbility) {
    if (rawAbility.ok !== true) {
      return {
        schema: null,
        error: `能力文件外层 ok 不为 true（ok=${String(rawAbility.ok)}）`,
      };
    }
    if (!isPlainObject(rawAbility.result)) {
      return { schema: null, error: '能力文件缺少合法的 result 对象' };
    }
    if (rawAbility.result.id !== expectedCapability) {
      return {
        schema: null,
        error: `能力文件外层 result.id 不匹配：期望 ${expectedCapability}，实际 ${String(rawAbility.result.id ?? '(空)')}`,
      };
    }
    if (!isPlainObject(rawAbility.result.schema)) {
      return { schema: null, error: '能力文件缺少合法的 result.schema 对象' };
    }
    return { schema: rawAbility.result.schema, error: null };
  }

  return {
    schema: null,
    error: '能力文件结构无法识别（期望裸 schema、{id, schema} 或 {ok:true, result:{id, schema}}）',
  };
}

function validateMivoAbility(rawAbility, expectedCapability) {
  const { schema: ability, error: unwrapErr, formal } = unwrapMivoAbility(rawAbility, expectedCapability);
  if (unwrapErr) return { schema: null, error: unwrapErr };

  if (ability.id !== (formal ? FORMAL_ID : expectedCapability)) {
    return {
      schema: null,
      error: `能力文件 id 不匹配：期望 ${expectedCapability}，实际 ${String(ability.id ?? '(空)')}`,
    };
  }
  if (!Array.isArray(ability.models) || ability.models.length === 0) {
    return { schema: null, error: '能力文件缺少 models[0]' };
  }
  const enabledVersions = ability.models[0]?.enabledVersions;
  if (!Array.isArray(enabledVersions) || enabledVersions.length === 0) {
    return { schema: null, error: '能力文件缺少 models[0].enabledVersions' };
  }
  if (!ability.request || typeof ability.request !== 'object') {
    return { schema: null, error: '能力文件缺少 request 对象' };
  }
  if (!ability.request.variants || typeof ability.request.variants !== 'object' || Array.isArray(ability.request.variants)) {
    return { schema: null, error: '能力文件缺少 request.variants' };
  }
  const ratioEnum = ability.request.parameters?.['/payload/imgRatio']?.enum;
  if (!Array.isArray(ratioEnum) || ratioEnum.length === 0) {
    return { schema: null, error: '能力文件缺少 request.parameters["/payload/imgRatio"].enum' };
  }
  return { schema: ability, error: null, formal };
}

function extractMivoCardsEntries(cardsIndex, code) {
  if (!cardsIndex) return [];
  if (cardsIndex instanceof Map) {
    const val = cardsIndex.get(code);
    if (!val) return [];
    return Array.isArray(val) ? val : [val];
  }
  if (typeof cardsIndex === 'object') {
    const val = cardsIndex[code];
    if (!val) return [];
    return Array.isArray(val) ? val : [val];
  }
  return [];
}

export function preflightForMivo(
  prompt,
  {
    ability: rawAbility,
    rules = null,
    cardsIndex = null,
    rootDir = ROOT_DIR,
    specPath = SPEC_OVERVIEW_PATH,
    video = false,
    tips = undefined,
    tipsPath = TIPS_GUIDE_PATH,
    kit = null,
    use = null,
    kitsDir = null,
  } = {},
) {
  if (video) {
    return {
      ok: false,
      exitCode: 1,
      target: 'mivo',
      version: null,
      errors: ['Mivo 的 MJ 视频当前不可用，禁止经 Mivo 提交视频任务'],
      warnings: [],
      hints: [],
      mivo_call: null,
    };
  }

  const r = rules || extractMjRules(specPath);
  const mivoCfg = r.channels?.mivo || {};
  const expectedCapability = mivoCfg.capability || 'mivo.image.midjourney';
  const ratioFlags = new Set((mivoCfg.ratio_flags || ['--ar', '--aspect']).map((f) => f.toLowerCase()));
  const versionFlags = new Set((mivoCfg.version_flags || ['--v', '--version', '--niji']).map((f) => f.toLowerCase()));

  const { schema: ability, error: abilityErr, formal } = validateMivoAbility(rawAbility, expectedCapability);
  if (abilityErr) {
    return {
      ok: false,
      exitCode: 2,
      target: 'mivo',
      version: null,
      errors: [abilityErr],
      warnings: [],
      hints: [],
      mivo_call: null,
    };
  }

  const raw = String(prompt || '').trim();
  const errors = [];
  const warnings = [];
  if (!raw) {
    return {
      ok: false,
      exitCode: 1,
      target: 'mivo',
      version: null,
      errors: ['提示词为空'],
      warnings: [],
      hints: [],
      mivo_call: null,
    };
  }

  const firstParamIdx = raw.search(/(?:^|\s)--[a-zA-Z]/);
  const body = firstParamIdx >= 0 ? raw.slice(0, firstParamIdx).trim() : raw;
  const paramSegment = firstParamIdx >= 0 ? raw.slice(firstParamIdx).trim() : '';
  const tokens = paramSegment ? tokenizeParams(paramSegment) : [];

  // Reject video flags inside prompt as well when targeting Mivo
  const videoAutoDetect = new Set(r.video?.auto_detect_params || []);
  if (tokens.some((t) => t.flag && videoAutoDetect.has(t.flag))) {
    return {
      ok: false,
      exitCode: 1,
      target: 'mivo',
      version: null,
      errors: ['Mivo 的 MJ 视频当前不可用，禁止经 Mivo 提交视频任务'],
      warnings: [],
      hints: [],
      mivo_call: null,
    };
  }

  // 1. Resolve target version against ability.models[0].enabledVersions
  const enabledVersions = ability.models[0].enabledVersions.map((v) => String(v).trim()).filter(Boolean);
  const enabledNormMap = new Map(enabledVersions.map((v) => [normalizeEnabledVersion(v), v]));

  const versionTokens = tokens.filter((t) => t.flag && versionFlags.has(t.flag));
  if (versionTokens.length > 1) {
    const rawFlags = versionTokens.map((t) => [t.rawFlag, ...t.values].join(' ').trim()).join('、');
    errors.push(`提示词包含多个版本参数（${rawFlags}），请只保留一个模型版本`);
    return {
      ok: false,
      exitCode: 1,
      target: 'mivo',
      version: null,
      errors,
      warnings,
      hints: [],
      mivo_call: null,
    };
  }

  const vTok = tokens.find((t) => t.flag === '--v' || t.flag === '--version');
  const nijiTok = tokens.find((t) => t.flag === '--niji');
  let selectedEnabledVersion = null;
  let explicitVersion = false;

  if (vTok && nijiTok) {
    errors.push('--v/--version 与 --niji 不能同时指定，请二选一');
  }

  if (nijiTok) {
    explicitVersion = true;
    const val = (nijiTok.values[0] || '').trim();
    const candidate = `--niji ${val}`.trim();
    const matched = enabledNormMap.get(normalizeEnabledVersion(candidate));
    if (!matched) {
      errors.push(
        `Mivo 当前未开放 ${candidate}；可改用 ${enabledVersions.join(' / ')}（风格可能不同），或在你明确要求时走网页代点`,
      );
      return {
        ok: false,
        exitCode: 1,
        target: 'mivo',
        version: val ? `niji${val}` : 'niji',
        errors,
        warnings,
        hints: [],
        mivo_call: null,
      };
    }
    selectedEnabledVersion = matched;
  } else if (vTok) {
    explicitVersion = true;
    const val = (vTok.values[0] || '').trim();
    const candidate = `--v ${val}`.trim();
    const matched = enabledNormMap.get(normalizeEnabledVersion(candidate));
    if (!matched) {
      errors.push(
        `Mivo 当前未开放 ${candidate}；可改用 ${enabledVersions.join(' / ')}（风格可能不同），或在你明确要求时走网页代点`,
      );
      return {
        ok: false,
        exitCode: 1,
        target: 'mivo',
        version: val || null,
        errors,
        warnings,
        hints: [],
        mivo_call: null,
      };
    }
    selectedEnabledVersion = matched;
  } else {
    selectedEnabledVersion = formal
      ? enabledVersions.find(v => v === '--v 9')
      : enabledVersions.find((v) => /^--v\s+/i.test(v)) || null;
    if (formal && !selectedEnabledVersion &&
        enabledVersions.some(v => /^--(?:v|version|niji)\s+\d+(?:\.\d+)?$/i.test(v))) {
      return { ok: false, exitCode: 1, target: 'mivo', version: '9',
        errors: ['正式 Mivo 当前未开放 --v 9'], warnings, hints: [], mivo_call: null };
    }
    if (!selectedEnabledVersion) {
      return {
        ok: false,
        exitCode: 2,
        target: 'mivo',
        version: null,
        errors: ['能力文件 models[0].enabledVersions 中未找到默认 --v 版本'],
        warnings: [],
        hints: [],
        mivo_call: null,
      };
    }
  }

  // 2. Map selected enabled version to mj-rules.versions key
  const { ruleKey } = mapEnabledVersionToRuleKey(selectedEnabledVersion);
  if (!ruleKey || !r.versions?.[ruleKey]) {
    errors.push(`资源库未收录该版本规则（${selectedEnabledVersion}）`);
    return {
      ok: false,
      exitCode: 1,
      target: 'mivo',
      version: ruleKey || selectedEnabledVersion,
      errors,
      warnings,
      hints: [],
      mivo_call: null,
    };
  }

  if (formal && selectedEnabledVersion !== '--v 9') {
    return { ok: false, exitCode: 1, target: 'mivo', version: ruleKey,
      errors: ['正式 Mivo 入口当前只适配 MJ V9 的常规文生图'], warnings, hints: [], mivo_call: null };
  }

  // Verify variant exists in ability.request.variants (Hard-stop: never guess defaults)
  const variant = ability.request.variants[selectedEnabledVersion];
  if (!variant || typeof variant !== 'object') {
    return {
      ok: false,
      exitCode: 2,
      target: 'mivo',
      version: ruleKey,
      errors: [`能力文件 request.variants 缺少 ${selectedEnabledVersion} 定义`],
      warnings: [],
      hints: [],
      mivo_call: null,
    };
  }

  // 3. Reuse existing preflightPrompt with resolved version and submit=true
  const promptForBase = explicitVersion ? raw : `${raw} ${selectedEnabledVersion}`;
  const baseRes = preflightPrompt(promptForBase, { submit: true, channel: 'mivo', rules: r, tips: null });
  for (const e of baseRes.errors) {
    if (!errors.includes(e)) errors.push(e);
  }
  for (const w of baseRes.warnings) {
    if (!warnings.includes(w)) warnings.push(w);
  }

  // 4. Check ability.request.variants[<version>].deny
  const deniedFlagToPath = new Map();
  for (const denyPath of variant.deny || []) {
    const seg = String(denyPath || '').split('/').filter(Boolean).pop();
    if (!seg) continue;
    const segLower = seg.toLowerCase();
    const cliFlags = DENY_SEGMENT_ALIASES[segLower] || [`--${segLower}`];
    for (const f of cliFlags) {
      deniedFlagToPath.set(f, denyPath);
    }
  }
  const reportedDenied = new Set();
  for (const t of tokens) {
    if (t.flag && deniedFlagToPath.has(t.flag) && !reportedDenied.has(t.flag)) {
      reportedDenied.add(t.flag);
      errors.push(`Mivo ${selectedEnabledVersion} 禁止参数 ${t.flag}（${deniedFlagToPath.get(t.flag)}）`);
    }
  }

  // 5. Validate aspect ratio against /payload/imgRatio enum and strip from prompt
  const allowedRatios = ability.request.parameters['/payload/imgRatio'].enum.map(String);
  const defaultRatio = String(ability.request.parameters['/payload/imgRatio'].default || '1:1');
  let ratio = defaultRatio;
  for (const t of tokens) {
    if (!t.flag || !ratioFlags.has(t.flag)) continue;
    const val = (t.values[0] || '').trim();
    if (!val || !allowedRatios.includes(val)) {
      errors.push(`Mivo 不支持比例「${val || '(空)'}」，可用比例：[${allowedRatios.join(', ')}]`);
    } else {
      ratio = val;
    }
  }

  // 6. Validate --sref values (URL rejection, cardsIndex sv4 rejection, unknown/random warnings)
  const rejectedSrefVersions = new Set((r.sref_version_rejects?.[ruleKey] || []).map(String));
  const idx = cardsIndex !== null ? cardsIndex : buildCardsSrefIndex(rootDir);
  for (const t of tokens) {
    if (t.flag !== '--sref') continue;
    for (const rawVal of t.values) {
      const val = String(rawVal || '').trim();
      if (!val) continue;
      if (/^https?:\/\//i.test(val) || val.includes('://')) {
        errors.push(`Mivo 暂不支持图片风格参考（实测 H 被忽略）：${val}`);
        continue;
      }
      if (val.toLowerCase() === 'random') {
        warnings.push('使用 --sref random：每次结果不同');
        continue;
      }
      const codeMatch = /^(\d+)(?:::.*)?$/.exec(val);
      if (!codeMatch) continue;
      const code = codeMatch[1];
      const entries = extractMivoCardsEntries(idx, code);
      if (entries.length === 0) {
        warnings.push(`风格码 ${code} 不在资源库中，效果未验证`);
        continue;
      }
      const hasExactTarget = entries.some((e) => {
        const sv = typeof e === 'string' ? e : e?.sref_version;
        return sv != null && String(sv) === ruleKey;
      });
      if (hasExactTarget) {
        continue;
      }
      const rejectedEntry = entries.find((e) => {
        const sv = typeof e === 'string' ? e : e?.sref_version;
        return sv != null && rejectedSrefVersions.has(String(sv));
      });
      if (rejectedEntry) {
        const sv = typeof rejectedEntry === 'string' ? rejectedEntry : rejectedEntry.sref_version;
        const cid = typeof rejectedEntry === 'string' ? `sref-${code}` : (rejectedEntry.card_id || `sref-${code}`);
        errors.push(`风格码 ${code}（卡片 ${cid}）为旧版 sv${sv}，Mivo MJ ${ruleKey} 不可复现或直接拒绝，已拦截`);
      }
    }
  }

  // 7. Validate --sv N against rejectedSrefVersions
  for (const t of tokens) {
    if (t.flag !== '--sv') continue;
    for (const rawVal of t.values) {
      const val = String(rawVal || '').trim();
      if (rejectedSrefVersions.has(val)) {
        errors.push(`Mivo MJ ${ruleKey} 拒绝 --sv ${val}（sv${val} 不兼容 MJ ${ruleKey}）`);
      }
    }
  }

  // 8. Build cleaned prompt (strip version and ratio flags) and extra string
  const keptParamParts = [];
  for (const t of tokens) {
    if (t.flag && (versionFlags.has(t.flag) || ratioFlags.has(t.flag))) continue;
    if (t.flag) keptParamParts.push([t.rawFlag, ...t.values].join(' '));
    else keptParamParts.push(t.rawFlag);
  }
  const cleanedPrompt = [body, ...keptParamParts].filter(Boolean).join(' ').trim();
  const extra = `MJ ${ruleKey}；比例 ${ratio}；payload.smarted=false（关闭提示词润色）；提示词里的参数原样保留`;
  const hints = evaluateTips({
    body,
    tokens,
    channel: 'mivo',
    versionKey: ruleKey,
    tipsData: tips,
    tipsPath,
  });

  let kitId = null;
  let kitChannel = null;
  if (use !== null && use !== undefined && (kit === null || kit === undefined)) {
    errors.push('使用 --use 时必须同时指定 --kit <套装编号>');
  } else if (kit !== null && kit !== undefined) {
    const kitRes = evaluateKitPreflight({
      kitRef: typeof kit === 'string' ? kit : null,
      kit: typeof kit === 'object' ? kit : null,
      use,
      channel: 'mivo',
      versionKey: ruleKey,
      defaultAr: defaultRatio,
      body,
      tokens,
      rootDir,
      kitsDir,
      rules: r,
      specPath,
    });
    kitId = kitRes.kit_id || null;
    kitChannel = kitRes.target || null;
    for (const e of kitRes.errors) errors.push(e);
    for (const w of kitRes.warnings) warnings.push(w);
    for (const h of kitRes.hints) hints.push(h);
  }

  const call = formal
    ? buildFormalCall({ ability, body, ratio, tokens, errors })
    : { tool: 'aigc_run', args: { capability: expectedCapability, mediaType: 'image', prompt: cleanedPrompt, extra } };
  const out = {
    ok: errors.length === 0,
    exitCode: errors.length === 0 ? 0 : 1,
    target: 'mivo',
    version: ruleKey,
    protocol: formal ? 'formal-v2' : 'legacy',
    submitted: false,
    errors,
    warnings,
    hints,
    mivo_call: errors.length === 0 ? call : null,
  };
  if (kit !== null && kit !== undefined) {
    out.kit = kitId;
    out.kit_channel = kitChannel;
  }
  return out;
}

function main() {
  const args = process.argv.slice(2);
  let video = false;
  let submit = false;
  const json = args.includes('--json');
  let target = null;
  let abilityPath = null;
  let kit = null;
  let use = null;
  let kitsDir = null;
  const cliErrors = [];
  const parts = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--video-mode') video = true;
    else if (args[i] === '--submit' || args[i] === '--agent-submit') submit = true;
    else if (args[i] === '--json') continue;
    else if (args[i] === '--target' && args[i + 1]) target = args[++i];
    else if (args[i] === '--ability' && args[i + 1]) abilityPath = args[++i];
    else if (args[i] === '--kit') {
      if (i + 1 >= args.length || args[i + 1].startsWith('--')) {
        cliErrors.push('--kit 缺少风格套装编号');
      } else if (!args[i + 1].trim()) {
        i += 1;
        cliErrors.push('--kit 不能为空');
      } else {
        kit = args[++i];
      }
    } else if (args[i] === '--use') {
      if (i + 1 >= args.length || args[i + 1].startsWith('--')) {
        cliErrors.push('--use 缺少用途名称');
      } else if (!args[i + 1].trim()) {
        i += 1;
        cliErrors.push('--use 不能为空');
      } else {
        use = args[++i];
      }
    } else if (args[i] === '--kits-dir') {
      if (i + 1 >= args.length || args[i + 1].startsWith('--')) {
        cliErrors.push('--kits-dir 缺少目录路径');
      } else if (!args[i + 1].trim()) {
        i += 1;
        cliErrors.push('--kits-dir 不能为空');
      } else {
        kitsDir = args[++i];
      }
    } else if (args[i] === '--video' && parts.length === 0) video = true;
    else parts.push(args[i]);
  }
  const prompt = parts.join(' ').trim();

  if (cliErrors.length > 0) {
    const errOut = target !== null
      ? {
        ok: false,
        target,
        version: null,
        errors: cliErrors,
        warnings: [],
        hints: [],
        mivo_call: null,
      }
      : {
        ok: false,
        mode: video ? 'video' : 'image',
        submit,
        version: null,
        errors: cliErrors,
        warnings: [],
        suggestions: [],
        hints: [],
      };
    if (json) console.log(JSON.stringify(errOut, null, 2));
    else {
      console.error('[preflight] 参数错误：');
      for (const e of cliErrors) console.error(`  ✗ ${e}`);
    }
    process.exit(1);
  }

  if (target !== null) {
    if (target !== 'mivo') {
      const errOut = {
        ok: false,
        target,
        version: null,
        errors: [`不支持的 --target 值：${target}（当前仅支持 mivo）`],
        warnings: [],
        hints: [],
        mivo_call: null,
      };
      if (json) console.log(JSON.stringify(errOut, null, 2));
      else console.error(`[preflight] 未通过：${errOut.errors[0]}`);
      process.exit(1);
    }

    if (video) {
      const errOut = {
        ok: false,
        target: 'mivo',
        version: null,
        errors: ['Mivo 的 MJ 视频当前不可用，禁止经 Mivo 提交视频任务'],
        warnings: [],
        hints: [],
        mivo_call: null,
      };
      if (json) console.log(JSON.stringify(errOut, null, 2));
      else console.error(`[preflight] 未通过：${errOut.errors[0]}`);
      process.exit(1);
    }

    if (!abilityPath || !existsSync(abilityPath)) {
      const msg = !abilityPath
        ? '使用 --target mivo 时必须提供 --ability <能力 JSON 路径>'
        : `找不到 Mivo 能力文件：${abilityPath}`;
      const errOut = {
        ok: false,
        target: 'mivo',
        version: null,
        errors: [msg],
        warnings: [],
        hints: [],
        mivo_call: null,
      };
      if (json) console.log(JSON.stringify(errOut, null, 2));
      else console.error(`[preflight] 能力文件错误：${msg}`);
      process.exit(2);
    }

    let ability;
    try {
      ability = JSON.parse(readFileSync(abilityPath, 'utf8'));
    } catch (e) {
      const msg = `Mivo 能力文件 JSON 解析失败（${abilityPath}）：${e.message}`;
      const errOut = {
        ok: false,
        target: 'mivo',
        version: null,
        errors: [msg],
        warnings: [],
        hints: [],
        mivo_call: null,
      };
      if (json) console.log(JSON.stringify(errOut, null, 2));
      else console.error(`[preflight] 能力文件错误：${msg}`);
      process.exit(2);
    }

    const res = preflightForMivo(prompt, { ability, kit, use, kitsDir });
    const exitCode = res.exitCode ?? (res.ok ? 0 : 1);
    const printable = {
      ok: res.ok,
      target: res.target,
      version: res.version,
      protocol: res.protocol, submitted: false,
      errors: res.errors,
      warnings: res.warnings,
      hints: res.hints || [],
      mivo_call: res.mivo_call,
    };
    if (res.kit !== undefined) printable.kit = res.kit;
    if (res.kit_channel !== undefined) printable.kit_channel = res.kit_channel;
    if (json) {
      console.log(JSON.stringify(printable, null, 2));
    } else if (res.ok) {
      const kitSuffix = res.kit_channel ? `，套装通道=${res.kit_channel}` : '';
      console.log(`[preflight] 通过（通道=mivo，版本=MJ ${res.version}${kitSuffix}）`);
      for (const w of res.warnings) console.log(`  ⚠ 提示：${w}`);
      for (const h of res.hints || []) console.log(`  💡 建议 [${h.id}]（${h.status}）：${h.text}`);
      if (res.mivo_call.tool === 'mivo_generate') {
        const { abilityId, body } = res.mivo_call.args;
        console.log(`  → abilityId: ${abilityId}`);
        console.log(`  → prompt: ${body.payload.prompt}`);
        console.log(`  → imgRatio: ${body.payload.imgRatio}`);
        console.log(`  → modelFormat: ${JSON.stringify(body.modelFormat)}`);
        console.log(`  → smarted: ${body.payload.smarted}`);
      } else {
        console.log(`  → prompt: ${res.mivo_call.args.prompt}`);
        console.log(`  → extra:  ${res.mivo_call.args.extra}`);
      }
    } else {
      console.error(`[preflight] 未通过（通道=mivo，版本=${res.version || 'unknown'}）：`);
      for (const e of res.errors) console.error(`  ✗ ${e}`);
      for (const w of res.warnings) console.error(`  ⚠ ${w}`);
      for (const h of res.hints || []) console.error(`  💡 建议 [${h.id}]（${h.status}）：${h.text}`);
    }
    process.exit(exitCode);
  }

  const result = preflightPrompt(prompt, { video, submit, kit, use, kitsDir });
  if (json) {
    console.log(JSON.stringify(result, null, 2));
  } else if (result.ok) {
    const kitSuffix = result.kit_channel ? `，套装通道=${result.kit_channel}` : '';
    console.log(`[preflight] 通过（模式=${result.mode}${result.submit ? '/代点' : ''}，版本=${result.version}${kitSuffix}）`);
    for (const w of result.warnings) console.log(`  ⚠ 提示：${w}`);
    for (const h of result.hints || []) console.log(`  💡 建议 [${h.id}]（${h.status}）：${h.text}`);
  } else {
    console.error(`[preflight] 未通过（模式=${result.mode}${result.submit ? '/代点' : ''}，版本=${result.version}）：`);
    for (const e of result.errors) console.error(`  ✗ ${e}`);
    for (const w of result.warnings) console.error(`  ⚠ ${w}`);
    for (const s of result.suggestions) console.error(`  → 建议：${s}`);
    for (const h of result.hints || []) console.error(`  💡 建议 [${h.id}]（${h.status}）：${h.text}`);
  }
  process.exit(result.ok ? 0 : 1);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main();
}

// Offline descriptors never grant permission to call a tool.
export function checkMediaTarget(target, request, bindings, rules = extractMjRules()) {
  const { fields, versions } = rules.media_recipe;
  const base = ['prompt', 'version', 'engine', 'mode', 'ratio', 'images'];
  const list = a => Array.isArray(a) && a.every(x => typeof x === 'string');
  if (target?.schema !== 'synthetic-mj/v1' || !list(target.fields) || !list(target.required)
    || !list(target.slots) || !list(target.ratios) || typeof target.shares !== 'boolean'
    || target.fields.some(k => !fields.includes(k)) || target.required.some(k => !target.fields.includes(k))
    || !base.every(k => target.required.includes(k)) || !Array.isArray(bindings)
    || !request || typeof request !== 'object' || !Array.isArray(request.images)) return ['契约、必填字段或附件声明不完整'];
  const errors = [];
  for (const k of target.required) if (!Object.hasOwn(request, k)) errors.push('缺少 ' + k);
  for (const k of Object.keys(request)) if (!target.fields.includes(k)) errors.push('目标不支持 ' + k);
  const { version, engine, mode, images, ratio, prompt, sref, iw, sw } = request;
  const model = rules.channels['mj-web'].versions[version];
  const edits = images.filter(i => i?.role === 'edit').length;
  const styles = images.some(i => i?.role === 'style');
  if (typeof version !== 'string' || !Object.hasOwn(versions, version) || !versions[version].includes(mode)
    || mode !== (edits ? 'edit' : 'imagine') || engine !== (edits ? model?.edit_model : version)
    || edits > model?.edit_max || target.mode !== mode || target.engine !== engine || target.version !== version) {
    errors.push('入口版本、实际引擎或编辑主体数不匹配');
  }
  if (typeof prompt !== 'string' || !prompt.trim() || /--/.test(prompt) || hasPermutationSyntax(prompt)) errors.push('正文或任务数无效');
  if (!target.ratios.includes(ratio) || !/^[1-9]\d*:[1-9]\d*$/.test(ratio)) errors.push('画幅未声明');
  if ('sref' in request && (styles || typeof sref !== 'string' || !/^\d+$/.test(sref))) errors.push('风格图与数字码冲突或格式错误');
  for (const [key, value, active] of [['iw',iw,images.some(i => i?.role === 'inspiration')], ['sw',sw,styles || !!sref]]) {
    const range = rules.ranges['--' + key];
    if (active !== (key in request) || (active && (!Number.isFinite(value) || value < range.min || value > range.max))) errors.push(key + ' 与参考不匹配');
  }
  if (target.slots.length !== images.length || bindings.length !== images.length) errors.push('附件数量不匹配');
  images.forEach((item, i) => {
    const ref = bindings[i];
    if (!item || !ref || item.slot !== i || ref.slot !== i || !Number.isSafeInteger(item.image) || item.image < 1
      || !['edit','style','inspiration'].includes(item.role) || target.slots[i] !== item.role
      || Object.keys(item).some(k => !['slot','role','image','share'].includes(k))
      || item.role !== ref.role || item.image !== ref.image || item.share !== ref.share) errors.push('图槽 ' + i + ' 与声明不符');
    if (item && 'share' in Object(item) && (!target.shares || item.role !== 'style' || !Number.isFinite(item.share) || item.share <= 0)) {
      errors.push('图槽 ' + i + ' 无法表达份额');
    }
  });
  return errors;
}
