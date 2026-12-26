#!/usr/bin/env node
import { randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CARD_TYPES, ROOT_DIR, detectModelVersion, extractParamsFromPrompt, loadAllCards, todayShanghai,
} from './lib/common.mjs';
import { TIPS_GUIDE_PATH, VALID_TIP_VERDICTS, extractMjTips } from './tips.mjs';
import { sharedEvidence } from './lib/media-recipe-source.mjs';
import { loadKitSafe, resolveKitChannel } from './kits.mjs';

const VALID_CHANNELS = new Set(['mivo', 'mj-web']);
const VALID_TIP_VERDICT_SET = new Set(VALID_TIP_VERDICTS);
const MIVO_ENGINE_RE = /^(?:\d+(?:\.\d+)?|niji\d+)$/;

function inferModelFromEngine(engine, prompt) {
  const s = String(engine || '').trim().toLowerCase();
  if (s === '8.2' || s.startsWith('8')) return 'v8';
  if (s.startsWith('9')) return 'v9';
  if (s.startsWith('7')) return 'v7';
  if (/^niji\s*8$/.test(s)) return 'niji8';
  return detectModelVersion(prompt, 'unknown');
}

function sanitizeSlug(s) {
  return String(s || 'host').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'host';
}

export function createInboxEntry(
  {
    prompt,
    params = '',
    imagePath = null,
    note = '',
    rating = null,
    tags = [],
    type = 'prompt',
    model = null,
    mjJobUrl = null,
    device = null,
    channel, confirmed = false, sourceKind = null,
    engine = null,
    mivoTask = null,
    mivoAsset = null,
    card = null,
    tip = null,
    verdict = null,
    kit = null,
  },
  { rootDir = ROOT_DIR, tipsPath = null, kitsDir = null } = {},
) {
  if (!prompt || typeof prompt !== 'string' || !prompt.trim()) {
    throw new Error('缺少 --prompt');
  }
  const resolvedChannel = channel || 'mj-web';
  if (!VALID_CHANNELS.has(resolvedChannel)) {
    throw new Error(`非法 --channel：${resolvedChannel}（仅支持 mivo | mj-web）`);
  }
  const resolvedEngine = engine !== null && engine !== undefined && String(engine).trim()
    ? String(engine).trim()
    : null;
  const resolvedMivoTask = mivoTask !== null && mivoTask !== undefined && String(mivoTask).trim()
    ? String(mivoTask).trim()
    : null;
  const resolvedMivoAsset = mivoAsset !== null && mivoAsset !== undefined && String(mivoAsset).trim()
    ? String(mivoAsset).trim()
    : null;
  const resolvedCard = card !== null && card !== undefined && String(card).trim()
    ? String(card).trim()
    : null;

  const tipProvided = tip !== null && tip !== undefined;
  const verdictProvided = verdict !== null && verdict !== undefined;
  let resolvedTip = null;
  let resolvedVerdict = null;
  if (tipProvided !== verdictProvided) {
    throw new Error('--tip 与 --verdict 必须同时提供');
  }
  if (tipProvided && verdictProvided) {
    resolvedTip = String(tip).trim();
    resolvedVerdict = String(verdict).trim();
    if (!resolvedTip) {
      throw new Error('--tip 不能为空');
    }
    if (!VALID_TIP_VERDICT_SET.has(resolvedVerdict)) {
      throw new Error(`非法 --verdict：${resolvedVerdict || '(空)'}（仅支持 ${VALID_TIP_VERDICTS.join(' | ')}）`);
    }
    const effectiveTipsPath = tipsPath
      || (existsSync(join(rootDir, 'docs/guide/tips.md')) ? join(rootDir, 'docs/guide/tips.md') : TIPS_GUIDE_PATH);
    const tipsData = extractMjTips(effectiveTipsPath);
    const tipExists = (tipsData.tips || []).some((t) => t.id === resolvedTip);
    if (!tipExists) {
      throw new Error(`找不到选用建议编号：${resolvedTip}`);
    }
  }

  if (resolvedChannel === 'mivo') {
    if (!resolvedEngine) throw new Error('--channel mivo 时必须提供 --engine <版本>');
    if (!MIVO_ENGINE_RE.test(resolvedEngine)) {
      throw new Error(`--channel mivo 时 --engine 格式非法（收到「${resolvedEngine}」）：填纯版本号，如 8.2`);
    }
    if (!resolvedMivoTask) throw new Error('--channel mivo 时必须提供 --mivo-task <uuid>');
  }
  if (resolvedCard) {
    const existsCard = loadAllCards(rootDir).some((c) => c.id === resolvedCard);
    if (!existsCard) {
      throw new Error(`找不到资源卡 ID：${resolvedCard}`);
    }
  }

  let resolvedKit = null;
  if (kit !== null && kit !== undefined) {
    const kitStr = String(kit).trim();
    if (!kitStr) {
      throw new Error('--kit 不能为空');
    }
    const kitRes = loadKitSafe(kitStr, { rootDir, kitsDir, allowPath: false });
    if (!kitRes.ok) {
      throw new Error(kitRes.errors[0]);
    }
    const match = resolveKitChannel(kitRes.kit, { channel: resolvedChannel, versionKey: resolvedEngine });
    if (!match.ok) throw new Error(match.error);
    resolvedKit = kitRes.kit.id;
  }

  if (confirmed !== true || sourceKind !== 'native') throw new Error('只收已确认的原生成图，请提供 --confirmed --source-kind native');
  if (!channel || !resolvedEngine || !MIVO_ENGINE_RE.test(resolvedEngine)) throw new Error('须明确实际 --channel 和 --engine');
  const uuid = '[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}';
  if (resolvedChannel === 'mivo') {
    if (mjJobUrl || !new RegExp('^' + uuid + '$', 'i').test(resolvedMivoTask)) throw new Error('请核对 Mivo 任务来源');
  } else if (resolvedMivoTask || resolvedMivoAsset || typeof mjJobUrl !== 'string'
    || !new RegExp('^https://www[.]midjourney[.]com/jobs/' + uuid + '$', 'i').test(mjJobUrl)) {
    throw new Error('请提供本次网页成图的 --mj-job-url');
  }
  const resolvedType = CARD_TYPES.includes(type) ? type : 'prompt';
  const date = todayShanghai();
  const host = sanitizeSlug(device || hostname().split('.')[0]);
  const shortId = randomBytes(4).toString('hex');
  const folderName = `${date}-${host}-${shortId}`;
  const inboxRoot = join(rootDir, 'inbox');
  mkdirSync(inboxRoot, { recursive: true });
  const entryDir = join(inboxRoot, folderName);
  const stagingDir = join(inboxRoot, `.staging-${folderName}-${process.pid}-${randomBytes(3).toString('hex')}`);
  mkdirSync(stagingDir, { recursive: true });

  try {
    let savedImage = null;
    if (imagePath) {
      if (!existsSync(imagePath)) {
        throw new Error(`找不到本地图片文件：${imagePath}`);
      }
      const ext = extname(imagePath) || '.jpg';
      const destName = `output${ext.toLowerCase()}`;
      copyFileSync(imagePath, join(stagingDir, destName));
      savedImage = destName;
    }

    const parsed = extractParamsFromPrompt(prompt);
    const finalParams = params || parsed.params;
    const modelVersion = inferModelFromEngine(resolvedEngine, prompt);
    if (model && model !== modelVersion) throw new Error('--model 与实际 --engine 不符');
    const entry = {
      schema_version: 1,
      id: `mine-${folderName}`,
      created_at: new Date().toISOString(),
      verified_at: date, confirmed, source_kind: sourceKind,
      device: host,
      type: resolvedType,
      model_version: modelVersion,
      text: parsed.body || prompt.trim(),
      params: finalParams,
      raw_prompt: prompt.trim(),
      image: savedImage,
      rating: rating !== null ? Number(rating) : null,
      note: String(note || ''),
      tags_zh: tags.filter((t) => /[\u4e00-\u9fff]/.test(t)),
      tags_en: tags.filter((t) => !/[\u4e00-\u9fff]/.test(t)),
      mj_job_url: mjJobUrl || null,
      channel: resolvedChannel,
      engine_version: resolvedEngine,
      mivo_task_id: resolvedMivoTask,
      mivo_asset_id: resolvedMivoAsset,
      card_id: resolvedCard,
      tip: resolvedTip,
      verdict: resolvedVerdict,
      kit: resolvedKit,
    };

    writeFileSync(join(stagingDir, 'entry.json'), `${JSON.stringify(entry, null, 2)}\n`, 'utf8');
    // Atomic publish: rename completed hidden staging directory to visible folder (#8)
    renameSync(stagingDir, entryDir);
    return { folderName, entryDir, entryPath: join(entryDir, 'entry.json'), entry };
  } catch (e) {
    rmSync(stagingDir, { recursive: true, force: true });
    throw e;
  }
}

