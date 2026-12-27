#!/usr/bin/env node
import { fileURLToPath } from 'node:url';
import { extractMjRules, extractParamsFromPrompt, ROOT_DIR } from './lib/common.mjs';
import { selectWebStyle } from './lib/web-style.mjs';
import { preflightPrompt, resolveVersionKey, tokenizeParams } from './preflight.mjs';

const aliases = new Map([
  ['--aspect', '--ar'], ['--version', '--v'], ['--stylize', '--s'], ['--quality', '--q'],
  ['--chaos', '--c'], ['--weird', '--w'], ['--profile', '--p'], ['--repeat', '--r'],
]);

function parseOptions(args, web) {
  const refs = Object.fromEntries(Object.keys(web.references).map((key) => [key, []]));
  const single = new Set(['prompt', 'version', 'ratio', 'card', 'kit', 'use', 'iw', 'sw', 'ow', 'cw']);
  const options = { refs };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--json') continue;
    const key = arg.slice(2);
    if (!arg.startsWith('--') || !(single.has(key) || Object.hasOwn(refs, key) || key === 'moodboard')) {
      throw new Error('未知选项：' + arg);
    }
    if (Object.hasOwn(options, key)) throw new Error('重复选项：' + arg);
    if (key === 'moodboard') {
      options.moodboard = true;
      continue;
    }
    const value = args[++i]?.trim();
    if (!value || /^--[\w-]+$/.test(value)) throw new Error(arg + ' 缺少取值');
    if (single.has(key)) {
      options[key] = value;
      continue;
    }
    const match = /^([1-9]\d*)(?::(\d+(?:\.\d+)?|\.\d+))?$/.exec(value);
    if (!match || !Number.isSafeInteger(Number(match[1]))) throw new Error(arg + ' 请用从 1 开始的附件序号');
    const image = Number(match[1]);
    if (refs[key].some((item) => item.image === image)) throw new Error(arg + ' 重复引用同一张图');
    const item = { image };
    if (match[2] != null) {
      if (key !== 'style') throw new Error('只有风格图支持单项混合比例，其他参考图按组设置');
      item.share = positiveShare(match[2]);
    }
    refs[key].push(item);
  }
  return options;
}

function positiveShare(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) throw new Error('风格混合比例必须为正数');
  return n;
}

function resolveModel(input, tokens, rules) {
  const versions = tokens.filter(({ flag }) => ['--v', '--version', '--niji'].includes(flag));
  if (versions.length > 1) throw new Error('只允许一个版本参数');
  const requested = input?.toLowerCase().replace(/^v(?=\d)/, '').replace(/^niji\s+/, 'niji');
  const embedded = resolveVersionKey(versions, rules);
  let fromPrompt;
  if (versions.length) {
    const { flag, values } = versions[0];
    if (values.length !== 1 || !/^\d+(?:\.\d+)?$/.test(values[0])) throw new Error('提示词中的版本格式错误');
    fromPrompt = embedded.key ?? ((flag === '--niji' ? 'niji' : '') + values[0]);
  }
  const key = requested ?? fromPrompt ?? rules.default_version;
  const spec = rules.channels['mj-web'].versions;
  if (!Object.hasOwn(spec, key)) throw new Error('网页规则尚未收录此版本：' + key);
  if (fromPrompt && fromPrompt !== key) throw new Error('提示词版本与 --version 不一致');
  return key;
}

// 将同一参数的别名统一，杜绝套装和提示词互相覆盖。
function combineParams(tokens, options, style, rules) {
  const params = new Map();
  function add(flag, values, source) {
    const key = aliases.get(flag) || flag;
    if (['--v', '--niji'].includes(key) && source === 'prompt') return;
    if (['--edit', '--oref', '--cref'].includes(key)) {
      throw new Error('网页图片请按附件序号指定用途，不能在正文中写 ' + key);
    }
    if (params.has(key)) {
      if (source !== 'prompt' && params.get(key).join(' ') === values.join(' ')) return;
      throw new Error('参数重复或与套装冲突：' + key);
    }
    params.set(key, values);
  }
  for (const t of tokens) add(t.flag, t.values, 'prompt');
  if (style) {
    for (const t of tokenizeParams([style.sref_flag, style.params].join(' '))) add(t.flag, t.values, 'resource');
    if (style.ar) add('--ar', [style.ar], 'resource');
  }
  if (options.ratio) {
    if (!/^\d+:\d+$/.test(options.ratio)) throw new Error('--ratio 只能填写整数比例，如 3:2');
    add('--ar', [options.ratio], 'option');
  }
  for (const { weight } of Object.values(rules.channels['mj-web'].references)) {
    if (weight && options[weight.slice(2)] != null) add(weight, [options[weight.slice(2)]], 'option');
  }
  return params;
}

