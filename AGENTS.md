# Project Iris — Agent 入口指引

本仓库是 Midjourney 私有资源库（`PraiseZhu/project-iris`），面向 Cindy 内所有 agent 提供官方用法规范、机器可读校验规则、风格码与提示词索引、风格墙与视频帧墙。

> **合规红线**：仅自用，按各上游源许可使用（许可声明见 [docs/licenses/THIRD_PARTY_NOTICES.md](docs/licenses/THIRD_PARTY_NOTICES.md)），本仓必须保持私有。

## 1. 先读规范再写 Prompt

1. 总览、常用创作流程索引与机器可读规则：`docs/spec/00-overview.md`（含 `mj-rules` JSON 块，`preflight.mjs` 唯一规则来源）。
2. 按任务选读专题卡：
   - 图片参数（V9 默认、单任务出图数、双引号文字）：`docs/spec/01-image-params.md`
   - 风格码 / Profile / Moodboard / Style Creator：`docs/spec/02-style-reference.md`
   - 视频（Video V1 / `--end` 首尾帧）：`docs/spec/03-video.md`
   - 二次元（Niji 8）：`docs/spec/04-niji.md`
   - 编辑与迭代（V8.2 Edit Model / Describe / Variations / Remix）：`docs/spec/05-editor.md`
   - V9 已移除参数与常见坑：`docs/spec/06-removed-and-pitfalls.md`
3. 选用建议（经验参考，与官方规范分开放）：`docs/guide/tips.md`（含 `mj-tips` 机读块；预检只提示、不拦截，可用 `node scripts/tips.mjs report` 查看实测统计）。
4. 风格套装（按项目锁定分通道配方与用途画幅）：`docs/guide/kits.md`（套装文件存放在 `data/kits/<编号>.json`，不在日更白名单，只走 PR 修改；校验命令 `node scripts/kits.mjs validate`）。

## 2. 怎么查资源

```bash
# 查项目风格套装配方骨架（输出该通道全部 --sref 码与权重、参数、用途 --ar 与模板）
node scripts/query.mjs --kit <编号> --use 首屏 --target mivo-8.2
node scripts/query.mjs --kit <编号> --use 首屏 --target mivo-8.2 --json

# 按中英关键词、类型、版本、是否有样图筛选
node scripts/query.mjs "赛博朋克 人像" --type sref --limit 10
node scripts/query.mjs "赛博朋克 人像" --type sref --target mivo-8.2 --limit 10
node scripts/query.mjs "转场" --type keyframe
node scripts/query.mjs "写实 光影" --version v9 --has-preview --json
```

支持参数：
- `--kit <编号>`（按套装编号查配方骨架，可配 `--use <用途>`、`--target <通道>-<版本>` 与 `--json`；`--json` 含 `sref`、`params`、`ar`、`template` 字段）
- `--use <用途>`（配合 `--kit` 使用，输出该用途锁定的 `--ar`）
- `--type <prompt|sref|profile|combo|video_prompt|keyframe|lexicon>`
- `--version <v9|v8|v7|niji8|video-v1|unknown>`
- `--target <通道>-<版本>`（如 `mivo-8.2`，默认过滤不兼容风格码并标注 `compat` 状态）
- `--include-blocked`（配合 `--target` 使用，显示被过滤的不可用条目）
- `--tag <标签>`
- `--has-preview`
- `--limit <数量>`（默认 10）
- `--json`（输出机器可读 JSON）

## 3. 怎么校验 Prompt

每次给出或提交 Midjourney 提示词前，必须先跑预检：

