import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, realpathSync, readdirSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { ROOT_DIR, extractMjRules } from '../common.mjs';
import { validateCardRecord, validateLexiconRecord, validateAiPromptRecord } from '../../validate-cards.mjs';
import { validateMethods } from './schema.mjs';

export const hash = data => createHash('sha256').update(data).digest('hex');
export const io = { bytes: 0, written: 0 };
export function load(path) {
  const bytes = readFileSync(path);
  io.bytes += bytes.length;
  return bytes;
}
export const builder = 3;
const dirs = ['data/cards', 'data/lexicon', 'data/ai-prompts', 'data/methods/v1'];
const spec = 'docs/spec/00-overview.md';
export function requireValid(ok) {
  if (!ok) throw new Error('公开源或分片校验失败');
}

export function location({ root = ROOT_DIR, cache = join(homedir(), '.cache', 'iris-knowledge') } = {}) {
  root = realpathSync(root);
  // 解析调用者给出的缓存父目录，分区和分片本身仍禁止软链。
  const parts = [];
  let parent = resolve(cache);
  while (true) {
    try {
      parent = realpathSync(parent);
      break;
    } catch (err) {
      if (err.code !== 'ENOENT' || parent === dirname(parent)) throw err;
      parts.unshift(basename(parent));
      parent = dirname(parent);
    }
  }
  const partition = join(parent, ...parts, hash(root));
  try {
    requireValid(lstatSync(partition).isDirectory());
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  return { root, cache: partition };
}

export function stamp(path) {
  const s = lstatSync(path, { bigint: true });
  requireValid(s.isFile() && s.nlink === 1n && realpathSync(path) === resolve(path));
  return [s.ino, s.size, s.ctimeNs, s.mtimeNs].join(':');
}

// 只认当前提交中的普通文件。未提交的增删或替换不参与回退。
export function inspect(root) {
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  const commit = git('rev-parse', 'HEAD');
  const entries = new Map();
  for (const line of git('ls-tree', '-r', commit, '--', ...dirs, spec).split('\n')) {
    const [meta, name] = line.split('\t');
    requireValid(meta.startsWith('100644 blob '));
    entries.set(name, meta.split(' ')[2]);
  }
  const files = [];
  for (const dir of dirs) {
    const base = join(root, dir);
    requireValid(realpathSync(base) === base);
    const names = readdirSync(base).sort();
    requireValid(names.length);
    for (const file of names) {
      const name = dir + '/' + file;
      requireValid(/^[\w.-]+\.jsonl$/.test(file) && entries.has(name));
      files.push({ name, blob: entries.get(name), stamp: stamp(join(root, name)) });
    }
  }
  requireValid(entries.size === files.length + 1 && entries.has(spec));
  const rule = { name: spec, blob: entries.get(spec), stamp: stamp(join(root, spec)) };
  const rules = hash(checkedBytes(root, rule));
  const generation = hash(JSON.stringify([builder, rules, files.map(f => [f.name, f.blob])]));
  return { schema: 1, builder, commit, rules, ruleStamp: rule.stamp, generation, files };
}

export function checkedBytes(root, file) {
  const path = join(root, file.name);
  requireValid(stamp(path) === file.stamp);
  const data = load(path);
  const blob = createHash(file.blob.length === 64 ? 'sha256' : 'sha1')
    .update('blob ' + data.length + '\0').update(data).digest('hex');
  requireValid(blob === file.blob && stamp(path) === file.stamp);
  return data;
}

export function collection(type) {
  return ({ lexicon: dirs[1], ai_prompt: dirs[2], method: dirs[3] })[type] ?? dirs[0];
}

export function parseFile(data, name, rules) {
  const rows = [];
  const decoder = new TextDecoder('utf8', { fatal: true });
  for (let start = 0, end; start < data.length; start = end + 1) {
    end = data.indexOf(10, start);
    if (end < 0) end = data.length;
    const line = decoder.decode(data.subarray(start, end)).trim();
    if (!line) continue;
    const item = JSON.parse(line);
    const dir = name.slice(0, name.lastIndexOf('/'));
    let type;
    if (dir === dirs[0]) {
      requireValid(!item._file && !item.card_id && !validateCardRecord(item, { checkPreviewExists: false, rules }).length);
      type = item.type;
    } else if (dir === dirs[1]) {
      requireValid(!validateLexiconRecord(item).length);
      type = 'lexicon';
    } else if (dir === dirs[2]) {
      requireValid(!validateAiPromptRecord(item).length);
      type = 'ai_prompt';
    } else {
      requireValid(dir === dirs[3]);
      type = 'method';
    }
    rows.push({ item, type, start, length: end - start });
  }
  return rows;
}

export function active(rows) {
  const methods = rows.filter(r => r.type === 'method');
  if (methods.length) {
    const result = validateMethods(methods.map(r => r.item));
    requireValid(result.ok);
    const allowed = new Set(result.available.map(r => JSON.stringify([r.id, r.revision])));
    rows = rows.filter(r => r.type !== 'method' || allowed.has(JSON.stringify([r.item.id, r.item.revision])));
  }
  const seen = new Set();
  for (const r of rows) {
    const key = JSON.stringify([r.type, r.item.id]);
    requireValid(!seen.has(key));
    seen.add(key);
  }
  return rows;
}
export function rulesFor(root, source) {
  const path = join(root, spec);
  requireValid(stamp(path) === source.ruleStamp);
  const rules = extractMjRules(path);
  requireValid(stamp(path) === source.ruleStamp);
  io.bytes += Number(source.ruleStamp.split(':')[1]);
  return rules;
}
