import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { build, verify } from './lib/knowledge/build.mjs';
import { search, read, useLegacy } from './lib/knowledge/read.mjs';
import { io, location, inspect, collection, requireValid, checkedBytes } from './lib/knowledge/sources.mjs';
import { regressed } from './lib/knowledge/rank.mjs';
import { queryResources } from './query.mjs';

export { search, read, build, verify };
const script = fileURLToPath(import.meta.url);

function sample(input, mode) {
  const start = performance.now();
  const initialBytes = io.bytes, initialWrites = io.written;
  let result;
  if (mode === 'old') {
    const { root } = location();
    const publicRows = inspect(root).files.filter(f => f.name.startsWith(collection(input.type) + '/'))
      .flatMap(file => checkedBytes(root, file).toString().split('\n').filter(line => line.trim()).map(line => JSON.parse(line)));
    result = queryResources(input.query, { type: input.type, limit: 3, publicRows });
  } else {
    result = search(input, { probeIndex: true });
    requireValid(result.status === 'ok');
  }
  const bytes = Buffer.byteLength(JSON.stringify(result, null, mode === 'old' ? 2 : 0)) + 1;
  return { ms: performance.now() - start, bytes, total: result.total ?? result.total_matched,
    ids: result.items?.map(r => r.ref.id) ?? result.results.map(r => r.id),
    readBytes: io.bytes - initialBytes, writeBytes: io.written - initialWrites, peakKiB: process.resourceUsage().maxRSS };
}

function stats(samples) {
  samples.sort((a, b) => a - b);
  return { p50: samples[14], p95: samples[28] };
}

function bench() {
  const { root, cache } = location();
  const checked = verify();
  requireValid(checked.status === 'ok');
  const { buildMs } = JSON.parse(readFileSync(join(cache, 'current.json')));
  const queries = JSON.parse(readFileSync(join(root, 'tests/fixtures/knowledge/queries.json'))).slice(0, 5);
  const groups = [];
  let oldBytes = 0, newBytes = 0;
  for (const { query, type } of queries) {
    const input = { query, type };
    const times = { old: [], brief: [] };
    const group = { ...input };
    for (let i = -3; i < 30; i++) {
      for (const mode of i % 2 ? ['old', 'brief'] : ['brief', 'old']) {
        const start = performance.now();
        const cold = JSON.parse(execFileSync(process.execPath, [script, 'sample', mode, JSON.stringify(input)]));
        const elapsed = performance.now() - start;
        const warm = sample(input, mode);
        requireValid(JSON.stringify(cold.ids) === JSON.stringify(warm.ids) && cold.total === warm.total);
        if (i >= 0) times[mode].push({ ...cold, cold: elapsed, warm: warm.ms, writeBytes: Math.max(cold.writeBytes, warm.writeBytes) });
      }
    }
    for (const [mode, samples] of Object.entries(times)) {
      group[mode] = { coldMs: stats(samples.map(x => x.cold)), processMs: stats(samples.map(x => x.warm)),
        peakKiB: Math.max(...samples.map(x => x.peakKiB)), bytes: samples[0].bytes,
        readBytes: samples[0].readBytes, writeBytes: Math.max(...samples.map(x => x.writeBytes)) };
    }
    requireValid(times.old.every((x, i) => x.total === times.brief[i].total &&
      JSON.stringify(x.ids) === JSON.stringify(times.brief[i].ids)));
    if (times.old[0].total) {
      oldBytes += group.old.bytes;
      newBytes += group.brief.bytes;
    }
    group.regression = regressed(group);
    group.recall = group.regression ? 'legacy' : 'index';
    group.activeRecall = useLegacy(input, checked.manifest.fallback) ? 'legacy' : 'index';
    if (group.regression) {
      const fallback = search(input, { scan: true });
      requireValid(fallback.status === 'ok' && fallback.total === times.old[0].total &&
        JSON.stringify(fallback.items.map(r => r.ref.id)) === JSON.stringify(times.old[0].ids));
    }
    groups.push(group);
  }
  requireValid(inspect(root).generation === checked.generation);
  return { status: 'ok', generation: checked.generation, warmup: 3, runs: 30, buildMs, groups,
    performance: groups.some(g => g.regression) ? '未达' : '达标',
    oldBytes, newBytes, reduction: 1 - newBytes / oldBytes };
}

function main([command, ...args]) {
  if (command === 'sample') {
    return sample(JSON.parse(args[1]), args[0]);
  }
  const options = Object.fromEntries(['type', 'stage', 'query', 'target', 'category', 'channel', 'model',
    'tag', 'version', 'limit', 'budget', 'refs'].map(key => [key, { type: 'string' }]));
  options.fact = { type: 'string', multiple: true };
  for (const key of ['json', 'stdin', 'compare']) options[key] = { type: 'boolean' };
  const { values, positionals } = parseArgs({ args, options, allowPositionals: true });
  const input = values.stdin ? JSON.parse(readFileSync(0, 'utf8')) : {
    ...values, query: values.query ?? positionals.join(' '), facts: values.fact,
    refs: values.refs && JSON.parse(values.refs),
    budget: values.budget === undefined ? undefined : Number(values.budget),
    limit: values.limit === undefined ? undefined : Number(values.limit),
  };
  switch (command) {
    case 'build': return build(values.stdin ? { benchmark: input } : {});
    case 'verify': return verify();
    case 'search': return search(input);
    case 'read': return read(input);
    case 'bench': return bench();
    default: throw new Error('未知操作');
  }
}

if (process.argv[1] === script) {
  try {
    const result = main(process.argv.slice(2));
    console.log(JSON.stringify(result));
    if (['unavailable', 'busy'].includes(result.status)) process.exitCode = 1;
  } catch {
    console.log(JSON.stringify({ status: 'unavailable' }));
    process.exitCode = 1;
  }
}
