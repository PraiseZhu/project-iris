# Midjourney 风格套装指南（Style Kits）

> 本文件说明**风格套装**的数据格式、校验口径与建套装流程，与 [官方规范卡（`docs/spec/`）](../spec/00-overview.md) 严格分开。
> - 套装文件存放在 `data/kits/<编号>.json`，**不在每日自动同步白名单内**，只允许通过 PR 新增或修改，防止锁定的项目配方被日更覆盖。
> - 所有规则校验（`sref_version_rejects`、画幅比例上限、参数白名单）直接读取 `docs/spec/00-overview.md` 中的 `mj-rules` 块，不另写硬编码规则。
> - 校验命令：`node scripts/kits.mjs validate`（已纳入 `npm test`）。

## 1. 什么是风格套装

同一个项目每次出图都重新挑 `--sref` 风格码，画面风格容易飘移。风格套装为单个项目锁定一套可复用的配方：

- **按通道分开锁风格码组合与参数**：不同通道和模型版本能复现的风格码不同（见 [02-style-reference.md §2](../spec/02-style-reference.md#2-旧版风格码sv4与-mj-82--v9-兼容性实测事实)），例如 `mivo-8.2` 与 `mj-web-9` 分开记录各自的 `--sref` 组合、权重和附加参数。
- **按用途锁定画幅**：如「首屏 `16:9`」「社媒 `3:4`」，查询直接输出 `--ar`，预检自动拦截偏离画幅的提示词。
- **沉淀提示词骨架与词表**：包含提示词模板（`template`）、好用词（`good_words`）和要避开的词（`avoid_words`，预检命中只通过 `hints` 提醒，不改变退出码）。
- **好图坏图例子仅引用本库记录**：只允许引用本库入箱记录编号（`mine-...`）或 Mivo 任务号（UUID），禁止放任何外部图片链接。

## 2. 状态说明

| 状态 | 含义 | 说明 |
|---|---|---|
| `草稿` | 刚从候选风格码拟定的初版配方 | 可用于查询与预检，待更多实测样本打分确认 |
| `已实测` | 已由用户在当次出图中实测打分并记录好图/坏图样本 | 配方已验证可用，可继续微调或定版 |
| `锁定` | 项目正式定版配方 | 后续同项目出图统一按此套装执行，变更须走 PR 审阅 |

## 3. JSON 文件格式

每个套装保存为 `data/kits/<id>.json`，文件名（不含 `.json`）须与 `id` 字段一致。

### 字段说明

| 字段 | 必填 | 类型 | 规则 |
|---|---|---|---|
| `schema_version` | 是 | `1` | 固定为整数 `1` |
| `id` | 是 | `string` | 套装编号，正则 `/^[a-z0-9][a-z0-9_-]{1,63}$/`，须与文件名一致 |
| `name` | 是 | `string` | 套装名称（非空） |
| `project` | 是 | `string` | 所属项目名（非空） |
| `description` | 是 | `string` | 风格定位与适用场景说明（非空） |
| `status` | 是 | `string` | 仅允许 `草稿` / `已实测` / `锁定` |
| `updated_at` | 是 | `string` | `YYYY-MM-DD` 合法日期 |
| `channels` | 是 | `object` | 非空对象，键为 `<通道>-<版本>`（如 `mivo-8.2`、`mj-web-9`，版本须存在于 `mj-rules.versions`） |
| `channels[key].sref` | 是 | `array` | 非空数组，每项含 `code`（纯数字字符串），可选 `weight`（正数）、`card_id`（资源库卡片 ID）、`sref_version`（字符串）。每个码须能对上资源库卡片**或**写明 `sref_version`，且通过 `mj-rules` 的 `sref_version_rejects` 检查；同一通道内不可重复 |
| `channels[key].params` | 否 | `string` | 该通道附加参数（如 `--sw 250 --s 200`）；不得包含 `--sref`、`--ar`/`--aspect`、`--v`/`--version`/`--niji`，不得包含被 `sref_version_rejects` 拒绝的 `--sv` |
| `channels[key].template` | 否 | `string` | 通道专属提示词模板（省略时继承顶层 `template`） |
| `uses` | 是 | `object` | 非空对象，键为用途名（如 `首屏`、`社媒`），值为 `{ ar, note?, template? }`；`ar` 须为正整数比（如 `16:9`），且通过 `mj-rules` 的 `--ar` 比例上限（通道含 `--hd` 时按 `max_ratio_hd`，否则按 `max_ratio_sd`） |
| `template` | 是 | `string` | 提示词骨架模板（非空） |
| `good_words` | 是 | `string[]` | 好用词列表（可为空数组 `[]`） |
| `avoid_words` | 是 | `string[]` | 要避开的词列表（可为空数组 `[]`；预检命中时输出 `hints` 提醒，不改变退出码） |
| `examples` | 是 | `object` | 含 `good` 与 `bad` 两个数组；每项为 `{ ref, note? }`，`ref` 仅允许本库入箱记录编号（`mine-...`）或 Mivo 任务号（UUID），**禁止外部图片链接或 URL 字段** |

### 示例

```json
{
  "schema_version": 1,
  "id": "demo-editorial",
  "name": "示例编辑部套装",
  "project": "示例项目",
  "description": "柔和胶片颗粒与暖灰编辑风，适用于首屏横幅与社媒配图",
  "status": "已实测",
  "updated_at": "2026-12-15",
  "channels": {
    "mivo-8.2": {
      "sref": [
        { "code": "3912808766", "weight": 2, "card_id": "jf-sref-3912808766" },
        { "code": "3914796842", "weight": 3.5, "card_id": "jf-sref-3914796842" }
      ],
      "params": "--sw 250 --s 200"
    }
  },
  "uses": {
    "首屏": { "ar": "16:9", "note": "页面顶部首屏横幅" },
    "社媒": { "ar": "3:4", "note": "竖版社媒配图" }
  },
  "template": "{主体}，{场景与光线}，干净构图，留白充足",
  "good_words": ["editorial lighting", "matte texture", "clean composition"],
  "avoid_words": ["neon", "3d render", "赛博朋克"],
  "examples": {
    "good": [
      { "ref": "mine-2026-12-15-fixture-a1b2c3d4", "note": "色调稳定，画面干净" }
    ],
    "bad": [
      { "ref": "9cf452c3-4d61-4bab-872e-45dfa9ebda72", "note": "背景过暗，细节糊" }
    ]
  }
}
```

## 4. 怎么建一套风格套装

> **出图红线贯穿全程**：建套装过程中，**仅在用户当次明确要求出图时才提交出图，严格一次一单**；禁止批量出图、禁止循环试码、禁止自动重试，定时任务与维护伙伴永远不出图。

1. **筛候选（零出图）**：按项目风格方向和目标通道（如 `mivo-8.2`），从本库组合卡（`--type combo`）与兼容风格码（`node scripts/query.mjs "<关键词>" --type sref --target mivo-8.2 --has-preview`）挑选 4–6 个候选，向用户展示本地样图与参数对比。
2. **用户挑方向**：由用户从候选样图里选出 1–2 个目标方向，并确认常见用途与对应画幅（如首屏 `16:9`、社媒 `3:4`）。
3. **当次单张实测与打分**：每次仅在用户当次要求测试时，走正常预检并提交 **1 单**（不批量、不循环、不重试）。出图后由用户打分与点评，用 `node scripts/intake.mjs` 登记入箱（写明评语、评分、Mivo 任务号或入箱记录编号；若已建草稿则带上 `--kit <编号>`），逐步积累好图/坏图编号以及好用词、避用词。
4. **写套装草稿并校验**：将确认下来的分通道 `--sref` 组合与权重、附加参数、用途画幅、模板、词表与好图/坏图引用写入 `data/kits/<编号>.json`（状态先标 `草稿`），运行 `node scripts/kits.mjs validate` 和 `npm test` 确认校验全绿。
5. **实测锁定并走 PR**：经用户多轮当次出图验证风格稳定、满足项目要求后，将 `status` 更新为 `已实测` 或 `锁定`，通过 PR 提交审阅合入 `main`。

## 5. 常用命令

```bash
# 校验全部风格套装（已纳入 npm test）
node scripts/kits.mjs validate

# 查询套装配方骨架（输出该通道全部 --sref 码与权重、参数、用途 --ar 与模板）
node scripts/query.mjs --kit <编号> --use 首屏 --target mivo-8.2
node scripts/query.mjs --kit <编号> --use 首屏 --target mivo-8.2 --json

# 按套装与用途预检提示词（所有路径严格按「模式 + 版本」匹配通道：网页/草稿匹配 mj-web-<版本>，Mivo 匹配 mivo-<版本>，不跨通道借用；风格码或画幅不一致退出码 1，未写 --ar 按默认 1:1 校验；命中避用词仅在 hints 提示；--json 输出实际匹配的 kit_channel）
node scripts/preflight.mjs --kit <编号> --use 社媒 "<mj-web-9 提示词>"
node scripts/preflight.mjs --target mivo --ability _tmp/mivo-ability.json --kit <编号> --use 社媒 --json "<mivo-8.2 提示词>"

# 出图实测入箱并关联套装（仅接受 data/kits/ 下已存在编号）
node scripts/intake.mjs --kit <编号> --prompt "<prompt>" --rating 5 --note "<评语>"
```