```bash
# 常规草稿预检
node scripts/preflight.mjs "a lone samurai in neon rain --sref 123 --ar 16:9 --v 9"
node scripts/preflight.mjs --video "slow dolly in through misty alley --motion low --bs 2"

# 按风格套装与用途预检（所有路径严格按「模式 + 版本」匹配通道：网页/草稿匹配 mj-web-<版本>，Mivo 匹配 mivo-<版本>，不跨通道借用；风格码组合或画幅不一致退出码 1；命中套装避用词仅在 hints 提示）
node scripts/preflight.mjs --kit <编号> --use 社媒 "a lighthouse at dusk --sref <mj-web-9码> --ar 3:4 --v 9"

# Mivo 通道出图前必须带 --target mivo 与实时能力文件（拦截不兼容 sv4 风格码、未开放版本、deny 参数与非法比例，产出 aigc_run 参数；可叠 --kit / --use）
node scripts/preflight.mjs --target mivo --ability _tmp/mivo-ability.json --json "a lighthouse at dusk --sref 123 --ar 2:3"
node scripts/preflight.mjs --target mivo --ability _tmp/mivo-ability.json --kit <编号> --use 社媒 --json "a lighthouse at dusk --sref 3912808766::2 3914796842::3.5 --ar 3:4"

# 网页代点提交前必须加 --submit（强制拦截 --repeat/--r 与 {a,b} 排列组合，确保 1 次提交 = 1 个任务）
node scripts/preflight.mjs --submit "a lone samurai in neon rain --sref 123 --ar 16:9 --v 9"
node scripts/preflight.mjs --video --submit "slow dolly in through misty alley --motion low --bs 1"
```

- `preflight.mjs` 只读取 `docs/spec/00-overview.md` 中的 `mj-rules` 块（以及 `--target mivo` 传入的能力 JSON），不硬编码规则。
- 预检同时读取 `docs/guide/tips.md` 中的 `mj-tips` 块：仅当建议的适用通道版本与本次预检一致、状态非「已推翻」且命中触发条件时，在文本输出附带「建议」行并在 `--json` 中输出 `hints`（每项含 `id`、`text`、`status`）。提示只作提醒，绝不改变退出码。
- 传入 `--kit <编号>`（可配 `--use <用途>`）时，所有预检路径均按「模式 + 版本」严格选择套装通道（网页草稿与 `--submit` 匹配 `mj-web-<版本>`，未写 `--v` 时按默认版本 `mj-web-9`；Mivo 匹配 `mivo-<版本>`；套装缺少该通道时退出码 1 并列出可用通道，不跨通道、不跨版本借用；`--json` 输出实际匹配的 `kit_channel`），并校验风格码组合（含权重）与画幅（指定 `--use` 时核对该用途画幅，未指定 `--use` 时核对套装允许画幅，未写 `--ar` 按默认 `1:1` 核对），不一致时退出码 1 并写明差异；正文命中套装 `avoid_words` 时沿用 `hints` 提醒，不改变退出码。未传 `--kit` 时不读取 `data/kits/`。
- 校验未通过（退出码 1 为提示词/参数/风格码/套装错误；退出码 2 为 Mivo 能力文件缺失、解析失败或能力 ID 不匹配）时，停下修正或核实后再交给用户或提交。

## 4. 怎么写实测记录（Inbox）

当用户当次要求出图并完成实测后，把结果登记到本机 `inbox/`（该目录在 `.gitignore` 中，由 M4 PRO 维护伙伴每日 06:00 经 SSH 自动收走并整理入 `data/mine/`）：

```bash
# Mivo 通道出图入箱（--channel mivo 时 --engine 与 --mivo-task 必填）
node scripts/intake.mjs \
  --channel mivo \
  --engine 8.2 \
  --mivo-task "<task_uuid>" \
  --mivo-asset "<ast_id>" \
  --card "jf-sref-<8.2码>" \
  --kit "<套装编号>" \
  --prompt "a lighthouse at dusk --sref <8.2码> --ar 2:3" \
  --image "/path/to/selected-output.jpg" \
  --rating 5 \
  --note "光影干净，与样图一致，无他方签名" \
  --tags "写实,风景"

# 网页代点出图入箱（默认 --channel mj-web）
node scripts/intake.mjs \
  --prompt "cinematic cyberpunk portrait --sref 123 --ar 2:3 --v 9" \
  --params "--sref 123 --ar 2:3 --v 9" \
  --image "/path/to/selected-output.jpg" \
  --rating 5 \
  --note "光影干净，人物轮廓稳" \
  --tags "赛博朋克,人像"
```

