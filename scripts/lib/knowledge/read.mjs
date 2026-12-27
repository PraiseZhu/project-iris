import { closeSync, openSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { io, active, checkedBytes, collection, inspect, location, parseFile, requireValid, rulesFor, stamp } from './sources.mjs';
import { current, object, decode } from './build.mjs';
import { brief, candidates, fit, rank, types } from './rank.mjs';

function indexed(ctx, opts, ref) {
  const { root, cache, source } = ctx;
  const manifest = ctx.manifest ??= current(cache);
  requireValid(manifest.generation === source.generation && manifest.files.length === source.files.length);
  const rows = [];
  for (const [i, file] of manifest.files.entries()) {
    const trusted = source.files[i];
    requireValid(file.name === trusted.name && file.blob === trusted.blob);
    const shard = file.shards[opts.type];
    if (!shard) continue;
    requireValid(file.name.startsWith(collection(opts.type) + '/'));
    if ((manifest.stamps?.[i] ?? file.stamp) !== trusted.stamp) checkedBytes(root, trusted);
    const catalog = object(cache, shard.catalog);
    const indices = ref || !opts.query ? null : candidates(opts, decode(object(cache, shard.postings, true)));
    const path = join(root, trusted.name);
    requireValid(stamp(path) === trusted.stamp);
    const fd = openSync(path, 'r');
    try {
      for (const [index, row] of catalog.entries()) {
        if ((ref && row.id !== ref.id) || (indices && !indices.has(index))) continue;
        const bytes = Buffer.alloc(row.length);
        requireValid(readSync(fd, bytes, 0, bytes.length, row.start) === bytes.length);
        io.bytes += bytes.length;
        const item = JSON.parse(bytes);
        requireValid(item.id === row.id);
        rows.push({ item, revision: row.revision });
      }
      requireValid(stamp(path) === trusted.stamp);
    } finally {
      closeSync(fd);
    }
  }
  return rows;
}

function scan({ source, root, rules }, type) {
  const rows = source.files.filter(f => f.name.startsWith(collection(type) + '/')).flatMap(file =>
    parseFile(checkedBytes(root, file), file.name, rules)
      .filter(r => type === null || r.type === type).map(r => ({ ...r, revision: r.item.revision ?? file.blob })));
  return active(rows);
}

export function useLegacy({ type, query = '' }, fallback = []) {
  return fallback.some(g => g.type === type && g.query.trim().toLowerCase() === query.trim().toLowerCase());
}

function legacy(ctx, type) {
  const { root, source } = ctx;
  const rows = [];
  for (const file of source.files) {
    if (!file.name.startsWith(collection(type) + '/')) continue;
    const data = checkedBytes(root, file);
    for (const line of data.toString().split('\n')) {
      if (!line.trim()) continue;
      const item = JSON.parse(line);
      if (type === 'ai_prompt' || type === 'lexicon' || item.type === type) {
        rows.push({ item, revision: item.revision ?? file.blob });
      }
    }
  }
  return rows;
}

function select(ctx, opts, ref) {
  requireValid(types.includes(opts.type));
  if (!ctx.scan) {
    try {
      const manifest = ctx.manifest ??= current(ctx.cache);
      requireValid(manifest.generation === ctx.source.generation);
      if (!ref && opts.type !== 'method' && !ctx.probeIndex && useLegacy(opts, manifest.fallback)) {
        return legacy(ctx, opts.type);
      }
      return indexed(ctx, opts, ref);
    } catch (err) {
      if (ctx.probeIndex) throw err;
      // 同一公开范围内复核原始文件。
    }
  }
  return scan(ctx, opts.type);
}

function context(options) {
  const { root, cache } = location(options);
  const source = inspect(root);
  return { root, cache, source, rules: rulesFor(root, source), scan: options?.scan, probeIndex: options?.probeIndex };
}

export function lookup(opts, options) {
  requireValid(opts && typeof (opts.query ?? '') === 'string' && !opts.includeBlocked &&
    (!opts.status || (opts.type === 'ai_prompt' && opts.status === 'accepted')));
  const ctx = context(options);
  const rows = opts.type === undefined
    ? scan(ctx, null)
    : select(ctx, opts);
  const revisions = new Map(rows.map(r => [JSON.stringify([r.type ?? opts.type, r.item.id]), r.revision]));
  const { results, pending } = rank(rows.map(r => r.item), opts, ctx.rules);
  return { generation: ctx.source.generation, revisions, results, pending };
}

export const empty = (status, generation = null) => ({ schema: 1, generation, status, total: 0, truncated: false, items: [] });

export function search(opts, options) {
  try {
    const { generation, revisions, results, pending } = lookup(opts, options);
    const items = results.slice(0, 10).map(item => brief(item, {
      type: opts.type ?? item.type, id: item.id, revision: revisions.get(JSON.stringify([opts.type ?? item.type, item.id])), generation,
    }));
    return fit(generation, items, opts, false, pending, results.length);
  } catch {
    return empty('unavailable');
  }
}

function body(item, type) {
  const fields = {
    method: ['title', 'summary', 'stage', 'goal', 'action', 'counterexample', 'check', 'requires', 'excludes',
      'channels', 'models', 'license'],
    lexicon: ['term_zh', 'term_en', 'category', 'description', 'anchors', 'variables'],
    ai_prompt: ['title', 'text', 'short_summary', 'text_missing', 'status', 'category'],
  };
  const keys = fields[type] ?? ['title', 'title_zh', 'text', 'params', 'start_frame_prompt', 'model_version', 'sref_version'];
  return Object.fromEntries(keys.filter(k => Object.hasOwn(item, k)).map(k => [k, item[k]]));
}

export function read(input, options) {
  try {
    const { refs, budget } = input;
    requireValid(Array.isArray(refs) && refs.length > 0 && refs.length <= 2);
    const ctx = context(options);
    const { generation } = ctx.source;
    const items = [];
    for (const ref of refs) {
      requireValid(Object.keys(ref).sort().join() === 'generation,id,revision,type' && typeof ref.id === 'string');
      if (ref.generation !== generation) return empty('stale_ref', generation);
      const row = select(ctx, ref, ref).find(r => r.item.id === ref.id && r.revision === ref.revision);
      if (!row || (ref.type === 'ai_prompt' && row.item.status !== 'accepted')) return empty('stale_ref', generation);
      items.push({ ref, body: body(row.item, ref.type) });
    }
    return fit(generation, items, { budget }, true);
  } catch {
    return empty('unavailable');
  }
}
