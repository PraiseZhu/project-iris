# Project Iris — Agent 入口指引

本仓库是 Midjourney 资源库（`PraiseZhu/project-iris`），面向 Cindy 内所有 agent 提供官方用法规范、机器可读校验规则、风格码与提示词索引、风格墙与视频帧墙。

**V9 是默认版本。跨通道计划优先核对 Mivo 正式能力。** 只查库、准备提示词、调权重时仅做本地编译。无法等价表达时保留网页配方和差异，缺图或缺权限就停。实际生成须本次明确授权，网页代点还须确认前单未受理、素材许可、隐私和费用均满足。预检成功不代表已接单。

> **合规红线**：根据用户决定，本仓自 2026-12-24 起公开。请按各上游源许可使用（许可声明见 [docs/licenses/THIRD_PARTY_NOTICES.md](docs/licenses/THIRD_PARTY_NOTICES.md)）。未声明许可的来源，其内容版权归原作者，不得因本仓公开就主张可自由再使用。不得写入账号、会话、设备编号、内网地址、密钥或私有仓内部细节。

## 1. 先读规范再写 Prompt

1. 总览、常用创作流程索引与机器可读规则：`docs/spec/00-overview.md`（含 `mj-rules` JSON 块，`preflight.mjs` 唯一规则来源）。
2. 按任务选读专题卡：
   - 图片参数（V9 默认、单任务出图数、双引号文字）：`docs/spec/01-image-params.md`
   - 风格码 / Profile / Moodboard / Style Creator：`docs/spec/02-style-reference.md`
   - 视频（Video V1 / `--end` 首尾帧）：`docs/spec/03-video.md`
   - 二次元（Niji 8）：`docs/spec/04-niji.md`
   - 编辑与迭代（V8.2 Edit Model / Describe / Variations / Remix）：`docs/spec/05-editor.md`
   - V9 已移除参数与常见坑：`docs/spec/06-removed-and-pitfalls.md`
   - 网页选图、混合比例与权重见 [07 网页参考图与权重](./docs/spec/07-web-references.md)
3. 选用建议（经验参考，与官方规范分开放）：`docs/guide/tips.md`（含 `mj-tips` 机读块；预检只提示、不拦截，可用 `node scripts/tips.mjs report` 查看实测统计）。
4. 风格套装（按项目锁定分通道配方与用途画幅）：`docs/guide/kits.md`（套装文件存放在 `data/kits/<编号>.json`，不在日更白名单，只走 PR 修改；校验命令 `node scripts/kits.mjs validate`）。

## 2. 怎么查资源

