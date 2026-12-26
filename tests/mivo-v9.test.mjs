import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { preflightForMivo } from '../scripts/preflight.mjs';

function response() {
  const capability = {
    id: 'image.midjourney', schemaVersion: 2, kind: 'generate', mediaType: 'image', outputMediaType: 'image',
    execution: { tool: 'mivo_generate', transport: 'message.create' },
    models: [{ modelType: 'MJ', enabledVersions: ['--v 8.2', '--v 9'] }],
    request: {
      bodyTemplate: {
        modelType: 'MJ', action: 'imagine', messageType: 'image', modelFormat: {v:'9'},
        role: 'cli', title: '生成图片', chatSessionId: 'omit', payload: {images:['omit'], smarted:true},
      },
      parameters: {
        '/payload/imgRatio': { type: 'string', default: '1:1', enum: ['1:1', '21:9'] },
        '/payload/smarted': { type: 'boolean' }, '/payload/prompt': { type:'string' },
        '/modelFormat/v': {type:'string', enum:['9']}, '/modelFormat/sref': {type:'string'},
        '/modelFormat/sw': {type:'string', minimum:0, maximum:1000},
      },
      variants: { '--v 9': { bodyPatch: { modelFormat: { v: '9' } },
        allow: ['/modelFormat/sref', '/modelFormat/sw'], deny: ['/modelFormat/cref'] } },
    },
  };
  return { ok:true, result:{ok:true, operation:'get', capability} };
}

function check(prompt, ability = response()) {
  return preflightForMivo(prompt, {ability, cardsIndex:{}, tips:null});
}

test('formal imagine uses advertised V9, a single numeric style, and a fresh request', () => {
  const raw = response();
  const before = structuredClone(raw);
  const out = check('cloud chamber --sref 1234 --sw 80 --ar 21:9 --v 9', raw);
  assert.equal(out.exitCode, 0, JSON.stringify(out.errors));
  assert.deepEqual(out.mivo_call, {tool:'mivo_generate', args:{
    abilityId:'image.midjourney',
    body: { chatSessionId:'', modelType:'MJ', role:'cli', title:'生成图片',
      action:'imagine', projectName:'', messageType:'image',
      modelFormat:{v:'9', sref:'1234', sw:'80'},
      payload:{prompt:'cloud chamber', images:[], imgRatio:'21:9', smarted:false} },
  }});
  assert.deepEqual(raw, before);
  assert.deepEqual(check('cloud chamber').mivo_call.args.body.modelFormat, {v:'9'});
  assert.equal(check('cloud chamber').mivo_call.args.body.payload.imgRatio, '1:1');
});

test('reject unsupported requests without returning a runnable call', () => {
  for (const arg of ['--v 8.2', '--niji 8','--v 9 --v 9','--ar 480:221','--ar 1:1 --aspect 1:1',
    '--repeat 2', '--video', '--sref random','--sref 11 22','--sref 11 --sref 22',
    '--sref 11 --sw 1001', '--sw 20', '--sref https://example.com/xx', '--cref 123',
    '--ar 21:9 garbage', '--q 2', '{a,b}']) {
    const out = check('cloud chamber ' + arg);
    assert.equal(out.exitCode, 1, arg);
    assert.equal(out.mivo_call, null);
  }
  const unsupported = response();
  unsupported.result.capability.models[0].enabledVersions = ['--v 8.2'];
  assert.equal(check('cloud --v 9', unsupported).exitCode, 1);
});

test('bad, partial or contradictory formal responses cannot fall through to the legacy tool', () => {
  for (const mutate of [
    (c,raw) => {raw.ok=false;}, (c,raw) => {raw.result.ok=false;},
    (c,raw) => {raw.result.operation='list';}, (c,raw) => {raw.result.id='mivo.image.midjourney';},
    c=>{c.execution.tool='aigc_run';}, c=>{c.id='image.other';},
    c=>{c.models[0].modelType='other';}, c=>{c.request.bodyTemplate.action='blend';},
    c=>{c.request.bodyTemplate.modelFormat.v='8.2';}, c=>{c.request.variants={};},
    c=>{delete c.request.parameters['/payload/smarted'];}, c=>{c.request.parameters={};},
  ]) {
    const raw=response();
    mutate(raw.result.capability, raw);
    const out=check('cloud --v 9', raw);
    assert.equal(out.exitCode, 2, String(mutate));
    assert.equal(out.mivo_call, null);
  }
});

