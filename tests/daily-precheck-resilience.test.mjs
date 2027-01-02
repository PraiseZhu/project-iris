import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import * as common from '../scripts/lib/common.mjs';

import { syncUpstreams } from '../scripts/sync-upstream.mjs';

import { runPrecheck } from '../scripts/precheck.mjs';
import { buildGallery } from '../scripts/build-gallery.mjs';

const raw = 'https://raw.githubusercontent.com/o/r/main/file';
function fixture(t) {
  mkdirSync('_tmp', { recursive: true });
  const dir = mkdtempSync(resolve('_tmp/resilience-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

for (const download of [common.curlText, common.fetchTextSafeAsync, common.curlDownload, common.downloadFileSafeAsync]) {
  test(download.name + ' 仅重试临时故障，保留最后错误与原文件', async t => {
    const warnings = t.mock.method(console, 'warn', () => {});
    const dest = join(fixture(t), 'file');
    const binary = [common.curlDownload, common.downloadFileSafeAsync].includes(download);
    let calls;
    const run = async (...responses) => {
      calls = 0;
      const hopFetcher = (_, path) => {
        const status = responses[calls++] ?? 503;
        if (status instanceof Error) throw status;
        writeFileSync(path, status === 200 ? 'ok' : 'failed');
        return { status };
      };
      if (!binary) return download(raw, { hopFetcher });
      await download(raw, dest, { hopFetcher });
      return readFileSync(dest, 'utf8');
    };
    assert.equal(await run(503, 503, 200), 'ok');
    assert.equal(calls, 3);
    const waits = warnings.mock.calls.map(call => Number(call.arguments[0].match(/(\d+)ms/)[1]));
    assert.deepEqual(waits, [250, 500]);
    assert.ok(waits.reduce((a, b) => a + b) <= common.RAW_MAX_WAIT_MS);
    await assert.rejects(run(404, 200), /404/);
    assert.equal(calls, 1);
    await assert.rejects(run(), e => e.message.includes('HTTP 503: ' + raw) && /重试 2 次/.test(e.message));
    assert.equal(calls, 3);
    if (binary) assert.equal(readFileSync(dest, 'utf8'), 'ok');
    const failure = code => Object.assign(new Error(code), { code });
    assert.equal(await run(failure('ETIMEDOUT'), failure('ECONNRESET'), 200), 'ok');
    await assert.rejects(run(failure('EACCES'), 200), /EACCES/);
    assert.equal(calls, 1);
  });
}

test('第二个源耗尽重试，首个源和状态都不落盘', async t => {
  const rootDir = fixture(t);
  mkdirSync(join(rootDir, 'upstream'));
  const sources = [{ id: 'first' }, { id: 'second' }];
  writeFileSync(join(rootDir, 'upstream/manifest.json'), JSON.stringify({ sources }));
  const result = await syncUpstreams({
    rootDir, shaProvider: () => 'a'.repeat(40),
    parsers: {
      first: () => ({ cards: [{ id: 'one' }], lexicon: [], mediaQueue: [], rejected: [] }),
      second: () => common.fetchTextSafeAsync(raw, { hopFetcher: () => ({ status: 503 }) }),
    },
  });
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0], /HTTP 503: .*已重试 2 次/);
  assert.equal(existsSync(join(rootDir, 'upstream/state.json')), false);
  assert.equal(existsSync(join(rootDir, 'data/cards')), false);
});

test('拉取新解析器后本轮只跑新版，未变与跳过拉取不重启', t => {
  const dir = fixture(t);
  const upstream = join(dir, 'source');
  const writer = join(dir, 'writer');
  const report = join(dir, 'report.json');
  const trace = join(dir, 'trace');
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const commit = () => {
    git(upstream, 'add', '.');
    git(upstream, '-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid',
      '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture');
    return git(upstream, 'rev-parse', 'HEAD');
  };
  git(dir, 'init', '-q', '-b', 'main', upstream);
  cpSync('scripts', join(upstream, 'scripts'), { recursive: true });
  const entry = join(upstream, 'scripts/precheck.mjs');
  // 保留真实 CLI、拉取、模块加载和报告。夹具只用本地来源，禁止访问外部服务。
  const code = readFileSync(entry, 'utf8')
    .replace('const args = process.argv.slice(2);', 'record("entry"); const args = process.argv.slice(2);')
    .replace('await runPrecheck({', `await runPrecheck({
      tokenProvider: () => 'fixture', localInboxDir: null,
      apiFetcher: (_, { env }) => {
        if (process.env.CHECK_AUTH && env.GH_TOKEN !== 'fixture') throw Error('上游检查缺少授权');
        return { object: { sha: 'a'.repeat(40) } };
      },
      docsFetcher: () => '{"articles":[]}', testRunner: () => ({ status: 0 }),`)
    .replace('pushResult = pushWithAppToken(', 'record("push"); pushResult = pushWithAppToken(');
  writeFileSync(entry, `import { appendFileSync } from 'node:fs';
function record(value) { appendFileSync(process.env.TRACE, value + '\\n'); }

` + code.slice(code.indexOf('\n') + 1));
  const put = (file, content) => {
    const path = join(upstream, file);
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, content);
  };
  put('scripts/lib/knowledge/maintenance.mjs', 'export function summarize(){return {items:{private_health:{status:"ok"}}}}');
  put('docs/official/snapshot.json', JSON.stringify({ fetched_at: new Date().toISOString(), articles: [] }));
  put('.gitignore', '_tmp/\ninbox/\n');
  put('upstream/manifest.json', '{"sources":[]}');
  put('scripts/sync-upstream.mjs', 'export function syncUpstreams(){throw Error("未注册解析器")}');
  put('scripts/validate-manifest.mjs', 'export function validateManifestObject(m){return m.sources.length ? ["kind 须为旧类型"] : []}');
  put('scripts/validate-cards.mjs', 'export function validateDataDir(){return {errors:["旧校验"]}}');
  put('scripts/check-readme.mjs', 'export function checkReadmeAndMedia(){return {errors:[]}}');
  put('scripts/build-gallery.mjs', 'export function findPendingGalleryItems(){return []} export function verifyGalleryConsistency(){return {ok:true}} export function buildGallery(){return {failed:0}}');
  commit();
  git(dir, 'clone', '-q', upstream, writer);
  const readOnly = join(dir, 'skip-push');
  git(dir, 'clone', '-q', upstream, readOnly);
  put('upstream/manifest.json', JSON.stringify({ sources: [{ id: 'new', kind: 'new', repo: 'o/r', sync: 'daily' }] }));
  put('scripts/validate-manifest.mjs', 'export function validateManifestObject(m){return m.sources[0].kind === "new" ? [] : ["kind 错误"]}');
  put('scripts/validate-cards.mjs', 'export function validateDataDir(){return {errors:[]}}');
  put('scripts/sync-upstream.mjs', `import { appendFileSync, writeFileSync } from 'node:fs';
    export function syncUpstreams({ ghEnv }) {
      if (process.env.CHECK_AUTH && ghEnv.GH_TOKEN !== 'fixture') throw Error('批量同步缺少授权');
      const sha = 'a'.repeat(40);
      const parse = { new: JSON.parse };
      const source = parse.new('{"id":"new"}');
      appendFileSync(process.env.TRACE, source.id + '\\n');
      writeFileSync('upstream/state.json', JSON.stringify({sources:{new:{sha}}}));
      return {errors:[], summary:[{id:source.id, status:'updated', sha}]};
    }`);
  const head = commit();
  git(upstream, 'switch', '-q', '--detach');
  const run = (cwd, ...args) => {
    writeFileSync(trace, '');
    const result = spawnSync(process.execPath, ['scripts/precheck.mjs', '--skip-remote-inbox', '--report', report, ...args],
      { cwd, env: { ...process.env, HOME: dir, TRACE: trace, CHECK_AUTH: cwd === readOnly ? '1' : '', GIT_ALLOW_PROTOCOL: 'file' }, encoding: 'utf8' });
    assert.equal(result.status, args.includes('query') ? 0 : 2, result.stdout + result.stderr);
    const data = JSON.parse(readFileSync(report));
    assert.equal(data.cycle.code_commit, args.includes('writer') ? head : git(cwd, 'rev-parse', 'HEAD'));
    return readFileSync(trace, 'utf8').trim().split('\n');
  };
  assert.deepEqual(run(readOnly, '--skip-push'), ['entry', 'entry', 'new']);
  assert.equal(git(upstream, 'rev-parse', 'main'), head);
  assert.deepEqual(run(writer, '--role', 'writer'), ['entry', 'entry', 'new', 'push']);
  assert.equal(git(upstream, 'rev-parse', 'main^'), head);
  assert.deepEqual(run(writer, '--skip-push'), ['entry']);
  assert.deepEqual(run(writer, '--skip-pull', '--skip-push'), ['entry']);
  assert.deepEqual(run(writer, '--role', 'query'), ['entry']);
});