```bash
# 查项目风格套装配方骨架（输出该通道全部 --sref 码与权重、参数、用途 --ar 与模板）
node scripts/query.mjs --kit "<编号>" --use 首屏 --target mj-web-9
node scripts/query.mjs --kit "<编号>" --use 首屏 --target mj-web-9 --json

# 按中英关键词、类型、版本、是否有样图筛选
node scripts/query.mjs "赛博朋克 人像" --type sref --target mj-web-9 --limit 10 --json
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

## 查 X 实战 AI 提示词

Iris 每日从 [MagicLizi/x-ai-prompts](https://github.com/MagicLizi/x-ai-prompts) 同步到 `data/ai-prompts/`。显式指定 `--type ai_prompt` 才查这批记录。它们不参与默认 MJ 查询、预检、网页配方或风格套装。

```sh
node scripts/query.mjs "去 AI 味" --type ai_prompt --category writing --json
node scripts/query.mjs --type ai_prompt --category coding --status watchlist
node scripts/query.mjs --type ai_prompt --category gamedev --status rejected
```

`--category` 可选编程 `coding`、视觉 `visual`、游戏开发 `gamedev`、写作 `writing`，省略时查全部分类。`--status` 默认只查收录 `accepted`，也可查观望 `watchlist` 或淘汰 `rejected`。结果按盲测分差 `delta` 降序排列。用 `report_url` 查看对应版本的报告，`source_url` 为空表示上游未提供原帖链接。收录条标有 `text_missing` 时请回上游核对正文。

上游未声明开源许可。仅自用，按各源许可。只收提示词正文、实测摘要和出处，不复制报告或配图，版权归原作者。

## 3. 为网页版准备图片配方

在 Iris 根目录执行。下方每条命令都只返回 JSON。图片按本次用户提供的顺序从 1 编号，命令不读取上传文件。先核对实际图片和用途，不把文件名、URL、私有路径或 Cindy 媒体标识拼进提示词。

```sh
# 图 1 借构图。图 2 和图 3 借画风，比例 2 比 1，整组强度 180
node scripts/web-recipe.mjs --prompt "A fishing port at dawn" --inspiration 1 --iw 1.5 --style 2:2 --style 3:1 --sw 180 --ratio 16:9
# 用已选风格卡的数字码。上游帖子的版本、其他参数与广告不进入正文
node scripts/web-recipe.mjs --prompt "A lighthouse in the fog" --card sue-mj-v9-sref-3958461332
# Niji 8 用两张编辑图保持主体一致
node scripts/web-recipe.mjs --version niji8 --edit 1 --edit 2 --prompt "Keep the face and coat, change the background to a snowy station"
# V7 全方位参考与风格参考
node scripts/web-recipe.mjs --version 7 --omni 1 --ow 200 --style 2 --prompt "A silver tram in a mountain town"
# 两张垫图直接混图
node scripts/web-recipe.mjs --inspiration 1 --inspiration 2
```

- 版本用 `--version 9|8.2|7|niji8`。可在正文末尾直接写 `--v` 或 `--niji`。与独立选项冲突时停止。V6 和 Niji 6 的 `--character 1 --cw 50` 只给旧版手动核对指引，退出非零，禁止代点。
- 选 `--card` 或 `--kit "<编号>" --use "<用途>"` 其中一种。有套装时按模板写正文，命令会补齐当前网页版本的风格码、参数和画幅。缺通道、权重冲突时停止。情绪板用 `--moodboard` 标记，网页上核对所选项。
- 只有退出码 0、`ok=true` 且 `preflight.ok=true` 才交付配方。命令复用 `preflightPrompt` 的单次提交检查，`preflight.submit=true` 表示已检查多单风险，命令没有发送生成请求。返回非零时读取 `errors` 并纠正，禁止换模型或去掉套装绕过错误。
- 向用户交付可粘贴的 `prompt` 和 `references` 选图清单。按 `role`、`menu`、`control` 和 `items[].image` 选图。数字码已在提示词中。按 `share` 调左侧相对混合比例，`weight` 表示整组强度。不要把同一参数重复设置。保留 `card.compat`、`preflight.hints`、`settings` 和 `checks`。多图时提示词和网页选图设置需一同使用。
- 提交前逐项核对网页当前模型、图片缩略图、用途、顺序、画幅、权重、个性化、速度、可见性、Draft 和预计张数。检查上次锁定的图。实机设置与配方不符时停止。仅在用户当次明确授权，或调用方出示按片授权核对通过时提交，每次提交一单。
- 配方提示词默认在末尾补 `--stealth`（已显式写 `--public` 时保留原样并在 `checks` 提示本单会公开）。出图后须逐张读回可见性，并在 Organize 按 `Published`（当前网页筛选器中为 `Visibility → Public`）筛一次；发现非预期公开图立即改回私密、停止继续提交并上报。

### 3a. 单独校验文本草稿、视频与指定的 Mivo 请求

每次给出或提交 Midjourney 提示词前，必须先跑预检：

```bash
# 常规草稿预检
node scripts/preflight.mjs "a lone samurai in neon rain --sref 123 --ar 16:9 --v 9"
node scripts/preflight.mjs --video "slow dolly in through misty alley --motion low --bs 2"

# 按风格套装与用途预检（所有路径严格按「模式 + 版本」匹配通道：网页/草稿匹配 mj-web-<版本>，Mivo 匹配 mivo-<版本>，不跨通道借用；风格码组合或画幅不一致退出码 1；命中套装避用词仅在 hints 提示）
node scripts/preflight.mjs --kit <编号> --use 社媒 "a lighthouse at dusk --sref <mj-web-9码> --ar 3:4 --v 9"

