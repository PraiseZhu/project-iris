import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { maintenance } from './lib/knowledge/maintenance.mjs';
import { build, verify } from './lib/knowledge/build.mjs';
import { search, read, useLegacy, empty } from './lib/knowledge/read.mjs';
import { io, location, inspect, collection, requireValid, stamp } from './lib/knowledge/sources.mjs';
import { regressed } from './lib/knowledge/rank.mjs';
import { readJsonl, ROOT_DIR, CARD_TYPES } from './lib/common.mjs';
import { queryResources } from './query.mjs';

export { search, read, build, verify };
const script = fileURLToPath(import.meta.url);

// 旧入口只读本轮预先核准的公开文件。Git 及内容摘要校验在计时区间外完成。
function oldQuery(input) {
  requireValid([...CARD_TYPES, 'lexicon', 'ai_prompt'].includes(input.type));
  const dir = collection(input.type);
  const publicRows = [];
  for (const file of input.files) {
    requireValid(file.name.startsWith(dir + '/') && /^[\w.-]+\.jsonl$/.test(file.name.slice(dir.length + 1)));
    const path = join(ROOT_DIR, file.name);
    requireValid(stamp(path) === file.stamp);
    const rows = readJsonl(path);
    io.bytes += Number(file.stamp.split(':')[1]);
    for (const row of rows) publicRows.push(input.type === 'ai_prompt' ? row : { ...row, _file: path });
  }
  return queryResources(input.query, { type: input.type, limit: 3, publicRows });
}

function sample(input, mode) {
  const start = performance.now();
  const initialBytes = io.bytes, initialWrites = io.written;
  let result;
  if (mode === 'old') {
    result = oldQuery(input);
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
  const source = inspect(root);
  const checked = verify();
  requireValid(checked.status === 'ok' && checked.generation === source.generation);
  const { buildMs } = JSON.parse(readFileSync(join(cache, 'current.json')));
  const queries = JSON.parse(readFileSync(join(root, 'tests/fixtures/knowledge/queries.json'))).slice(0, 5);
  const groups = [];
  let oldBytes = 0, newBytes = 0;
  for (const { query, type } of queries) {
    const input = { query, type };
    const legacyInput = { ...input, files: source.files.filter(f => f.name.startsWith(collection(type) + '/')) };
    const times = { old: [], brief: [] };
    const group = { ...input };
    for (let i = -3; i < 30; i++) {
      for (const mode of i % 2 ? ['old', 'brief'] : ['brief', 'old']) {
        const request = mode === 'old' ? legacyInput : input;
        const argument = JSON.stringify(request);
        const start = performance.now();
        const cold = JSON.parse(execFileSync(process.execPath, [script, 'sample', mode, argument]));
        const elapsed = performance.now() - start;
        const warm = sample(request, mode);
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
  requireValid(JSON.stringify(inspect(root)) === JSON.stringify(source));
  return { status: 'ok', generation: checked.generation, warmup: 3, runs: 30, buildMs, groups,
    performance: groups.some(g => g.regression) ? '未达' : '达标',
    oldBytes, newBytes, reduction: 1 - newBytes / oldBytes };
}

function main([command, ...args]) {
  if (command === 'sample') {
    return sample(JSON.parse(args[1]), args[0]);
  }
  const options = Object.fromEntries(['type', 'stage', 'status', 'query', 'target', 'category', 'channel', 'model',
    'tag', 'version', 'limit', 'budget', 'refs'].map(key => [key, { type: 'string' }]));
  options.fact = { type: 'string', multiple: true };
  for (const key of ['json', 'stdin', 'compare', 'has-preview']) options[key] = { type: 'boolean' };
  const { values, positionals } = parseArgs({ args, options, allowPositionals: true });
  const input = values.stdin ? JSON.parse(readFileSync(0, 'utf8')) : {
    ...values, hasPreview: values['has-preview'], query: values.query ?? positionals.join(' '), facts: values.fact,
    refs: values.refs && JSON.parse(values.refs),
    budget: values.budget === undefined ? undefined : Number(values.budget),
    limit: values.limit === undefined ? undefined : Number(values.limit),
  };
  switch (command) {
    case 'maintenance': return maintenance(values.stdin ? input : {});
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
    console.log(JSON.stringify(['search', 'read'].includes(process.argv[2]) ? empty('unavailable') : { status: 'unavailable' }));
    process.exitCode = 1;
  }
}