function styleMix(items, codes) {
  const mix = [...items];
  const seen = new Set();
  for (const raw of codes) {
    const m = /^(\d+|random)(?:::(\d+(?:\.\d+)?|\.\d+))?$/.exec(raw);
    if (!m || (m[1] === 'random' && m[2])) throw new Error('--sref 只接受数字码或 random，图片请用 --style');
    if (seen.has(m[1])) throw new Error('风格码重复：' + m[1]);
    seen.add(m[1]);
    mix.push({ code: m[1], ...(m[2] ? { share: positiveShare(m[2]) } : {}) });
  }
  if (mix.some((item) => item.share != null)) {
    return mix.map((item) => ({ ...item, share: item.share ?? 1 }));
  }
  return mix;
}

function planReferences(options, params, web, rules, version, body) {
  const model = web.versions[version];
  const isPublic = params.has('--public') && !params.has('--stealth');
  const expected = isPublic ? '本单成图应全部出现' : '本单成图应为零张';
  const checks = [
    '核对本次模型、画幅、速度、Draft 和可见性，检查是否残留上次锁定的图片或风格',
    `出图后逐张读回可见性，在 Organize 按 Published（网页筛选器 Visibility → Public）筛一次，${expected}。发现非预期公开图立即改私密、停止提交并上报`,
  ];
  if (isPublic) {
    checks.push('提示词已显式指定 --public，本单会公开；确认允许公开后再提交');
  }
  const refs = { ...options.refs };
  refs.style = styleMix(refs.style, params.get('--sref') || []);
  const groups = [];
  for (const [key, spec] of Object.entries(web.references)) {
    const items = refs[key];
    const values = params.get(spec.weight);
    if (!items.length) {
      if (values) throw new Error(spec.weight + ' 缺少对应的参考图或风格码');
      continue;
    }
    if (!model.roles.includes(key)) throw new Error(version + ' 未收录此类参考：' + key + '，请核对版本和用途');
    const max = key === 'edit' ? model.edit_max : spec.max_images;
    if (max && items.length > max) throw new Error(key + ' 最多可放 ' + max + ' 张图');
    if (!body && !(key === 'inspiration' && items.length >= spec.blend_min)) {
      throw new Error(key + ' 需要文字正文');
    }
    for (const flag of spec.conflicts || []) {
      if (params.has(flag)) throw new Error(key + ' 与 ' + flag + ' 不能同时使用');
    }
    if (spec.blocked_quality?.includes(params.get('--q')?.[0])) throw new Error('Omni 不兼容此 --q 档位');
    const group = { role: key, menu: spec.menu, control: spec.control, items };
    if (key === 'style' && items.some((item) => item.code)) {
      group.control = items.some((item) => item.image) ? 'Uploads + --sref' : '--sref';
      checks.push('数字码已在提示词中，勿重复添加。只有带 image 编号的项需要在 Styles 里选图');
    }
    if (spec.weight && !(options.moodboard && key === 'style')) {
      const range = rules.ranges[spec.weight];
      const value = values ? Number(values[0]) : range.default;
      const upper = key === 'inspiration' ? model.iw_max ?? range.max : range.max;
      if (values && (values.length !== 1 || !/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(values[0])
        || !Number.isFinite(value) || (range.min != null && value < range.min) || value > upper)) {
        throw new Error(spec.weight + ' 权重无效，' + (range.min_verified === false
          ? '最高为 ' + upper + '，最低值请在网页核对' : '范围为 ' + range.min + '–' + upper));
      }
      group.weight = { flag: spec.weight, value, source: values ? 'prompt' : 'default' };
    }
    if (key === 'omni') checks.push('核对 Omni 仅一张，关闭 Fast、Draft 和会话模式，确认约两倍 GPU 用时');
    if (key === 'edit') checks.push('编辑模型 ' + model.edit_model + '，未指定画幅时以首张编辑图为准');
    if (key === 'style' && items.length > 1 && items.some((item) => item.share != null)) {
      checks.push('在 Styles 左侧按 share 调整相对占比，核对整组强度，不将逐项比例当成 --sw');
    }
    groups.push(group);
  }
  if (!body && !groups.length) throw new Error('需要文字正文或至少两张垫图');
  if (options.moodboard) {
    if (params.has('--sw') || params.has('--sv')) throw new Error('情绪板与 --sw、--sv 不兼容');
    checks.push('核对网页中选中的 Moodboard，勿把普通个性化配置当作情绪板');
  } else if (params.has('--p') && (params.has('--sw') || params.has('--sv'))) {
    checks.push('若 --p 指向情绪板，停止并移除不兼容的 --sw 或 --sv');
  }
  if (params.has('--sv') && !refs.style.length) throw new Error('--sv 缺少风格参考');
  return { groups, checks };
}

