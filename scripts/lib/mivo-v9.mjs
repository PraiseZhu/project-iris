// The formal plugin returns a server capability, not the legacy aigc_run schema.
// Pin the operation and generate a fresh request. Never forward host/session or
// resource values from an input file.
export const FORMAL_ID = 'image.midjourney';

const strings = a => Array.isArray(a) && a.every(v => typeof v === 'string');

export function validateFormalEnvelope(raw) {
  if (!raw?.result || typeof raw.result !== 'object') return '缺少正式能力详情';
  const r = raw.result;
  const c = r.capability;
  const req = c?.request;
  const template = req?.bodyTemplate;
  const params = req?.parameters;
  if (raw.ok !== true || r.ok !== true || r.operation !== 'get' || 'schema' in r || 'id' in r || 'schema' in raw || 'id' in raw ||
      c?.id !== FORMAL_ID || c.schemaVersion !== 2 || c.kind !== 'generate' ||
      c.mediaType !== 'image' || c.outputMediaType !== 'image' ||
      c.execution?.tool !== 'mivo_generate' || c.execution.transport !== 'message.create' ||
      !Array.isArray(c.models) || c.models.length !== 1 || c.models[0]?.modelType !== 'MJ' || !strings(c.models[0].enabledVersions)) {
    return '正式能力需来自成功的 Midjourney 图片生成详情查询';
  }
  if (template?.modelType !== 'MJ' || template.action !== 'imagine' ||
      template.messageType !== 'image' || template.role !== 'cli' ||
      typeof template.title !== 'string' || !template.title.trim() || template.modelFormat?.v !== '9' ||
      template.modelFormat.niji != null || params?.['/payload/smarted']?.type !== 'boolean' ||
      params['/payload/prompt']?.type !== 'string' ||
      params['/payload/imgRatio']?.type !== 'string' ||
      !strings(params['/payload/imgRatio']?.enum) ||
      !params['/payload/imgRatio'].enum.includes(params['/payload/imgRatio'].default)) {
    return '正式能力缺少可核对的 V9 imagine 模板或画幅、提示词、改写参数';
  }
  const v = req.variants?.['--v 9'];
  if (c.models[0].enabledVersions.some(version => version.trim() === '--v 9') &&
      (v?.bodyPatch?.modelFormat?.v !== '9' || !strings(v.allow) || !strings(v.deny) ||
       !strings(params['/modelFormat/v']?.enum) || !params['/modelFormat/v'].enum.includes('9'))) {
    return '正式能力的 V9 版本参数或允许、禁止列表缺失';
  }
  return null;
}

export function buildFormalCall({ ability, body, ratio, tokens, errors }) {
  const request = ability.request;
  const variant = request.variants['--v 9'];
  const modelFormat = { v: '9' };
  const mapped = new Map([['--sref', 'sref'], ['--sw', 'sw']]);
  const seen = new Set();
  for (const t of tokens) {
    const flag = t.flag;
    const key = mapped.get(flag);
    const part = '/modelFormat/' + key;
    const value = t.values?.[0];
    if (['--v', '--version', '--ar', '--aspect'].includes(flag)) {
      const label = ['--v', '--version'].includes(flag) ? '版本' : '画幅';
      if (seen.has(label) || t.values.length !== 1) errors.push(label + ' 只允许指定一次且只能有一个值');
      seen.add(label);
      continue;
    }
    if (!key || !variant.allow.includes(part) || variant.deny.includes(part) ||
        request.parameters[part]?.type !== 'string') {
      errors.push('正式 V9 文生图入口不支持参数 ' + t.rawFlag);
      continue;
    }
    if (key in modelFormat || t.values.length !== 1 || !/^\d+$/.test(value)) {
      errors.push(flag + ' 需要单个数字值，且不能重复');
      continue;
    }
    if (key === 'sw') {
      const param = request.parameters[part];
      const weight = Number(value);
      if (!Number.isSafeInteger(weight) || weight < (param.minimum ?? 0) || weight > (param.maximum ?? 1000)) {
        errors.push('--sw 超出允许范围');
        continue;
      }
    }
    modelFormat[key] = value;
  }
  if (modelFormat.sw && !modelFormat.sref) errors.push('--sw 需要 --sref 数字风格码');
  if (!body || /:\/\//.test(body)) errors.push('正式 V9 入口需要纯文字描述，不接收媒体链接');
  const requestBody = {
    chatSessionId: '', modelType: 'MJ', role: 'cli', title: request.bodyTemplate.title,
    action: 'imagine', projectName: '', messageType: 'image', modelFormat,
    payload: { prompt: body, images: [], imgRatio: ratio, smarted: false },
  };
  const values = new Map();
  for (const [name, value] of Object.entries(requestBody)) {
    values.set('/' + name, value);
    if (name === 'payload' || name === 'modelFormat') {
      for (const [key, field] of Object.entries(value)) values.set('/' + name + '/' + key, field);
    }
  }
  for (const spec of [request, variant]) {
    if ('required' in spec && !strings(spec.required)) errors.push('必填字段声明错误');
    else for (const path of spec.required ?? []) if (!values.has(path)) errors.push('未满足目标必填字段');
  }
  for (const path of variant.deny) {
    if (values.has(path)) errors.push('目标禁止请求字段 ' + path);
  }
  for (const [path, param] of Object.entries(request.parameters)) {
    if (param?.required && !values.has(path)) errors.push('缺少必填参数');
    if (!values.has(path)) continue;
    if (param?.enum && (!Array.isArray(param.enum) || !param.enum.includes(values.get(path)))) {
      errors.push('目标不允许请求值 ' + path);
    }
    if (path === '/payload/images') {
      const minImages = param?.limitsByMode?.imagine?.min ?? param?.minItems ?? 0;
      if ((param?.type !== 'array' && param?.type !== 'string[]') || !Number.isFinite(minImages) || minImages < 0 || minImages > 0) {
        errors.push('文生图不满足附件要求');
      }
    }
  }
  if (request.attachments != null || variant.attachments != null) errors.push('附件契约未经适配');
  if (errors.length) return null;
  return {
    tool: 'mivo_generate',
    args: { abilityId: FORMAL_ID, body: requestBody },
  };
}
