import { join } from 'node:path';
import { closeSync, fsyncSync, mkdirSync, openSync, readdirSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { io, load, active, checkedBytes, hash, inspect, location, parseFile, requireValid, rulesFor, stamp } from './sources.mjs';
import { fallbackGroups, grams, searchable } from './rank.mjs';

function persist(path, data) {
  const fd = openSync(path, 'wx', 0o600);
  try {
    writeFileSync(fd, data);
    io.written += Buffer.byteLength(data);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

export function object(cache, digest, binary = false) {
  requireValid(/^[a-f0-9]{64}$/.test(digest));
  const path = join(cache, digest);
  stamp(path);
  const data = load(path);
  requireValid(hash(data) === digest);
  return binary ? data : JSON.parse(data);
}

function put(cache, value) {
  const data = Buffer.isBuffer(value) ? value : JSON.stringify(value);
  const digest = hash(data);
  try {
    object(cache, digest, true);
  } catch {
    const path = join(cache, randomUUID());
    persist(path, data);
    renameSync(path, join(cache, digest));
  }
  return digest;
}

export function current(cache) {
  const path = join(cache, 'current.json');
  stamp(path);
  const pointer = JSON.parse(load(path));
  const manifest = object(cache, pointer.manifest);
  if (pointer.local) {
    const local = object(cache, pointer.local);
    requireValid(local.manifest === pointer.manifest);
    Object.defineProperty(manifest, 'stamps', { value: local.stamps });
    manifest.fallback = local.fallback;
  }
  return manifest;
}

// 每个 Unicode 单字或二元组占两个整数，按码点查表。末尾存有序行号。
function pair(key) {
  const [first, second] = Array.from(key);
  return [first.codePointAt(0), second ? second.codePointAt(0) + 1 : 0];
}

function pack(postings) {
  const entries = Object.entries(postings).map(([key, rows]) => [...pair(key), rows]);
  entries.sort(([a, b], [x, y]) => a - x || b - y);
  const size = 1 + entries.length * 4 + entries.reduce((n, e) => n + e[2].length, 0);
  const data = Buffer.alloc(size * 4);
  data.writeUInt32LE(entries.length);
  let next = 1 + entries.length * 4;
  for (const [i, [a, b, rows]] of entries.entries()) {
    const start = 4 + i * 16;
    data.writeUInt32LE(a, start);
    data.writeUInt32LE(b, start + 4);
    data.writeUInt32LE(next, start + 8);
    data.writeUInt32LE(rows.length, start + 12);
    for (const row of rows) data.writeUInt32LE(row, next++ * 4);
  }
  return data;
}

export function decode(data) {
  return key => {
    const [a, b] = pair(key);
    let lo = 0, hi = data.readUInt32LE();
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      const offset = 4 + mid * 16;
      const cmp = data.readUInt32LE(offset) - a || data.readUInt32LE(offset + 4) - b;
      if (cmp < 0) lo = mid + 1;
      else if (cmp > 0) hi = mid;
      else {
        const start = data.readUInt32LE(offset + 8), length = data.readUInt32LE(offset + 12);
        return { length, *[Symbol.iterator]() {
          for (let i = 0; i < length; i++) yield data.readUInt32LE((start + i) * 4);
        } };
      }
    }
    return [];
  };
}

function writeShard(cache, rows, file) {
  const catalog = [];
  const postings = Object.create(null);
  for (const row of rows) {
    const index = catalog.length;
    const { item, start, length } = row;
    catalog.push({ start, length, id: item.id, revision: item.revision ?? file.blob });
    for (const key of grams(searchable(row))) (postings[key] ??= []).push(index);
  }
  return { count: catalog.length, catalog: put(cache, catalog), postings: put(cache, pack(postings)) };
}

function validate(cache, manifest, source, root) {
  requireValid(manifest.builder === source.builder && manifest.rules === source.rules &&
    manifest.generation === source.generation && manifest.schema === 1 &&
    manifest.files.length === source.files.length);
  const counts = {};
  const seen = new Set();
  for (const [i, file] of manifest.files.entries()) {
    const original = source.files[i];
    requireValid(file.name === original.name && file.blob === original.blob &&
      file.sha256 === hash(checkedBytes(root, original)));
    for (const [type, shard] of Object.entries(file.shards)) {
      const catalog = object(cache, shard.catalog);
      requireValid(catalog.length === shard.count);
      object(cache, shard.postings, true);
      counts[type] = (counts[type] || 0) + catalog.length;
      for (const row of catalog) {
        const key = JSON.stringify([type, row.id]);
        requireValid(!seen.has(key));
        seen.add(key);
      }
    }
  }
  requireValid(JSON.stringify(counts) === JSON.stringify(manifest.counts));
}

export function verify(options) {
  try {
    const { root, cache } = location(options);
    const manifest = current(cache);
    validate(cache, manifest, inspect(root), root);
    return { status: 'ok', generation: manifest.generation, manifest };
  } catch {
    return { status: 'unavailable' };
  }
}

function publish(root, cache, { beforeSwitch, replace = renameSync, benchmark }) {
  const started = performance.now();
  const source = inspect(root);
  const rules = rulesFor(root, source);
  let previous;
  try { previous = current(cache); } catch { /* 首建或修复 */ }
  const reuse = previous?.builder === source.builder && previous.rules === source.rules;
  const fallback = benchmark === undefined
    ? (previous?.generation === source.generation ? previous.fallback ?? [] : [])
    : fallbackGroups(benchmark, source.generation,
      JSON.parse(load(new URL('../../../tests/fixtures/knowledge/queries.json', import.meta.url))));
  const { ruleStamp, files, ...version } = source;
  const manifest = { ...version, files: [], counts: {} };
  let reused = 0;
  const methods = [];
  for (const file of files) {
    const bytes = checkedBytes(root, file);
    const entry = { name: file.name, blob: file.blob, sha256: hash(bytes), shards: {} };
    manifest.files.push(entry);
    const old = reuse && previous.files.find(f => f.name === file.name && f.sha256 === entry.sha256);
    if (file.name.startsWith('data/methods/')) {
      for (const row of parseFile(bytes, file.name, rules)) methods.push({ ...row, entry });
      continue;
    }
    if (old) {
      try {
        for (const shard of Object.values(old.shards)) {
          object(cache, shard.catalog);
          object(cache, shard.postings, true);
        }
        entry.shards = old.shards;
        reused++;
        continue;
      } catch { /* 破损分片由可信原文重建 */ }
    }
    const rows = parseFile(bytes, file.name, rules);
    for (const type of new Set(rows.map(r => r.type))) {
      entry.shards[type] = writeShard(cache, rows.filter(r => r.type === type), file);
    }
  }
  const latest = active(methods);
  for (const entry of new Set(latest.map(r => r.entry))) {
    entry.shards.method = writeShard(cache, latest.filter(r => r.entry === entry), entry);
  }
  for (const entry of manifest.files) {
    for (const [type, shard] of Object.entries(entry.shards)) {
      manifest.counts[type] = (manifest.counts[type] ?? 0) + shard.count;
    }
  }
  const digest = put(cache, manifest);
  validate(cache, object(cache, digest), source, root);
  const temp = join(cache, randomUUID());
  // 本机时间戳与性能策略不参与可复现的内容摘要。
  const local = put(cache, { manifest: digest, stamps: files.map(f => f.stamp), fallback });
  requireValid(object(cache, local).manifest === digest);
  persist(temp, JSON.stringify({ manifest: digest, local, buildMs: performance.now() - started }));
  try {
    beforeSwitch?.();
    requireValid(JSON.stringify(inspect(root)) === JSON.stringify(source));
    replace(temp, join(cache, 'current.json'));
  } finally {
    rmSync(temp, { force: true });
  }
  return { status: 'ok', generation: source.generation, reused, counts: manifest.counts, fallback };
}

function alive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code !== 'ESRCH';
  }
}

