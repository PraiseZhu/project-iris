#!/usr/bin/env node
import { fileURLToPath } from 'node:url';
import { SPEC_OVERVIEW_PATH, extractMjRules } from './lib/common.mjs';

function tokenizeParams(paramSegment) {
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

function resolveVersionKey(tokens, rules) {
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

function checkValueAgainstSpec(flag, values, spec, { isHd = false, verSpec = null } = {}) {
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
      ? verSpec.tile_directions
      : (spec.values || []);
    if (allowedValues.length === 0) {
      errs.push(`${verSpec?.label || '当前版本'} 仅支持无参数值的 ${flag}（不支持方向值「${valStr}」，单向 --tile x/y 为 V9 专属）`);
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
    warnings.push('代点提示：--draft 下 V7 出 4 张、V8.1/V8.2 一次出 24 张、V9 Draft 张数待核实，代点前务必核对网页 Draft 开关与模型设置并确认符合用户要求张数');
  }
}

export function preflightPrompt(
  prompt,
  { video = false, submit = false, rules = null, specPath = SPEC_OVERVIEW_PATH } = {},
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
    return {
      ok: errors.length === 0,
      mode: 'video',
      submit,
      version: r.video?.model_version || 'video-v1',
      errors,
      warnings,
      suggestions: [...new Set(suggestions)],
    };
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
    };
  }

  const verSpec = r.versions?.[ver.key];
  const isV9 = ver.key === r.default_version;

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
    const spec = r.ranges?.[t.flag];
    for (const e of checkValueAgainstSpec(t.flag, t.values, spec, { isHd, verSpec })) {
      errors.push(e);
    }
  }

  if (flagSet.has('--sref') && !body) {
    warnings.push('使用 --sref 时官方建议同时提供文本提示词正文');
  }

  for (const c of r.conflicts || []) {
    const groups = c.aliases || c.params.map((p) => [p]);
    const matched = groups.every((g) => g.some((alias) => flagSet.has(alias)));
    if (matched) {
      if (c.severity === 'error') errors.push(c.reason);
      else warnings.push(c.reason);
    }
  }

  return {
    ok: errors.length === 0,
    mode: 'image',
    submit,
    version: verSpec?.label || ver.key,
    errors,
    warnings,
    suggestions: [...new Set(suggestions)],
  };
}

function main() {
  const args = process.argv.slice(2);
  let video = false;
  let submit = false;
  let json = false;
  const parts = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--video-mode') video = true;
    else if (args[i] === '--submit' || args[i] === '--agent-submit') submit = true;
    else if (args[i] === '--json') json = true;
    else if (args[i] === '--video' && parts.length === 0) video = true;
    else parts.push(args[i]);
  }
  const prompt = parts.join(' ').trim();
  const result = preflightPrompt(prompt, { video, submit });
  if (json) {
    console.log(JSON.stringify(result, null, 2));
  } else if (result.ok) {
    console.log(`[preflight] 通过（模式=${result.mode}${result.submit ? '/代点' : ''}，版本=${result.version}）`);
    for (const w of result.warnings) console.log(`  ⚠ 提示：${w}`);
  } else {
    console.error(`[preflight] 未通过（模式=${result.mode}${result.submit ? '/代点' : ''}，版本=${result.version}）：`);
    for (const e of result.errors) console.error(`  ✗ ${e}`);
    for (const w of result.warnings) console.error(`  ⚠ ${w}`);
    for (const s of result.suggestions) console.error(`  → 建议：${s}`);
  }
  process.exit(result.ok ? 0 : 1);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main();
}
