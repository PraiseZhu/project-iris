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