function renderPrompt(body, params, version, forWebsite) {
  const parts = [body];
  const appendStealth = !params.has('--public')
    && (!params.has('--stealth') || params.get('--stealth').length === 0);
  for (const [flag, values] of params) {
    if (flag === '--stealth' && appendStealth) continue;
    const args = forWebsite && flag === '--sref' ? values.map((v) => v.split('::')[0]) : values;
    parts.push(flag, ...args);
  }
  parts.push(version.startsWith('niji') ? '--niji ' + version.slice(4) : '--v ' + version);
  if (appendStealth) parts.push('--stealth');
  return parts.filter(Boolean).join(' ');
}

export function buildWebRecipe(args, { rootDir = ROOT_DIR, rules = extractMjRules() } = {}) {
  const web = rules.channels['mj-web'];
  const options = parseOptions(args, web);
  const { body, params: rawParams } = extractParamsFromPrompt(options.prompt);
  const tokens = tokenizeParams(rawParams);
  const version = resolveModel(options.version, tokens, rules);
  const target = 'mj-web-' + version;
  const model = web.versions[version];
  if (options.kit && options.refs.style.length) {
    throw new Error('套装已锁定风格组合，不能叠加 --style 风格图');
  }
  if (model.legacy && (options.card || options.kit || options.use)) {
    throw new Error('旧版尚无完整的卡片和套装预检规则');
  }
  const webEdit = options.refs.edit.length > 0;
  const style = model.legacy ? null : selectWebStyle({ ...options, target, edit: webEdit, rootDir, rules });
  const params = combineParams(tokens, options, style, rules);
  const assembled = renderPrompt(body, params, version, false);
  const hasPath = /(?:^|[\s\p{P}\p{S}])(?:[a-z]:[\\/]|\\\\|\/|~\/|\.\.?\/)\S/iu;
  const hasMedia = /[a-z][\w+.-]*:\/\/|data:image\/|\S+\.(?:png|webp|gif|jpe?g)(?![a-z0-9])/i;
  if (hasPath.test(assembled) || hasMedia.test(assembled)) {
    throw new Error('图片请通过网页菜单按编号添加，不要把网址、媒体标识或路径写入提示词');
  }
  const { groups, checks } = planReferences(options, params, web, rules, version, body);
  const base = {
    schema_version: 1, channel: 'mj-web', target, version, references: groups, checks,
    card: style?.card ?? null, kit: style?.kit?.kit ?? null,
  };
  if (model.legacy) {
    return {
      ...base, ok: false, prompt: null,
      errors: ['旧版仅提供选图指引，--cw 默认与最高值为 100，下限与角色图张数请核对网页。未通过完整预检，不代点。'],
    };
  }
  // 套装以带权风格码校验。网页上用滑杆表达占比，粘贴文本只保留数字码。
  const preflight = preflightPrompt(assembled, {
    submit: true, rules, rootDir, kit: options.kit, use: options.use, webEdit,
  });
  if (!preflight.ok || preflight.mode !== 'image') {
    return { ...base, ok: false, prompt: null, preflight,
      errors: preflight.mode === 'image' ? preflight.errors : ['网页视频请走 --video 预检'] };
  }
  const draft = params.has('--draft');
  const counts = rules.submit_mode.images_per_job;
  const count = draft ? counts['draft_v' + version.split('.')[0]] : counts.default;
  if (count == null) throw new Error('该版本的 Draft 张数尚未核实');
  const ratio = params.get('--ar')?.[0] ?? (options.refs.edit.length ? 'first-edit-image' : 'website');
  return {
    ...base, ok: true, prompt: renderPrompt(body, params, version, true),
    settings: { ratio, draft, images_per_job: count, edit_model: options.refs.edit.length ? model.edit_model : null },
    preflight,
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    const result = buildWebRecipe(process.argv.slice(2));
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) process.exitCode = 1;
  } catch (error) {
    console.log(JSON.stringify({ schema_version: 1, channel: 'mj-web', ok: false, prompt: null, errors: [error.message] }));
    process.exitCode = 1;
  }
}