async function galleryDaily(t) {
  const dir = fixture(t);
  const rootDir = join(dir, 'writer');
  const git = (...args) => execFileSync('git', args, { cwd: rootDir, encoding: 'utf8' }).trim();
  const put = (name, value) => {
    const path = join(rootDir, name);
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value));
  };
  const source = JSON.parse(readFileSync('upstream/manifest.json')).sources.find(s => s.sync === 'daily');
  const sha = 'b'.repeat(40);
  put('.gitignore', '_tmp/\ninbox/\n');
  put('upstream/manifest.json', { sources: [source] });
  put('upstream/state.json', { sources: { [source.id]: { sha: 'a'.repeat(40) } } });
  put('docs/official/snapshot.json', { fetched_at: new Date().toISOString(), articles: [] });
  cpSync('docs/spec/00-overview.md', join(rootDir, 'docs/spec/00-overview.md'));
  git('init', '-q', '-b', 'main');
  git('add', '.');
  git('-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'seed');
  const remote = join(dir, 'origin.git');
  git('clone', '-q', '--bare', '.', remote);
  git('remote', 'add', 'origin', remote);
  git('fetch', '-q', 'origin');
  const sample = JSON.parse(readFileSync('data/cards/bloginya-sref-p01.jsonl', 'utf8').split('\n')[0]);
  const cards = Array.from({ length: 10 }, (_, i) => ({
    ...sample, id: 'sample-' + i, preview: null, source: { ...sample.source, repo: source.repo, sha },
  }));
  const run = failed => runPrecheck({
    rootDir, skipRemoteInbox: true, localInboxDir: null, privateCounts: { pending: 0, failed: 0 },
    tokenProvider: () => 'fixture', apiFetcher: () => ({ object: { sha } }),
    docsFetcher: () => '{"articles":[]}', testRunner: () => ({ status: 0 }),
    syncBatch: async () => {
      put('upstream/state.json', { sources: { [source.id]: { sha } } });
      put('data/cards/' + source.id + '.jsonl', cards.map(c => JSON.stringify(c)).join('\n') + '\n');
      put('data/preview-queue.json', { items: cards.map(({ id }) => ({
        source_id: source.id, source_sha: sha, card_id: id, bucket: 'styles',
        filename: id + '.jpg', source_url: raw + '/' + id,
      })) });
      return { summary: [{ id: source.id, sha, status: 'updated' }], errors: [] };
    },
    galleryBuilder: opts => buildGallery({ ...opts,
      downloader: async (url, target) => {
        if (Number(url.at(-1)) < failed) throw new Error('HTTP 503: ' + target);
        writeFileSync(target, 'image');
      },
      compressor: async (input, output) => {
        cpSync(input, output);
        return { width: 512, height: 512, bytes: 5 };
      },
    }),
  });
  const show = path => git('--git-dir=' + remote, 'show', 'main:' + path);
  return { run, show, source, sha, git, remote };
}

