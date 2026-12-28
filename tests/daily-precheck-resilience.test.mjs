import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import * as common from '../scripts/lib/common.mjs';

import { syncUpstreams } from '../scripts/sync-upstream.mjs';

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