function parseCli(argv) {
  const opts = { tags: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--prompt' && argv[i + 1]) opts.prompt = argv[++i];
    else if (a === '--confirmed') opts.confirmed = true;
    else if (a === '--source-kind') opts.sourceKind = argv[++i];
    else if (a === '--params' && argv[i + 1]) opts.params = argv[++i];
    else if (a === '--image' && argv[i + 1]) opts.imagePath = argv[++i];
    else if (a === '--note' && argv[i + 1]) opts.note = argv[++i];
    else if (a === '--rating' && argv[i + 1]) opts.rating = Number(argv[++i]);
    else if (a === '--tags' && argv[i + 1]) {
      opts.tags.push(...argv[++i].split(/[,，]/).map((x) => x.trim()).filter(Boolean));
    } else if (a === '--type' && argv[i + 1]) opts.type = argv[++i];
    else if (a === '--model' && argv[i + 1]) opts.model = argv[++i];
    else if (a === '--mj-job-url' && argv[i + 1]) opts.mjJobUrl = argv[++i];
    else if (a === '--device' && argv[i + 1]) opts.device = argv[++i];
    else if (a === '--channel' && argv[i + 1]) opts.channel = argv[++i];
    else if (a === '--engine' && argv[i + 1]) opts.engine = argv[++i];
    else if (a === '--mivo-task' && argv[i + 1]) opts.mivoTask = argv[++i];
    else if (a === '--mivo-asset' && argv[i + 1]) opts.mivoAsset = argv[++i];
    else if (a === '--card' && argv[i + 1]) opts.card = argv[++i];
    else if (a === '--tip') {
      if (i + 1 >= argv.length || argv[i + 1].startsWith('--')) {
        throw new Error('--tip 缺少建议编号');
      }
      opts.tip = argv[++i];
    } else if (a === '--verdict') {
      if (i + 1 >= argv.length || argv[i + 1].startsWith('--')) {
        throw new Error(`--verdict 缺少判定值（仅支持 ${VALID_TIP_VERDICTS.join(' | ')}）`);
      }
      opts.verdict = argv[++i];
    } else if (a === '--kit') {
      if (i + 1 >= argv.length || !argv[i + 1].trim() || argv[i + 1].startsWith('--')) {
        throw new Error('--kit 缺少风格套装编号');
      }
      opts.kit = argv[++i];
    } else if (a === '--kits-dir' || a.startsWith('--kits-dir=')) {
      throw new Error('intake 命令行不支持 --kits-dir，--kit 仅接受 data/kits/ 下的套装编号');
    } else throw new Error('未知选项或缺少参数');
  }
  return opts;
}

function main() {
  try {
    const opts = parseCli(process.argv.slice(2));
    const res = createInboxEntry(opts);
    console.log('[intake] 已写入本机 inbox');
    console.log(JSON.stringify(sharedEvidence(res.entry), null, 2));
  } catch (e) {
    console.error(`[intake] 失败：${e.message}`);
    process.exit(1);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main();
}
