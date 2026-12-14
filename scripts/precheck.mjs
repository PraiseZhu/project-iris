#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import {
  cpSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ROOT_DIR, getIrisAppToken, ghApiJson, loadManifest, loadState,
} from './lib/common.mjs';
import { fetchOfficialDocsSnapshot } from './fetch-official-docs.mjs';
import { syncUpstreams } from './sync-upstream.mjs';
import { buildGallery } from './build-gallery.mjs';
import { checkNoMjViolations } from './check-no-mj.mjs';
import { checkReadmeAndMedia } from './check-readme.mjs';
import { validateManifestObject } from './validate-manifest.mjs';
import { validateDataDir } from './validate-cards.mjs';

const REMOTE_HOSTS = ['m1-max', 'm2-air', 'm3max'];
const REMOTE_INBOX_REL = 'AI-Agent/Claude/projects/Project Iris/inbox';

function runGit(args, { cwd = ROOT_DIR, env = process.env, timeout = 60_000 } = {}) {
  return spawnSync('git', args, { cwd, env, encoding: 'utf8', timeout });
}

function includePathPrefix(pattern) {
  const clean = String(pattern || '').replace(/\*.*$/, '').replace(/\/+$/, '');
  return clean || null;
}

export function checkDailyUpstreamChanges({ rootDir = ROOT_DIR } = {}) {
  const manifest = loadManifest(join(rootDir, 'upstream/manifest.json'));
  const state = loadState(join(rootDir, 'upstream/state.json'));
  const changed = [];
  const errors = [];

  for (const s of manifest.sources.filter((x) => x.sync === 'daily')) {
    try {
      const branch = s.default_branch || 'main';
      const prevSha = state.sources?.[s.id]?.sha || null;
      const ref = ghApiJson(`repos/${s.repo}/git/ref/heads/${branch}`);
      const headSha = ref?.object?.sha || null;
      if (!headSha || headSha === prevSha) continue;

      const prefixes = [...new Set(s.include.map(includePathPrefix).filter(Boolean))];
      if (!prevSha || prefixes.length === 0) {
        changed.push({ id: s.id, repo: s.repo, prevSha, latestSha: headSha });
        continue;
      }

      // Compare prevSha...headSha and only trigger when files under include prefixes changed
      let touched = true;
      try {
        const cmp = ghApiJson(`repos/${s.repo}/compare/${prevSha}...${headSha}`);
        const files = (cmp.files || []).map((f) => f.filename || '');
        touched = files.some((f) => prefixes.some((p) => f === p || f.startsWith(`${p}/`)));
      } catch {
        // Fallback: if compare fails (force-push / huge diff), treat as changed
        touched = true;
      }

      if (touched) {
        changed.push({ id: s.id, repo: s.repo, prevSha, latestSha: headSha });
      }
    } catch (e) {
      errors.push(`检查上游 ${s.id} 失败：${e.message.slice(0, 140)}`);
    }
  }
  return { changed, errors };
}

export function collectInboxes({ rootDir = ROOT_DIR, skipRemote = false } = {}) {
  const destInbox = join(rootDir, 'inbox');
  mkdirSync(destInbox, { recursive: true });
  const collected = [];
  const warnings = [];

  // 1. Local M4 PRO clone inbox (if distinct from rootDir)
  const localIrisInbox = join(homedir(), REMOTE_INBOX_REL);
  if (existsSync(localIrisInbox) && localIrisInbox !== destInbox) {
    for (const name of readdirSync(localIrisInbox)) {
      if (name.startsWith('.')) continue;
      const src = join(localIrisInbox, name);
      const dst = join(destInbox, name);
      cpSync(src, dst, { recursive: true });
      if (existsSync(dst)) {
        rmSync(src, { recursive: true, force: true });
        collected.push({ host: 'm4-pro', item: name });
      }
    }
  }

  // 2. Remote Macs via SSH (only delete source after verified copy)
  if (!skipRemote) {
    for (const host of REMOTE_HOSTS) {
      const listRes = spawnSync(
        'ssh',
        ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', host,
          `d="$HOME/${REMOTE_INBOX_REL}"; if [ -d "$d" ]; then ls -1A "$d"; fi`],
        { encoding: 'utf8', timeout: 15_000 },
      );
      if (listRes.error || listRes.status !== 0) {
        // Offline laptop is normal — skip quietly
        continue;
      }
      const items = (listRes.stdout || '').split(/\r?\n/).map((x) => x.trim()).filter((x) => x && !x.startsWith('.'));
      for (const item of items) {
        const dst = join(destInbox, item);
        const tarRes = spawnSync(
          'sh',
          ['-c', `ssh -o BatchMode=yes -o ConnectTimeout=5 "$1" "tar -C \\"\\$HOME/${REMOTE_INBOX_REL}\\" -cf - -- \\"$2\\"" | tar -C "$3" -xf -`,
            '_', host, item, destInbox],
          { encoding: 'utf8', timeout: 45_000 },
        );
        if (tarRes.status === 0 && existsSync(dst)) {
          const rmRes = spawnSync(
            'ssh',
            ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', host,
              `rm -rf -- "$HOME/${REMOTE_INBOX_REL}/${item}"`],
            { encoding: 'utf8', timeout: 15_000 },
          );
          if (rmRes.status !== 0) {
            warnings.push(`已收取 ${host}/${item}，但远端清理失败`);
          }
          collected.push({ host, item });
        } else {
          warnings.push(`收取 ${host}/${item} 失败`);
        }
      }
    }
  }

  // Count all pending items currently sitting in destInbox
  const pending = readdirSync(destInbox).filter((n) => !n.startsWith('.'));
  return { collected, pending, warnings };
}

