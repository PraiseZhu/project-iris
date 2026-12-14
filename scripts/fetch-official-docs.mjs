#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ROOT_DIR, curlText, isAllowedOfficialDocsUrl, todayShanghai,
} from './lib/common.mjs';

const DOCS_API_URL = 'https://docs.midjourney.com/hc/api/v2/en-us/articles.json?per_page=100';
const MAX_DOC_PAGES = 20;

export function htmlToPlainText(html = '') {
  return String(html || '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<img[^>]*>/gi, '')
    .replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (_, n, t) => `\n${'#'.repeat(Number(n))} ${t.replace(/<[^>]+>/g, '').trim()}\n`)
    .replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_, t) => `- ${t.replace(/<[^>]+>/g, '').trim()}\n`)
    .replace(/<tr[^>]*>([\s\S]*?)<\/tr>/gi, (_, t) => `${t.replace(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi, (__, c) => `| ${c.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()} `)}|\n`)
    .replace(/<(?:p|div|br|hr|blockquote|pre)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function slugify(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
}

function getLockFilePath(rootDir, shanghaiDate) {
  return join(rootDir, '_tmp/official-docs-lock', `${shanghaiDate}.json`);
}

function acquireDailyLock(rootDir, shanghaiDate) {
  const lockPath = getLockFilePath(rootDir, shanghaiDate);
  mkdirSync(join(rootDir, '_tmp/official-docs-lock'), { recursive: true });
  const payload = {
    date: shanghaiDate,
    status: 'in_progress',
    pid: process.pid,
    started_at: new Date().toISOString(),
  };
  try {
    writeFileSync(lockPath, `${JSON.stringify(payload, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' });
    return { acquired: true, lockPath, existing: null };
  } catch (e) {
    if (e?.code !== 'EEXIST') throw e;
    let existing = null;
    try {
      existing = JSON.parse(readFileSync(lockPath, 'utf8'));
    } catch { /* ignore unreadable lock */ }
    return { acquired: false, lockPath, existing };
  }
}

function updateDailyLock(lockPath, patch) {
  let prev = {};
  try {
    prev = JSON.parse(readFileSync(lockPath, 'utf8'));
  } catch { /* ignore */ }
  writeFileSync(lockPath, `${JSON.stringify({ ...prev, ...patch }, null, 2)}\n`, 'utf8');
}

export function fetchOfficialDocsSnapshot({
  rootDir = ROOT_DIR,
  fetcher = (url) => curlText(url, { timeoutSec: 30, allowDocs: true }),
  nowDate = todayShanghai(),
} = {}) {
  const snapPath = join(rootDir, 'docs/official/snapshot.json');
  const prev = existsSync(snapPath) ? JSON.parse(readFileSync(snapPath, 'utf8')) : null;
  const today = nowDate;

  if (prev?.fetched_at) {
    const prevDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date(prev.fetched_at));
    if (prevDate === today) {
      return {
        skipped: true,
        reason: `今日（${today}）已拉取过官方文档快照（限每日最多 1 次，不可绕过）`,
        changed: false,
        previous_sha256: prev.overall_sha256,
        current_sha256: prev.overall_sha256,
        changed_articles: [],
      };
    }
  }

  // Atomically claim the single daily attempt BEFORE sending any network request.
  const lock = acquireDailyLock(rootDir, today);
  if (!lock.acquired) {
    const st = lock.existing?.status || 'locked';
    const detail = st === 'failed'
      ? `今日（${today}）官方文档快照拉取已尝试并失败（${lock.existing?.error || '未知错误'}），按每日最多 1 次规则不再重拉`
      : `今日（${today}）已有官方文档快照拉取任务（状态=${st}），按每日最多 1 次规则跳过`;
    return {
      skipped: true,
      failed_earlier_today: st === 'failed',
      reason: detail,
      changed: false,
      previous_sha256: prev?.overall_sha256 || null,
      current_sha256: prev?.overall_sha256 || null,
      changed_articles: [],
    };
  }

  try {
    const all = [];
    const seenUrls = new Set();
    let url = DOCS_API_URL;
    let pageCount = 0;

    while (url) {
      if (!isAllowedOfficialDocsUrl(url)) {
        throw new Error(`官方文档分页地址越出白名单范围：${url}`);
      }
      if (seenUrls.has(url)) {
        throw new Error(`官方文档分页出现循环地址：${url}`);
      }
      pageCount += 1;
      if (pageCount > MAX_DOC_PAGES) {
        throw new Error(`官方文档分页超过上限（${MAX_DOC_PAGES} 页）`);
      }
      seenUrls.add(url);
      const body = fetcher(url);
      const data = JSON.parse(body);
      all.push(...(data.articles || []));
      url = data.next_page || null;
    }

    const articles = all.filter((a) => !a.draft).sort((a, b) => Number(a.id) - Number(b.id));
    const prevMap = new Map((prev?.articles || []).map((a) => [String(a.id), a]));

    const articlesDir = join(rootDir, 'docs/official/articles');
    mkdirSync(articlesDir, { recursive: true });

    const index = [];
    const combined = [];
    const changedArticles = [];

    for (const a of articles) {
      const text = htmlToPlainText(a.body || '');
      const hash = createHash('sha256').update(`${a.title}\n${text}`).digest('hex');
      const file = `articles/${a.id}-${slugify(a.title)}.md`;
      const prevItem = prevMap.get(String(a.id));
      if (!prevItem || prevItem.sha256 !== hash) {
        changedArticles.push({ id: a.id, title: a.title, updated_at: a.updated_at });
        const content = [
          `# ${a.title}`,
          '',
          `- id: ${a.id}`,
          `- updated_at: ${a.updated_at}`,
          `- html_url: ${a.html_url}`,
          `- sha256: ${hash}`,
          '',
          text,
          '',
        ].join('\n');
        writeFileSync(join(rootDir, 'docs/official', file), content, 'utf8');
      }
      index.push({ id: a.id, title: a.title, updated_at: a.updated_at, html_url: a.html_url, file, sha256: hash });
      combined.push(`${a.id}:${hash}`);
    }

    const overallHash = createHash('sha256').update(combined.join('\n')).digest('hex');
    const changed = !prev || prev.overall_sha256 !== overallHash;

    const snapshot = {
      source: 'https://docs.midjourney.com/hc/api/v2/en-us/articles.json',
      fetched_at: new Date().toISOString(),
      article_count: index.length,
      overall_sha256: overallHash,
      articles: index,
    };
    writeFileSync(snapPath, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');
    updateDailyLock(lock.lockPath, {
      status: 'succeeded',
      finished_at: new Date().toISOString(),
      pages: pageCount,
      article_count: index.length,
      changed,
    });

    return {
      skipped: false,
      changed,
      pages: pageCount,
      previous_sha256: prev?.overall_sha256 || null,
      current_sha256: overallHash,
      article_count: index.length,
      changed_articles: changedArticles,
    };
  } catch (e) {
    updateDailyLock(lock.lockPath, {
      status: 'failed',
      failed_at: new Date().toISOString(),
      error: String(e?.message || e).slice(0, 240),
    });
    throw e;
  }
}

function main() {
  if (process.argv.includes('--force')) {
    console.error('[fetch-official-docs] 拒绝 --force：按 MJ 合规约束每日最多允许拉取 1 次官方文档快照，不允许绕过');
    process.exit(1);
  }
  const res = fetchOfficialDocsSnapshot();
  console.log(JSON.stringify(res, null, 2));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main();
}