可选参数：`--channel mivo|mj-web`（默认 `mj-web`）、`--engine <版本>`、`--mivo-task <uuid>`、`--mivo-asset <ast_...>`、`--card <卡片ID>`（须为资源库内已存在卡片 ID）、`--kit <编号>`（须为 `data/kits/` 下已存在套装编号，入箱记录写入 `kit` 字段）、`--tip <编号>` 与 `--verdict 有效|无效`（记录选用建议实测结论，两个必须同时提供且编号须存在于 `docs/guide/tips.md` 的 `mj-tips` 中；可用 `node scripts/tips.mjs report` 汇总统计）、`--mj-job-url "https://www.midjourney.com/jobs/<uuid>"`（仅作文本链接，绝不抓取）、`--model v9`、`--type prompt`。

> **实测件入仓隔离规则**：`data/mine/` 与 `media/mine/` **不在每日自动推送白名单内**。维护伙伴将 `inbox/` 实测件整理到 `data/mine/` 与 `media/mine/` 后，须在独立分支/工作区提交审核或按授权单独推送，严禁滞留在每日自动同步克隆的 `main` 工作区中（以免阻塞次日机械日更）。

## 5. 禁止事项（硬红线）

1. **禁止自动化访问 MJ 站点**：任何脚本、定时任务、维护伙伴都禁止请求 `midjourney.com`、`www.midjourney.com`、`cdn.midjourney.com`、`*.midjourney.com`、`*.mj.run` 及 Discord MJ 频道；不得抓取或下载 MJ 样图。
   - 唯一例外：`docs.midjourney.com` 公开 Help Center API（`/hc/api/v2/en-us/articles.json`；2026-12-15 起上游分页 `next_page` 迁到 `/api/v2/help_center/en-us/articles.json`，这两条路径同样放行，仍限同一域名与 `per_page`/`page`/`sort_by`/`sort_order` 四个查询键），每天最多拉 1 次纯文字快照。
   - `mj_job_url` 只作文本链接供人点开，任何脚本不得请求。
2. **两个出图通道（仅用户当次要求出图时提交）**：
   - **Mivo 通道（默认）**：用户当次要求出 MJ 图时，默认通过企业版 Mivo 插件（`mivo.image.midjourney`）提交；提交前须实时读取 `aigc_ability` 并通过 `node scripts/preflight.mjs --target mivo --ability <path> --json`。
   - **网页代点通道（`ego-browser`）**：仅在**用户当次明确要求网页代点**（例如需要使用 Mivo 未开放的 V9、Video V1 或 Style Creator）时，才操作用户已登录的 `midjourney.com`。提交前必须通过 `node scripts/preflight.mjs --submit`（视频加 `--video --submit`），并在网页提交前**核对当前模型版本、Draft 开关状态与视频批量（`--bs`）设置**（常规关闭 Draft 每次 1 组 4 张图；开启 Draft 时 V7 出 4 张，V8.X 与 V9 出 **24 张**（依据 2026-12-15 官方快照 `35577175650957-resolution.md`）；Video V1 默认 4 段，可用 `--bs 1|2` 减少）。
   - **双通道统一红线**：两个通道都严格遵守**一次请求只提交 1 单**（不批量、不循环，拦截 `--repeat`/`--r` 与 `{a,b}` 排列组合）、**不重试刷图**；**定时任务与维护伙伴永远不出图**（既不调用 Mivo，也不操作网页）。
3. **视频双路线**：
   - 路线 A：Midjourney Video V1（图生视频，`--motion`/`--raw`/`--loop`/`--end`/`--bs`/`--video`）。
   - 路线 B：Midjourney 出高质感首帧 + Mivo 插件（Seedance 等视频模型）生成视频。
4. **不要绕过校验**：提交前必须跑 `npm test`，确保 `validate-manifest`、`validate-cards`、`check-no-mj`、`check-readme` 与全部单元测试全绿。
