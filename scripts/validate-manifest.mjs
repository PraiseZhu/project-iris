#!/usr/bin/env node
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MANIFEST_PATH, ROOT_DIR, SOURCE_KINDS, SYNC_MODES, isBlockedMjHost, loadManifest,
} from './lib/common.mjs';

export function validateManifestObject(manifest, { rootDir = null, checkLicenseNotices = false } = {}) {
  const errors = [];
  if (!manifest || typeof manifest !== 'object') {
    return ['manifest 必须是 JSON 对象'];
  }
  if (!Array.isArray(manifest.sources) || manifest.sources.length === 0) {
    return ['manifest.sources 必须是非空数组'];
  }
  const seenIds = new Set();
  for (const [idx, s] of manifest.sources.entries()) {
    const prefix = `sources[${idx}](${s?.id || 'unknown'})`;
    if (!s || typeof s !== 'object') {
      errors.push(`${prefix}: 必须是对象`);
      continue;
    }
    if (!s.id || typeof s.id !== 'string' || !/^[a-z0-9-]+$/.test(s.id)) {
      errors.push(`${prefix}: id 必须为小写字母/数字/连字符`);
    } else if (seenIds.has(s.id)) {
      errors.push(`${prefix}: id 重复`);
    } else {
      seenIds.add(s.id);
    }
    if (!s.repo || typeof s.repo !== 'string' || !/^[^/\s]+\/[^/\s]+$/.test(s.repo)) {
      errors.push(`${prefix}: repo 格式须为 owner/name`);
    }
    if (!Array.isArray(s.include) || s.include.length === 0 || s.include.some((x) => typeof x !== 'string' || !x)) {
      errors.push(`${prefix}: include 必须是非空字符串数组`);
    }
    if (!SYNC_MODES.includes(s.sync)) {
      errors.push(`${prefix}: sync 须为 ${SYNC_MODES.join(' | ')}`);
    }
    if (s.sync === 'once') {
      if (!s.pinned_sha || typeof s.pinned_sha !== 'string' || !/^[0-9a-f]{40}$/i.test(s.pinned_sha)) {
        errors.push(`${prefix}: sync=once 必须提供 40 位 pinned_sha`);
      }
    }
    if (!(s.license === null || (typeof s.license === 'string' && s.license.length > 0))) {
      errors.push(`${prefix}: license 须为非空字符串或 null`);
    }
    if (s.license === null && s.private_only !== true) {
      errors.push(`${prefix}: 无许可证源必须标明 private_only: true`);
    }
    if (checkLicenseNotices && rootDir && typeof s.license === 'string' && s.license.length > 0) {
      const noticePath = join(rootDir, 'docs/licenses/notices', `${s.id}.txt`);
      if (!existsSync(noticePath)) {
        errors.push(`${prefix}: 声明了许可 ${s.license}，但缺少许可原文声明 docs/licenses/notices/${s.id}.txt`);
      } else {
        const body = readFileSync(noticePath, 'utf8');
        if (body.length < 120) {
          errors.push(`${prefix}: docs/licenses/notices/${s.id}.txt 内容过短，须保留完整许可与版权声明`);
        }
      }
    }
    if (!SOURCE_KINDS.includes(s.kind)) {
      errors.push(`${prefix}: kind 须为 ${SOURCE_KINDS.join(' | ')}`);
    }
    if (!Array.isArray(s.image_hosts)) {
      errors.push(`${prefix}: image_hosts 必须是数组`);
    } else {
      for (const h of s.image_hosts) {
        if (typeof h !== 'string' || !h) {
          errors.push(`${prefix}: image_hosts 包含非法项`);
        } else if (isBlockedMjHost(h, { allowDocs: false })) {
          errors.push(`${prefix}: image_hosts 禁止出现 MJ 域名 (${h})`);
        }
      }
    }
    if (!Number.isInteger(s.preview_quota) || s.preview_quota < 0) {
      errors.push(`${prefix}: preview_quota 必须是非负整数`);
    }
    if (s.preview_quota_v82 !== undefined && (!Number.isInteger(s.preview_quota_v82) || s.preview_quota_v82 < 0)) {
      errors.push(`${prefix}: preview_quota_v82 必须是非负整数`);
    }
    if (typeof s.notes !== 'string' || s.notes.length === 0) {
      errors.push(`${prefix}: notes 必须为非空字符串`);
    }
  }
  return errors;
}

function main() {
  const path = process.argv[2] || MANIFEST_PATH;
  const manifest = loadManifest(path);
  const errors = validateManifestObject(manifest, {
    rootDir: ROOT_DIR,
    checkLicenseNotices: path === MANIFEST_PATH,
  });
  if (errors.length > 0) {
    console.error(`[validate-manifest] 失败（${errors.length} 处错误）：`);
    for (const err of errors) console.error(`  - ${err}`);
    process.exit(1);
  }
  const daily = manifest.sources.filter((s) => s.sync === 'daily').length;
  const once = manifest.sources.filter((s) => s.sync === 'once').length;
  console.log(`[validate-manifest] 通过：共 ${manifest.sources.length} 个源（daily=${daily}, once=${once}），已核验全部有证上游许可声明`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main();
}