test('formal CLI prints the imagine request summary without --json', t => {
  mkdirSync('_tmp', { recursive: true });
  const dir = mkdtempSync('_tmp/mivo-cli-');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = dir + '/ability.json';
  writeFileSync(file, JSON.stringify(response()));
  const run = spawnSync(process.execPath, ['scripts/preflight.mjs', '--target', 'mivo',
    '--ability', file, 'cloud chamber --sref 1234 --ar 21:9'], { encoding: 'utf8', timeout: 300000 });
  assert.equal(run.status, 0, run.stderr);
  assert.doesNotMatch(run.stdout, /undefined/);
  for (const field of ['abilityId: image.midjourney', 'prompt: cloud chamber', 'imgRatio: 21:9',
    'modelFormat: {"v":"9","sref":"1234"}', 'smarted: false']) {
    assert.ok(run.stdout.includes(field), run.stdout);
  }
});

test('padded V9 requires the full variant and version parameter', () => {
  const raw = response();
  raw.result.capability.models[0].enabledVersions = [' --v 9 '];
  assert.equal(check('cloud', raw).exitCode, 0);
  for (const key of ['bodyPatch', 'allow', 'deny', '/modelFormat/v', 'variants']) {
    const malformed = structuredClone(raw);
    const req = malformed.result.capability.request;
    if (key === 'variants') delete req.variants;
    else if (key === '/modelFormat/v') delete req.parameters[key];
    else delete req.variants['--v 9'][key];
    const out = check('cloud --sref 1234', malformed);
    assert.equal(out.exitCode, 2, key);
    assert.equal(out.mivo_call, null);
  }
});

test('implicit formal V9 distinguishes unavailability from invalid versions', () => {
  const raw = response();
  for (const versions of [['--v 8.2'], ['--niji 8']]) {
    raw.result.capability.models[0].enabledVersions = versions;
    const out = check('cloud', raw);
    assert.equal(out.exitCode, 1);
    assert.match(out.errors[0], /正式 Mivo 当前未开放 --v 9/);
    assert.equal(out.mivo_call, null);
  }
  for (const versions of [[], [' '], ['bad', '--v bad']]) {
    raw.result.capability.models[0].enabledVersions = versions;
    const out = check('cloud', raw);
    assert.equal(out.exitCode, 2);
    assert.equal(out.mivo_call, null);
  }
});

test('正式请求按声明核对必填项、枚举和附件，不沿用模板中的资源', async () => {
  const { compileMediaRecipe } = await import('../scripts/lib/media-recipe.mjs');
  const plan = compileMediaRecipe({ prompt:'tram', ability:response(), ratio:'21:9', sref:'42', sw:80 });
  assert.equal(plan.request.tool, 'mivo_generate');
  assert.equal(plan.submitted, false);
  assert.equal(plan.request.args.body.modelFormat.sref, '42');
  for (const mutate of [
    r => r.required = ['/payload/unknown'],
    r => r.parameters['/payload/images'] = { type:'array', minItems:1 },
    r => r.parameters['/payload/smarted'].enum = [true],
    r => r.variants['--v 9'].required = ['/modelFormat/sref'],
    r => r.attachments = { required:true },
  ]) {
    const raw = response();
    mutate(raw.result.capability.request);
    assert.equal(check('tram', raw).mivo_call, null);
  }
});

test('按最终请求核对顶层必填项和枚举，未声明的模板值不会被带入', () => {
  const raw = response();
  const request = raw.result.capability.request;
  request.required = ['/action', '/modelType', '/payload/prompt'];
  request.parameters['/action'] = { type: 'string', required: true, enum: ['imagine'] };
  assert.equal(check('tram', raw).ok, true);
  request.required = [];
  request.parameters['/action'] = { type: 'string', enum: ['blend'] };
  assert.equal(check('tram', raw).mivo_call, null);
});