# Mivo 通道出图前必须带 --target mivo 与实时能力文件（拦截不兼容 sv4 风格码、未开放版本、deny 参数与非法比例，按能力协议产出调用参数；可叠 --kit / --use）
node scripts/preflight.mjs --target mivo --ability _tmp/mivo-ability.json --json "a lighthouse at dusk --sref 123 --ar 2:3"
node scripts/preflight.mjs --target mivo --ability _tmp/mivo-ability.json --kit <编号> --use 社媒 --json "a lighthouse at dusk --sref 3912808766::2 3914796842::3.5 --ar 3:4"

# 独立草稿用 --submit。图片配方已内置此检查，不用去掉权重的粘贴文本复检套装。
node scripts/preflight.mjs --submit "a lone samurai in neon rain --sref 123 --ar 16:9 --v 9"
node scripts/preflight.mjs --video --submit "slow dolly in through misty alley --motion low --bs 1"
```

- `preflight.mjs` 只读取 `docs/spec/00-overview.md` 中的 `mj-rules` 块（以及 `--target mivo` 传入的能力 JSON），不硬编码规则。
- 预检同时读取 `docs/guide/tips.md` 中的 `mj-tips` 块：仅当建议的适用通道版本与本次预检一致、状态非「已推翻」且命中触发条件时，在文本输出附带「建议」行并在 `--json` 中输出 `hints`（每项含 `id`、`text`、`status`）。提示只作提醒，绝不改变退出码。
- 传入 `--kit <编号>`（可配 `--use <用途>`）时，所有预检路径均按「模式 + 版本」严格选择套装通道（网页草稿与 `--submit` 匹配 `mj-web-<版本>`，未写 `--v` 时按默认版本 `mj-web-9`；Mivo 匹配 `mivo-<版本>`；套装缺少该通道时退出码 1 并列出可用通道，不跨通道、不跨版本借用；`--json` 输出实际匹配的 `kit_channel`），并校验风格码组合（含权重）与画幅（指定 `--use` 时核对该用途画幅，未指定 `--use` 时核对套装允许画幅，未写 `--ar` 按默认 `1:1` 核对），不一致时退出码 1 并写明差异；正文命中套装 `avoid_words` 时沿用 `hints` 提醒，不改变退出码。未传 `--kit` 时不读取 `data/kits/`。
- 校验未通过（退出码 1 为提示词/参数/风格码/套装错误；退出码 2 为 Mivo 能力文件缺失、解析失败或能力 ID 不匹配）时，停下修正或核实后再交给用户或提交。

### 正式版 Mivo 的 V9 入口

用同一实例的 `mivo_ability_search` 查询 `image.midjourney` 的 get 详情，保留完整的 `ok → result → capability` 返回并使用上面的 `--target mivo` 预检。只接受 V9 常规文字生图、所列画幅和一个数字风格码（可选权重）。用 `mivo_generate` 的 `abilityId` 和 `body`，版本和风格码位于 `body.modelFormat`，画幅与关闭改写的选项位于 `body.payload`。旧协议只供兼容核对，不作为正式入口。预检失败不能提交、修改协议或切换版本。预检脚本只读，不发起生成。

## 4. 怎么写实测记录（Inbox）

实测完成、用户确认选用结果并给出评价后，再登记到本机 `inbox/`。网页记录带 `--channel mj-web` 和实际成图引擎 `--engine`，例如 `9`、`8.2`、`niji8`。有卡片或套装时带对应编号。按实际使用情况记录参考用途、权重和混合比例，不记录私密附件路径，不代填评分。原有收集流程不变。

```bash
# Mivo 通道出图入箱（--channel mivo 时 --engine 与 --mivo-task 必填）
node scripts/intake.mjs \
  --confirmed --source-kind native \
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

# 网页代点出图入箱（明确 --channel mj-web）
node scripts/intake.mjs \
  --confirmed --source-kind native --channel mj-web --engine 9 \
  --mj-job-url "https://www.midjourney.com/jobs/<uuid>" \
  --prompt "cinematic cyberpunk portrait --sref 123 --ar 2:3 --v 9" \
  --params "--sref 123 --ar 2:3 --v 9" \
  --image "/path/to/selected-output.jpg" \
  --rating 5 \
  --note "光影干净，人物轮廓稳" \
  --tags "赛博朋克,人像"