function pushWithAppToken(rootDir, commitMessage) {
  const statusRes = runGit(['status', '--porcelain'], { cwd: rootDir });
  if (!statusRes.stdout.trim()) return { pushed: false, sha: null };

  const addRes = runGit(['add', '-A'], { cwd: rootDir });
  if (addRes.status !== 0) throw new Error(`git add 失败：${addRes.stderr}`);

  const commitRes = runGit(
    ['-c', 'user.name=PraiseBuild[bot]', '-c', 'user.email=290989140+PraiseZhu@users.noreply.github.com',
      'commit', '-m', commitMessage],
    { cwd: rootDir },
  );
  if (commitRes.status !== 0) throw new Error(`git commit 失败：${commitRes.stderr}`);

  const sha = runGit(['rev-parse', '--short', 'HEAD'], { cwd: rootDir }).stdout.trim();
  const token = getIrisAppToken({ owner: 'PraiseZhu', repo: 'project-iris' });
  const authHeader = `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`;

  const pushRes = runGit(
    ['-c', `http.https://github.com/.extraheader=${authHeader}`, 'push', 'origin', 'HEAD:main'],
    { cwd: rootDir, timeout: 90_000 },
  );
  if (pushRes.status !== 0) {
    throw new Error(`App token 推送失败：${(pushRes.stderr || '').slice(0, 200)}`);
  }
  return { pushed: true, sha };
}