// 先以唯一文件名声明，再查其他写者。并发竞争可都返回 busy，但不会同时发布。
// 回收时只删除该次声明，不会误删新写者刚取得的同名锁。
function competingWriter(cache, own) {
  for (const name of readdirSync(cache)) {
    if (name === own) continue;
    const path = join(cache, name);
    if (name === 'build.lock') {
      // 兼容旧版 PID 锁。旧锁不在此处删除，避免与旧版释放后重建竞争。
      stamp(path);
      if (alive(Number(load(path).toString()))) return true;
      continue;
    }
    const match = /^build[.](\d+)[.][a-f0-9-]{36}[.]lock$/.exec(name);
    if (!match) continue;
    if (alive(Number(match[1]))) return true;
    rmSync(path, { force: true });
  }
  return false;
}

export function build(options = {}) {
  try {
    return buildLocked(options);
  } catch (err) {
    return { status: 'unavailable', reason: err.code ?? 'invalid_source' };
  }
}

function buildLocked(options) {
  const { root, cache } = location(options);
  mkdirSync(cache, { recursive: true, mode: 0o700 });
  const own = 'build.' + process.pid + '.' + randomUUID() + '.lock';
  const lock = join(cache, own);
  const fd = openSync(lock, 'wx', 0o600);
  try {
    closeSync(fd);
    if (competingWriter(cache, own)) return { status: 'busy' };
    return publish(root, cache, options);
  } catch (err) {
    return { status: 'unavailable', reason: err.code ?? 'invalid_source' };
  } finally {
    unlinkSync(lock);
  }
}
