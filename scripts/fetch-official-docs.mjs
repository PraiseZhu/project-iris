#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  OFFICIAL_SNAPSHOT_PATH, ROOT_DIR, curlText, todayShanghai,
} from './lib/common.mjs';

const DOCS_API_URL = 'https://docs.midjourney.com/hc/api/v2/en-us/articles.json?per_page=100';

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

export function fetchOfficialDocsSnapshot({ rootDir = ROOT_DIR, force = false } = {}) {
  const snapPath = join(rootDir, 'docs/official/snapshot.json');
  const prev = existsSync(snapPath) ? JSON.parse(readFileSync(snapPath, 'utf8')) : null;
  const today = todayShanghai();

  if (!force && prev?.fetched_at) {
    const prevDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date(prev.fetched_at));
    if (prevDate === today) {
      return {
        skipped: true,
        reason: `今日（${today}）已拉取过官方文档快照（限每日最多 1 次）`,
        changed: false,
        previous_sha256: prev.overall_sha256,
        current_sha256: prev.overall_sha256,
        changed_articles: [],
      };
    }
  }

  const all = [];
  let url = DOCS_API_URL;
  while (url) {
    const body = curlText(url, { timeoutSec: 30, allowDocs: true });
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

  return {
    skipped: false,
    changed,
    previous_sha256: prev?.overall_sha256 || null,
    current_sha256: overallHash,
    article_count: index.length,
    changed_articles: changedArticles,
  };
}

function main() {
  const force = process.argv.includes('--force');
  const res = fetchOfficialDocsSnapshot({ force });
  console.log(JSON.stringify(res, null, 2));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main();
}