export async function runPrecheck({
  rootDir = ROOT_DIR,
  skipPull = false,
  skipRemoteInbox = false,
  skipPush = false,
  reportPath = null,
} = {}) {
  const startedAt = new Date().toISOString();
  const wakeReasons = [];
  const actions = [];

  // Mint PraiseBuild App token once for headless git pull / gh api / push
  let appToken = null;
  if (!skipPull || !skipPush) {
    try {
      appToken = getIrisAppToken({ owner: 'PraiseZhu', repo: 'project-iris' });
      process.env.GH_TOKEN = appToken;
    } catch (e) {
      wakeReasons.push(`PraiseBuild App 令牌获取失败：${e.message.slice(0, 160)}`);
    }
  }

  // 1. ff-only pull
  if (!skipPull && appToken) {
    const authHeader = `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${appToken}`).toString('base64')}`;
    const pull = runGit(
      ['-c', `http.https://github.com/.extraheader=${authHeader}`, 'pull', '--ff-only', 'origin', 'main'],
      { cwd: rootDir },
    );
    if (pull.status !== 0) {
      wakeReasons.push(`git pull --ff-only 失败：${(pull.stderr || '').trim().slice(0, 160)}`);
    } else {
      actions.push('ff-only pull 正常');
    }
  }

  // 2. Check daily upstream changes
  const upstreamCheck = checkDailyUpstreamChanges({ rootDir });
  for (const err of upstreamCheck.errors) wakeReasons.push(err);

  // 3. Check docs.midjourney.com text snapshot (max 1/day)
  let docsResult = { skipped: false, changed: false, changed_articles: [] };
  try {
    docsResult = fetchOfficialDocsSnapshot({ rootDir, force: false });
    if (docsResult.changed) {
      const titles = (docsResult.changed_articles || []).slice(0, 8).map((a) => a.title).join('、');
      wakeReasons.push(`官方文档变更（${docsResult.changed_articles.length} 篇：${titles}），请评估更新 docs/spec 并开 PR`);
    }
  } catch (e) {
    wakeReasons.push(`官方文档快照拉取失败：${e.message.slice(0, 160)}`);
  }

  // 4. Collect inbox across Macs
  const inboxResult = collectInboxes({ rootDir, skipRemote: skipRemoteInbox });
  if (inboxResult.pending.length > 0) {
    wakeReasons.push(`inbox 有 ${inboxResult.pending.length} 条待整理实测件（${inboxResult.pending.slice(0, 5).join(', ')}），需打标、写评语并决定是否上「我的实测」`);
  }

  // 5. Sync upstream & rebuild gallery when daily upstream changed
  if (upstreamCheck.changed.length > 0) {
    const ids = upstreamCheck.changed.map((c) => c.id);
    actions.push(`检测到 ${ids.length} 个日常上游变更：${ids.join(', ')}`);
    const syncRes = await syncUpstreams({ onlyDaily: true, rootDir });
    if (syncRes.errors.length > 0) {
      wakeReasons.push(`上游解析失败（结构可能变化）：${syncRes.errors.join('；')}`);
    } else {
      const galRes = await buildGallery({ rootDir });
      actions.push(`画廊刷新完成：新增下载 ${galRes.downloaded} 张，总计 ${galRes.totalMediaCount} 张（${galRes.totalMediaMB} MB）`);
    }
  }

  // 6. Run validations & tests
  const manifest = loadManifest(join(rootDir, 'upstream/manifest.json'));
  const mErrs = validateManifestObject(manifest);
  const cRes = validateDataDir(rootDir);
  const mjRes = checkNoMjViolations(rootDir);
  const rdRes = checkReadmeAndMedia(rootDir);

  if (mErrs.length > 0) wakeReasons.push(`清单校验失败：${mErrs[0]}`);
  if (cRes.errors.length > 0) wakeReasons.push(`资源卡校验失败：${cRes.errors[0]}`);
  if (mjRes.errors.length > 0) wakeReasons.push(`MJ 条款门禁失败：${mjRes.errors[0]}`);
  if (rdRes.errors.length > 0) wakeReasons.push(`README / 媒体上限校验失败：${rdRes.errors[0]}`);

  if (wakeReasons.length === 0) {
    const testRes = spawnSync('npm', ['test'], { cwd: rootDir, encoding: 'utf8', timeout: 120_000 });
    if (testRes.status !== 0) {
      wakeReasons.push(`npm test 未通过：${(testRes.stderr || testRes.stdout || '').trim().slice(-240)}`);
    }
  }

  // 7. Mechanical commit & push with App token if clean & no wake reasons
  let pushResult = { pushed: false, sha: null };
  if (wakeReasons.length === 0 && !skipPush) {
    try {
      pushResult = pushWithAppToken(rootDir, 'chore(iris): daily upstream sync & gallery rebuild');
      if (pushResult.pushed) actions.push(`已用 PraiseBuild App 推送 main (${pushResult.sha})`);
    } catch (e) {
      wakeReasons.push(e.message);
    }
  }

  const status = wakeReasons.length > 0 ? 'WAKE' : 'SILENT_OK';
  const report = {
    schema_version: 1,
    status,
    started_at: startedAt,
    finished_at: new Date().toISOString(),
    upstream_changed: upstreamCheck.changed,
    docs_changed: docsResult.changed,
    inbox_collected: inboxResult.collected,
    inbox_pending: inboxResult.pending,
    push: pushResult,
    actions,
    wake_reasons: wakeReasons,
  };

  if (reportPath) {
    mkdirSync(join(reportPath, '..'), { recursive: true });
    writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  }

  return { exitCode: wakeReasons.length > 0 ? 0 : 2, report };
}

async function main() {
  const args = process.argv.slice(2);
  const skipPull = args.includes('--skip-pull');
  const skipRemoteInbox = args.includes('--skip-remote-inbox');
  const skipPush = args.includes('--skip-push');
  const rpIdx = args.indexOf('--report');
  const reportPath = rpIdx >= 0 ? args[rpIdx + 1] : null;

  const { exitCode, report } = await runPrecheck({
    skipPull,
    skipRemoteInbox,
    skipPush,
    reportPath,
  });

  if (exitCode === 2) {
    console.log(`Project Iris 每日预检通过（${report.actions.join('；') || '无上游变动'}）`);
    console.log('CINDY_PRECHECK_OK');
  } else {
    console.log('Project Iris 每日预检需要伙伴处理，原因如下：');
    for (const r of report.wake_reasons) console.log(`- ${r}`);
  }
  process.exit(exitCode);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main();
}
