import { buildWebRecipe } from '../web-recipe.mjs';
import { preflightForMivo, checkMediaTarget } from '../preflight.mjs';
import { extractMjRules } from './common.mjs';

const record = x => x && typeof x === 'object' && !Array.isArray(x);
const only = (obj, keys) => record(obj) && Object.keys(obj).every(k => keys.includes(k));

export function compileMediaRecipe(input) {
  const result = { schema: 'media-recipe/v1', submitted: false, ok: false, manual: true,
    bindings: [], settings: null, differences: [], web: null, request: null };
  const stop = reason => ({ ...result, differences: [reason] });
  if (!only(input, ['prompt','version','ratio','images','iw','sw','sref','ability','target','moodboard','draft'])) {
    return stop('未知配方字段');
  }
  const rules = extractMjRules();
  const { prompt, version = rules.default_version, images = [], ratio, iw, sw, sref, ability, target } = input;
  if (typeof prompt !== 'string' || !prompt.trim() || /--/.test(prompt)) return stop('正文须为纯描述，参数单独指定');
  if (!Array.isArray(images) || !Object.hasOwn(rules.media_recipe.versions, version) || typeof version !== 'string'
    || (ratio !== undefined && typeof ratio !== 'string')
    || [iw,sw].some(v => v !== undefined && !Number.isFinite(v))
    || [input.moodboard,input.draft].some(v => v !== undefined && typeof v !== 'boolean')
    || (sref !== undefined && (typeof sref !== 'string' || !/^\d+$/.test(sref)))) return stop('版本、图片或参数格式不符');
  const args = ['--version', version, '--prompt', [prompt, sref && '--sref ' + sref, input.draft && '--draft'].filter(Boolean).join(' ')];
  if (input.moodboard) args.push('--moodboard');
  for (const [key, value] of Object.entries({ ratio, iw, sw })) {
    if (value !== undefined) args.push('--' + key, String(value));
  }
  for (const item of images) {
    if (!only(item, ['image','role','share']) || !Number.isSafeInteger(item.image) || item.image < 1
      || !['edit','inspiration','style'].includes(item.role)
      || ('share' in item && (item.role !== 'style' || !Number.isFinite(item.share) || item.share <= 0))) {
      return stop('图号、角色或份额无效');
    }
    args.push('--' + item.role, String(item.image) + (item.share ? ':' + item.share : ''));
  }
  let web;
  try {
    web = buildWebRecipe(args, { rules });
  } catch (error) {
    return stop(error.message);
  }
  result.web = web;
  if (!web.ok) return stop(web.errors.join('；'));
  const groups = new Map(web.references.map(group => [group.role, group]));
  const bindings = images.map(({ image, role }, slot) => ({
    slot, role, ...groups.get(role).items.find(item => item.image === image),
  }));
  result.bindings = bindings;
  const mode = groups.has('edit') ? 'edit' : 'imagine';
  const settings = { mode, version, engine: web.settings.edit_model ?? version, ratio: web.settings.ratio };
  result.settings = settings;
  for (const { weight } of groups.values()) if (weight) settings[weight.flag.slice(2)] = weight.value;
  if (sref) settings.sref = sref;
  if (input.draft || input.moodboard) return stop('网页 Draft 或 Moodboard 无对应设置');
  if (sref && images.some(i => i.role === 'style')) return stop('目标不允许数字风格码与风格图混用');
  if (target !== undefined) {
    if (ability !== undefined) return stop('合成契约不能覆盖正式能力');
    const request = { prompt: prompt.trim(), ...settings, images: bindings.map(item => ({ ...item })) };
    result.differences = checkMediaTarget(target, request, bindings, rules);
    if (!result.differences.length) Object.assign(result, { ok: true, request, simulation: true });
    return result;
  }
  if (bindings.length) {
    result.differences = bindings.map(b => '正式文生图缺少图 ' + b.image + ' 的 ' + b.role + ' 槽位'
      + (b.share ? '，份额 ' + b.share : ''));
    for (const key of ['iw','sw']) if (key in settings) result.differences.push('无法绑定 ' + key + '=' + settings[key]);
    return result;
  }
  if (!ability?.result?.capability) return stop('缺少正式 get 能力详情');
  const mivoPrompt = [
    prompt.trim(),
    sref && '--sref ' + sref,
    sw !== undefined && '--sw ' + sw,
    ratio && '--ar ' + ratio,
    version.startsWith('niji') ? '--niji ' + version.slice(4) : '--v ' + version,
  ].filter(Boolean).join(' ');
  const report = preflightForMivo(mivoPrompt, { ability });
  if (!report.ok || report.mivo_call?.tool !== 'mivo_generate') return stop(report.errors.join('；') || '旧协议');
  settings.ratio = report.mivo_call.args.body.payload.imgRatio;
  return { ...result, ok: true, manual: false, request: report.mivo_call };
}
