import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { compileMediaRecipe as compile } from '../scripts/lib/media-recipe.mjs';
import { checkMediaTarget } from '../scripts/preflight.mjs';
import { createInboxEntry } from '../scripts/intake.mjs';
import { queryKitRecipe } from '../scripts/kits.mjs';
import { queryResources } from '../scripts/query.mjs';
import { sharedEvidence } from '../scripts/lib/media-recipe-source.mjs';

const fixture = file => JSON.parse(readFileSync(new URL('./fixtures/' + file, import.meta.url)));
const target = fixture('media-recipe/edit.json');
const intent = { prompt: 'tram', ratio: '3:4', target, iw: 1.5, sw: 180,
  images: [{ image: 4, role: 'edit' }, { image: 1, role: 'inspiration' },
    { image: 3, role: 'style', share: 2 }, { image: 2, role: 'style', share: 1 }] };

test('SC1 底图计入四张编辑主体，逐槽匹配入口和实际引擎', () => {
  for (const [count, style] of [[0,true],[4,false],[3,true],[4,true],[5,false]]) {
    const slots = count ? Array(count).fill('edit') : ['inspiration'];
    if (style) slots.push('style');
    const images = slots.map((role,i) => ({ role, image: i+1 }));
    const spec = { ...target, slots, ...(!count && { mode: 'imagine', engine: '9' }) };
    const run = change => compile({ prompt: 'tram', ratio: '3:4', images, target: { ...spec, ...change } });
    assert.equal(run({}).ok, count <= 4, JSON.stringify(run({}).differences));
    assert.equal(run({ slots: slots.slice(1) }).ok, false);
    assert.equal(run({ engine: count ? '9' : '8.2' }).ok, false);
  }
});

test('SC2 网页按组保留份额与权重，无法表达时逐项交代', () => {
  const plan = compile(intent);
  assert.equal(plan.ok, true);
  const { request, bindings, web } = JSON.parse(JSON.stringify(plan));
  assert.deepEqual(request.images.map(({ slot, ...item }) => item), intent.images);
  assert.deepEqual(web.references.find(g => g.role === 'style').items, [{image:3,share:2},{image:2,share:1}]);
  assert.deepEqual([request.iw, request.sw], [1.5,180]);
  assert.deepEqual(checkMediaTarget(target, request, bindings), []);
  const blocked = compile({ ...intent, target: undefined });
  assert.equal(blocked.request, null);
  assert.equal(blocked.submitted, false);
  assert.equal(blocked.manual, true);
  assert.deepEqual(blocked.web, web);
  assert.equal(blocked.differences.length, 6);
  assert.equal(compile({ ...intent, target: { ...target, shares:false } }).differences.length, 2);
});

test('SC3 对独立序列化后的请求重新验证，拒绝偷换图槽、开关、重复任务与混合来源', () => {
  const { request, bindings } = compile(intent);
  for (const change of [{ images: [] }, { images: [...bindings].reverse() }, { engine: '9' },
    { images: bindings.map(b => ({ ...b, image: 8 })) }, { ratio:'1:1' }, { draft:true }, { sref:'42' },
    { prompt:'boat --r 2' }, { prompt:'{one,two}' }, { prompt:'boat --ar 1:1' }, { sw:NaN }]) {
    assert.ok(checkMediaTarget(target, { ...request, ...change }, bindings).length);
  }
  const { iw, ...missing } = request;
  assert.ok(checkMediaTarget(target, missing, bindings).length);
  for (const change of [{ slots: null }, { fields: [] }, { required: [...target.required, 'sref'] }]) {
    assert.equal(compile({ ...intent, target:{ ...target,...change } }).ok, false);
  }
  for (const change of [{ draft:true }, { moodboard:true }, { repeat:2 }, { prompt:'boat --v 9' },
    { prompt:'boat --repeat 2' }, { sref:'42' }, { ability:{} }, { version:'8.2' }]) {
    assert.equal(compile({ ...intent,...change }).request, null);
  }
  assert.equal(compile({ prompt:'tram', ability:{ id:'legacy', models:[] } }).ok, false);
});

test('SC3 调整请求图号和份额时不应同时改写原始绑定', () => {
  const { request, bindings } = compile(intent);
  request.images[1].image = 55;
  request.images[2].share = 9;
  assert.equal(bindings[1].image, 1);
  assert.equal(bindings[2].share, 2);
  assert.equal(checkMediaTarget(target, request, bindings).length, 2);
});

test('SC4 来源核对在写盘前完成，分享按白名单，卡和套装证据都按通道隔离', t => {
  mkdirSync('_tmp', { recursive:true });
  const rootDir = mkdtempSync('_tmp/media-');
  t.after(() => rmSync(rootDir, { recursive:true, force:true }));
  const native = { prompt:'tram', channel:'mivo', engine:'8.2', confirmed:true, sourceKind:'native',
    mivoTask:'11111111-2222-3333-4444-555555555555' };
  for (const change of [{ confirmed:false }, { sourceKind:'composite' }, { mivoTask:null }, { channel:'mj-web' }]) {
    assert.throws(() => createInboxEntry({ ...native,...change }, { rootDir }));
    assert.equal(existsSync(rootDir + '/inbox'), false);
  }
  const { entry } = createInboxEntry(native, { rootDir });
  const evidence = sharedEvidence({ ...entry, note:'file:///private/test', kit:'demo-editorial', card_id:'tram' });
  assert.deepEqual(Object.keys(evidence).sort(), ['card_id','channel','confirmed','engine_version','kit','source_kind']);
  for (const dir of ['mine','cards','kits']) mkdirSync(rootDir + '/data/' + dir, { recursive:true });
  const kit = fixture('kits/demo-editorial.json');
  kit.channels['mj-web-8.2'] = kit.channels['mivo-8.2'];
  for (const item of kit.channels['mivo-8.2'].sref) delete item.card_id;
  writeFileSync(rootDir + '/data/kits/demo-editorial.json', JSON.stringify(kit));
  writeFileSync(rootDir + '/data/mine/test.jsonl', JSON.stringify({ ...evidence, id:'mine-example' }));
  writeFileSync(rootDir + '/data/cards/test.jsonl', JSON.stringify({ id:'tram', title:'tram', type:'sref', params:'--sref 123' }));
  for (const channel of ['mivo','mj-web']) {
    const opts = { rootDir, target:channel + '-8.2' };
    const expected = channel === 'mivo' ? '已实测' : '未验证';
    const recipe = queryKitRecipe(kit.id, opts);
    assert.equal(recipe.status, expected, JSON.stringify(recipe.errors));
    const query = target => queryResources('tram', { rootDir, target, type:'sref' }).results[0];
    const exact = query(opts.target);
    assert.equal(exact.compat, expected);
    for (const target of [' ' + opts.target + ' ', channel + '- 8.2']) {
      assert.deepEqual(query(target), exact);
    }
  }
});