```

须明确 `--confirmed --source-kind native`、真实来源（网页任务链接或 Mivo 任务号）、`--channel mivo|mj-web`、`--engine <版本>`。其他参数按需填写，包括`--mivo-task <uuid>`、`--mivo-asset <ast_...>`、`--card <卡片ID>`（须为资源库内已存在卡片 ID）、`--kit <编号>`（须为 `data/kits/` 下已存在套装编号，入箱记录写入 `kit` 字段）、`--tip <编号>` 与 `--verdict 有效|无效`（记录选用建议实测结论，两个必须同时提供且编号须存在于 `docs/guide/tips.md` 的 `mj-tips` 中；可用 `node scripts/tips.mjs report` 汇总统计）、`--mj-job-url "https://www.midjourney.com/jobs/<uuid>"`（仅作文本链接，绝不抓取）、`--model v9`、`--type prompt`。

> **实测件入仓隔离规则**：`data/mine/` 与 `media/mine/` **不在每日自动推送白名单内**。维护伙伴将 `inbox/` 实测件整理到 `data/mine/` 与 `media/mine/` 后，须在独立分支/工作区提交审核或按授权单独推送，严禁滞留在每日自动同步克隆的 `main` 工作区中（以免阻塞次日机械日更）。

## 5. 禁止事项（硬红线）

1. **禁止自动化访问 MJ 站点**：任何脚本、定时任务、维护伙伴都禁止请求 `midjourney.com`、`www.midjourney.com`、`cdn.midjourney.com`、`*.midjourney.com`、`*.mj.run` 及 Discord MJ 频道；不得抓取或下载 MJ 样图。
   - 唯一例外：`docs.midjourney.com` 公开 Help Center API（`/hc/api/v2/en-us/articles.json`；2026-12-15 起上游分页 `next_page` 迁到 `/api/v2/help_center/en-us/articles.json`，这两条路径同样放行，仍限同一域名与 `per_page`/`page`/`sort_by`/`sort_order` 四个查询键），每天最多拉 1 次纯文字快照。
   - `mj_job_url` 只作文本链接供人点开，任何脚本不得请求。
2. **两个出图通道（用户当次要求出图，或调用方出示按片授权核对通过时提交）**：
   - **明确指定 Mivo 时**，提交前须实时读取对应接口的能力详情（正式版 `mivo_ability_search`，旧版 `aigc_ability`），并通过 `node scripts/preflight.mjs --target mivo --ability <path> --json`。能力缺失时停止。
   - **网页代点**。按片授权仅适用于出图和网页图片编辑。网页生成视频（包括图生视频）仍须用户当次明确授权。网页出图或编辑图片时，用户当次明确要求代点，或调用方出示按片授权核对通过时，才用 `ego-browser` 操作已登录的网页。图片以第 3 节完整配方的 `ok=true`、`preflight.ok=true` 与 `preflight.submit=true` 为准。参数有变就重跑原配方命令。视频用 `preflight.mjs --video --submit`。提交前核对模型、附件和张数。常规一单 4 张，Draft 下 V7 出 4 张，V8.X 与 V9 出 24 张。Video V1 默认 4 段，可用 `--bs 1|2` 减少。
   - **双通道统一红线**：两个通道都严格遵守**一次请求只提交 1 单**（不批量、不循环，拦截 `--repeat`/`--r` 与 `{a,b}` 排列组合）、**不重试刷图**；**定时任务与维护伙伴永远不出图**（既不调用 Mivo，也不操作网页）。
3. **视频双路线**：
   - 路线 A：Midjourney Video V1（图生视频，`--motion`/`--raw`/`--loop`/`--end`/`--bs`/`--video`）。
   - 路线 B：Midjourney 出高质感首帧 + Mivo 插件（Seedance 等视频模型）生成视频。
4. **不要绕过校验**：提交前必须跑 `npm test`，确保 `validate-manifest`、`validate-cards`、`check-no-mj`、`check-readme` 与全部单元测试全绿。
