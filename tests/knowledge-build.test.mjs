import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { build, verify, read, search } from '../scripts/knowledge.mjs';
import { location, stamp } from '../scripts/lib/knowledge/sources.mjs';
import { current, object } from '../scripts/lib/knowledge/build.mjs';

function fixture(t) {
  mkdirSync('_tmp', { recursive: true });
  const base = mkdtempSync(resolve('_tmp/iris-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'source');
  function put(path, bytes) {
    const file = join(root, path);
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, bytes);
  }
  for (const file of ['cards/shanyu-keyframe', 'lexicon/rockbenben-lexicon-p01', 'ai-prompts/x-ai-prompts']) {
    put('data/' + file + '.jsonl', readFileSync('data/' + file + '.jsonl', 'utf8').split('\n')[0] + '\r\n');
  }
  for (const file of ['docs/spec/00-overview.md', 'data/methods/v1/visual.jsonl']) cpSync(file, join(root, file));
  const git = (...args) => execFileSync('git', args, { cwd: root });
  git('init', '-q');
  function commit() {
    git('add', 'data', 'docs');
    git('-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false',
      'commit', '-qm', 'fixture');
  }
  commit();
  return { root, cache: join(base, 'cache'), put, commit };
}

const input = { type: 'method', stage: 'design', facts: ['海报排字'], query: '标题可读' };
const methods = 'data/methods/v1/visual.jsonl';

test('只读缺库、增删、规则变化与上一代引用失效', t => {
  const opts = fixture(t);
  const { cache } = location(opts);
  const fallback = search(input, opts);
  assert.equal(fallback.items.length, 1);
  assert.equal(existsSync(cache), false);
  const first = build(opts);
  assert.equal(first.status, 'ok');
  assert.equal(verify(opts).status, 'ok');
  assert.deepEqual(search(input, opts), fallback);
  const repeat = build(opts);
  assert.equal(repeat.generation, first.generation);
  assert.equal(repeat.reused, 3);
  const path = 'data/lexicon/added.jsonl';
  const row = JSON.parse(readFileSync(join(opts.root, 'data/lexicon/rockbenben-lexicon-p01.jsonl')));
  opts.put(path, JSON.stringify({ ...row, id: 'test-extra' }));
  assert.equal(build(opts).status, 'unavailable');
  opts.commit();
  const added = build(opts);
  assert.equal(added.counts.lexicon, 2);
  assert.equal(added.reused, 3);
  assert.equal(read({ refs: [fallback.items[0].ref] }, opts).status, 'stale_ref');
  rmSync(join(opts.root, path));
  opts.commit();
  assert.equal(build(opts).counts.lexicon, 1);
  const spec = 'docs/spec/00-overview.md';
  opts.put(spec, readFileSync(join(opts.root, spec), 'utf8') + '\n');
  opts.commit();
  const changed = build(opts);
  assert.equal(changed.reused, 0);
  assert.notEqual(changed.generation, first.generation);
});

test('持锁并发、发布中断、替换失败均保留旧指针及完整分片', t => {
  const opts = fixture(t);
  const { cache } = location(opts);
  const first = build(opts);
  const old = current(cache);
  const pointer = join(cache, 'current.json');
  const before = stamp(pointer);
  let nested, during;
  const interrupted = build({ ...opts, beforeSwitch() {
    nested = build(opts);
    during = search(input, opts);
    throw new Error('simulated interruption');
  } });
  assert.equal(nested.status, 'busy');
  assert.equal(during.generation, first.generation);
  assert.equal(interrupted.status, 'unavailable');
  assert.equal(stamp(pointer), before);
  let attempted;
  const failed = build({ ...opts, replace(from, to) {
    attempted = [existsSync(from), to];
    throw new Error('replace failed');
  } });
  assert.deepEqual(attempted, [true, pointer]);
  assert.equal(failed.status, 'unavailable');
  assert.equal(stamp(pointer), before);
  assert.equal(verify(opts).status, 'ok');
  const rows = readFileSync(join(opts.root, methods), 'utf8').trim().split('\n');
  const prev = JSON.parse(rows[0]);
  rows.push(JSON.stringify({ ...prev, revision: prev.revision + 1, supersedes: prev.revision, state: 'retired' }));
  opts.put(methods, rows.join('\n'));
  opts.commit();
  assert.equal(search(input, opts).total, 0);
  assert.equal(build(opts).counts.method, 14);
  assert.equal(search(input, opts).total, 0);
  const shard = old.files.find(f => f.name === methods).shards.method;
  const catalog = object(cache, shard.catalog);
  assert.equal(catalog.length, 15);
  const ids = catalog.map(entry => entry.id);
  for (const expectedId of [
    'negative-space', 'reference-roles', 'series-anchor', 'light-axis',
    'micro-acting', 'tracking', 'aftershock', 'sound-cue',
    'long-take', 'impact', 'prompt-density', 'local-repair',
    'choice-reversal', 'shared-frame-choice', 'weight-settle',
  ]) {
    assert.ok(ids.includes(expectedId), expectedId);
    assert.equal(catalog.find(entry => entry.id === expectedId).revision, 1, expectedId);
  }
  assert.equal(
    search({ type: 'method', stage: 'video', facts: ['支撑接触'], query: '表现承重' }, { ...opts, probeIndex: true }).items[0].ref.id,
    'weight-settle',
  );
});

test('损坏回源并修复，缺源、越界、坏 JSON 均拒绝发布', t => {
  const opts = fixture(t);
  const { cache } = location(opts);
  assert.equal(build(opts).status, 'ok');
  const old = current(cache);
  const expected = search(input, opts);
  const shard = old.files.find(f => f.name === methods).shards.method;
  writeFileSync(join(cache, shard.catalog), 'bad');
  assert.equal(verify(opts).status, 'unavailable');
  assert.deepEqual(search(input, opts), expected);
  assert.equal(build(opts).status, 'ok');
  const source = join(opts.root, methods);
  renameSync(source, source + '.saved');
  assert.equal(search(input, opts).status, 'unavailable');
  symlinkSync(source + '.saved', source);
  assert.equal(build(opts).status, 'unavailable');
  rmSync(source);
  renameSync(source + '.saved', source);
  opts.put(methods, '{bad');
  opts.commit();
  assert.equal(build(opts).status, 'unavailable');
  assert.equal(search(input, opts).status, 'unavailable');
  assert.equal(current(cache).generation, old.generation);
});

test('子进程在发布前直接退出，旧代可读且下一位写者可以恢复', t => {
  const opts = fixture(t);
  const first = build(opts);
  assert.equal(first.status, 'ok');
  const crash = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { build } from './scripts/knowledge.mjs';
    build({ ...JSON.parse(process.argv[1]), beforeSwitch() { process.exit(72); } });
  `, JSON.stringify(opts)]);
  assert.equal(crash.status, 72);
  assert.equal(verify(opts).generation, first.generation);
  assert.equal(search(input, opts).items.length, 1);
  assert.equal(build(opts).status, 'ok');
  assert.equal(verify(opts).generation, first.generation);
});

test('缓存父目录可解析软链，缺源返回结构化失败，同源触碰时间不改变清单', t => {
  const opts = fixture(t);
  const alias = opts.cache + '-link';
  mkdirSync(opts.cache);
  symlinkSync(opts.cache, alias, 'dir');
  assert.equal(build({ ...opts, root: join(opts.root, 'missing') }).status, 'unavailable');
  assert.equal(build({ ...opts, cache: alias }).status, 'ok');
  assert.equal(verify(opts).status, 'ok');
  const pointer = join(location(opts).cache, 'current.json');
  const digest = () => JSON.parse(readFileSync(pointer)).manifest;
  const first = digest();
  utimesSync(join(opts.root, methods), 100, 100);
  assert.equal(search(input, { ...opts, probeIndex: true }).items.length, 1);
  assert.equal(build(opts).status, 'ok');
  assert.equal(digest(), first);
  const copy = opts.root + '-copy';
  cpSync(opts.root, copy, { recursive: true });
  const clone = { ...opts, root: copy };
  assert.equal(build(clone).status, 'ok');
  assert.equal(JSON.parse(readFileSync(join(location(clone).cache, 'current.json'))).manifest, first);
});
