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

function resolveVersionKey(tokens, rules) {
  const nijiTok = tokens.find((t) => t.flag === '--niji');
  const vTok = tokens.find((t) => t.flag === '--v' || t.flag === '--version');
  if (nijiTok) {
    const val = (nijiTok.values[0] || '').trim();
    const key = `niji${val}`;
    if (rules.versions[key]) return { key, explicit: true };
    return { key: 'niji8', explicit: true, rawVersion: `niji ${val}` };
  }
  if (vTok) {
    const val = (vTok.values[0] || '').trim();
    if (rules.versions[val]) return { key: val, explicit: true };
    return { key: val || rules.default_version, explicit: true, rawVersion: val };
  }
  return { key: rules.default_version, explicit: false };
}

function checkValueAgainstSpec(flag, values, spec, isHd) {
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
    if (values.length > 1 || !spec.values.includes(values[0].toLowerCase())) {
      errs.push(`参数 ${flag} 可选值仅限 ${spec.values.join(' / ')}（或不带值），收到「${valStr}」`);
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

export function preflightPrompt(prompt, { video = false, rules = null, specPath = SPEC_OVERVIEW_PATH } = {}) {
  const r = rules || extractMjRules(specPath);
  const raw = String(prompt || '').trim();
  const errors = [];
  const warnings = [];
  const suggestions = [];

  if (!raw) {
    return {
      ok: false,
      mode: video ? 'video' : 'image',
      version: video ? r.video.model_version : r.default_version,
      errors: ['提示词为空'],
      warnings,
      suggestions,
    };
  }

  // Missing space before --
  const glued = raw.match(/[^\s]--[a-zA-Z]+/g);
  if (glued) {
    errors.push(`参数前缺少空格：${glued.join(', ')}`);
    suggestions.push('在参数 -- 前补一个空格');
  }

  // Split body and parameter tail
  const firstFlagIdx = raw.search(/(?:^|\s)--[a-zA-Z]/);
  const body = firstFlagIdx >= 0 ? raw.slice(0, firstFlagIdx).trim() : raw;
  const paramSegment = firstFlagIdx >= 0 ? raw.slice(firstFlagIdx).trim() : '';
  const tokens = paramSegment ? tokenizeParams(paramSegment) : [];
  const flagSet = new Set(tokens.map((t) => t.flag).filter(Boolean));

  // Trailing punctuation attached to flag tokens (except --no)
  for (const t of tokens) {
    if (!t.flag) continue;
    if (/[,.;!?]$/.test(t.flag)) {
      errors.push(`参数名包含非法标点：${t.rawFlag}`);
    }
    if (t.flag !== '--no' && t.flag !== '--sref' && t.flag !== '--end') {
      for (const v of t.values) {
        if (/[,.;!?]$/.test(v)) {
          errors.push(`参数 ${t.flag} 取值尾部包含标点「${v}」`);
          suggestions.push(`去掉 ${t.flag} 参数值末尾标点`);
        }
      }
    }
  }

  const videoWhitelist = new Set(r.video?.whitelist || []);
  const inferredVideo = video || tokens.some((t) => ['--video', '--motion', '--loop', '--end', '--bs'].includes(t.flag));

  if (inferredVideo) {
    for (const t of tokens) {
      if (!t.flag) continue;
      if (!videoWhitelist.has(t.flag)) {
        errors.push(`视频模式仅允许白名单参数 [${[...videoWhitelist].join(', ')}]，不允许 ${t.flag}`);
        suggestions.push(`移除视频不支持的参数 ${t.flag}`);
        continue;
      }
      const vSpec = r.video?.ranges?.[t.flag];
      for (const e of checkValueAgainstSpec(t.flag, t.values, vSpec, false)) {
        errors.push(e);
      }
    }
    // Check conflicts applicable in video mode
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
      version: r.video?.model_version || 'video-v1',
      errors,
      warnings,
      suggestions: [...new Set(suggestions)],
    };
  }

  // Image mode
  const ver = resolveVersionKey(tokens, r);
  const verSpec = r.versions?.[ver.key] || r.versions?.[r.default_version];
  const isV9 = ver.key === '9';

  // Check :: multi-prompt weights
  const bodyWithoutUrls = body.replace(/https?:\/\/\S+/gi, '');
  if (/(?:^|\s|\w)::-?\d*/.test(bodyWithoutUrls)) {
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
    for (const e of checkValueAgainstSpec(t.flag, t.values, spec, isHd)) {
      errors.push(e);
    }
  }

  // --sref requires non-empty text prompt body
  if (flagSet.has('--sref') && !body) {
    warnings.push('使用 --sref 时官方建议同时提供文本提示词正文');
  }

  // Conflict rules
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
    version: verSpec?.label || ver.key,
    errors,
    warnings,
    suggestions: [...new Set(suggestions)],
  };
}

function main() {
  const args = process.argv.slice(2);
  let video = false;
  let json = false;
  const parts = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--video-mode') video = true;
    else if (args[i] === '--json') json = true;
    else if (args[i] === '--video' && parts.length === 0 && i === 0) video = true;
    else parts.push(args[i]);
  }
  const prompt = parts.join(' ').trim();
  const result = preflightPrompt(prompt, { video });
  if (json) {
    console.log(JSON.stringify(result, null, 2));
  } else if (result.ok) {
    console.log(`[preflight] 通过（模式=${result.mode}，版本=${result.version}）`);
    for (const w of result.warnings) console.log(`  ⚠ 提示：${w}`);
  } else {
    console.error(`[preflight] 未通过（模式=${result.mode}，版本=${result.version}）：`);
    for (const e of result.errors) console.error(`  ✗ ${e}`);
    for (const w of result.warnings) console.error(`  ⚠ ${w}`);
    for (const s of result.suggestions) console.error(`  → 建议：${s}`);
  }
  process.exit(result.ok ? 0 : 1);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main();
}