test('V9 禁止项匹配最终请求，包括未在参数表列出的固定字段和空数组', async () => {
  const { compileMediaRecipe } = await import('../scripts/lib/media-recipe.mjs');
  for (const path of ['/action', '/chatSessionId', '/payload', '/payload/images', '/payload/prompt', '/modelFormat/v']) {
    const ability = response();
    ability.result.capability.request.variants['--v 9'].deny = [path];
    const report = check('tram --v 9', ability);
    assert.equal(report.ok, false, path);
    assert.equal(report.mivo_call, null);
    const plan = compileMediaRecipe({ prompt: 'tram', ratio: '1:1', ability });
    assert.equal(plan.ok, false, path);
    assert.equal(plan.request, null);
    assert.equal(plan.web.ok, true);
  }
});

test('图片字段兼容 string[] 与 limitsByMode.imagine.min，非法类型或下限大于 0 仍拒收', async () => {
  const { compileMediaRecipe } = await import('../scripts/lib/media-recipe.mjs');
  const realImagesSchema = {
    type: 'string[]',
    default: [],
    maxItems: 5,
    limitsByMode: {
      blend: { min: 2, max: 5 },
      edit: { min: 1, max: 4 },
      imagine: { min: 0, max: 1 },
    },
  };

  // SC1: string[] + limitsByMode.imagine.min=0 passes with empty images array
  const raw = response();
  raw.result.capability.request.parameters['/payload/images'] = structuredClone(realImagesSchema);
  const out = check('cloud chamber --sref 1234 --sw 80 --v 9', raw);
  assert.equal(out.exitCode, 0, JSON.stringify(out.errors));
  assert.deepEqual(out.mivo_call.args.body.payload.images, []);

  // SC3: compileMediaRecipe succeeds with the same real-world /payload/images schema
  const plan = compileMediaRecipe({ prompt: 'cloud chamber', sref: '1234', sw: 80, version: '9', ability: raw });
  assert.equal(plan.ok, true, JSON.stringify(plan.differences));
  assert.equal(plan.submitted, false);
  assert.equal(plan.request.tool, 'mivo_generate');
  assert.deepEqual(plan.request.args.body.payload.images, []);

  // Additional passing cases: array/string[] with minItems 0 or omitted, and limitsByMode.imagine.min=0 overriding minItems=1
  for (const schema of [
    { type: 'array', minItems: 0 },
    { type: 'array' },
    { type: 'string[]' },
    { type: 'string[]', minItems: 1, limitsByMode: { imagine: { min: 0, max: 1 } } },
  ]) {
    const okRaw = response();
    okRaw.result.capability.request.parameters['/payload/images'] = schema;
    const okOut = check('cloud chamber --v 9', okRaw);
    assert.equal(okOut.exitCode, 0, JSON.stringify({ schema, errors: okOut.errors }));
    assert.deepEqual(okOut.mivo_call.args.body.payload.images, []);
  }

  // SC2 + edge cases: imagine.min=1, minItems:1, type:'string', fallback minItems:1, non-numeric/negative min all rejected
  for (const schema of [
    { type: 'string[]', limitsByMode: { imagine: { min: 1, max: 1 } } },
    { type: 'array', minItems: 1 },
    { type: 'string' },
    { type: 'string[]', minItems: 1, limitsByMode: { blend: { min: 2, max: 5 } } },
    { type: 'string[]', limitsByMode: { imagine: { min: '1' } } },
    { type: 'string[]', limitsByMode: { imagine: { min: -1 } } },
  ]) {
    const badRaw = response();
    badRaw.result.capability.request.parameters['/payload/images'] = schema;
    const badOut = check('cloud chamber --sref 1234 --sw 80 --v 9', badRaw);
    assert.equal(badOut.exitCode, 1, JSON.stringify(schema));
    assert.equal(badOut.mivo_call, null, JSON.stringify(schema));
    assert.ok(badOut.errors.includes('文生图不满足附件要求'), JSON.stringify({ schema, errors: badOut.errors }));
  }
});