test('#54 单图失败仍推送同源文字和九张图，下轮无上游更新也能补齐', async t => {
  const { run, show, source, sha, git, remote } = await galleryDaily(t);
  const { report } = await run(1);
  assert.equal(report.push.pushed, true, report.wake_reasons.join(','));
  assert.equal(report.status, 'SILENT_OK');
  assert.equal(JSON.parse(show('upstream/state.json')).sources[source.id].sha, sha);
  const cards = () => show('data/cards/' + source.id + '.jsonl').split('\n').map(JSON.parse);
  assert.equal(cards().length, 10);
  assert.equal(cards()[0].preview, null);
  const manifest = () => JSON.parse(show('media/manifest.json'));
  const [retry] = manifest().pending_retries;
  assert.equal(retry.attempts, 1);
  assert.equal(retry.reason, 'HTTP 503');
  assert.equal(retry.card_id, 'sample-0');
  assert.equal(Object.keys(manifest().files).length, 9);
  for (let i = 1; i < 10; i++) assert.equal(show('media/styles/sample-' + i + '.jpg'), 'image');
  const gallery = () => git('--git-dir=' + remote, 'ls-tree', '-r', '--name-only', 'main', 'docs/gallery')
    .split('\n').map(show).join('\n');
  assert.doesNotMatch(gallery(), /sample-0\.jpg/);
  assert.equal((await run(0)).report.push.pushed, true);
  assert.deepEqual(manifest().pending_retries, []);
  assert.match(gallery(), /sample-0\.jpg/);
});

test('#54 同图第三轮失败或单轮超过两张才唤醒', async t => {
  const { run } = await galleryDaily(t);
  for (let i = 0; i < 2; i++) assert.equal((await run(2)).report.status, 'SILENT_OK');
  const check = (report, count, attempts) => {
    assert.equal(report.status, 'WAKE');
    assert.equal(report.push.pushed, false);
    for (let i = 0; i < count; i++) {
      assert.match(report.wake_reasons.join(','), new RegExp('sample-' + i + '.*连续' + attempts + '轮'));
    }
  };
  check((await run(2)).report, 2, 3);
  check((await (await galleryDaily(t)).run(3)).report, 3, 1);
});
