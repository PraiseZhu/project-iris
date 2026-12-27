# Midjourney 官方用法总览（V9 基准）

- 核对基准：Midjourney 官方文档文字快照 `docs/official/snapshot.json`（2026-12-19 拉取，2 页 / 107 篇）
- 当前默认模型：**V9**（2026-12-09 起成为默认版本）
- 二次元模型：**Niji 8**（`--niji 8`，2026-11-24 发布）
- 视频模型：**Video V1**（图生视频，默认 5 秒，最多延展 4 次至 21 秒）
- 编辑模型：**V8.2 Edit Model**（官方 2026-12-15 更新口径：Edit Model 兼容 **8.X 与 9**；对 V9 图片执行编辑时使用 V8.2 Edit Model）
- 单次任务产出张数（官方文档基准）：
  - **常规出图（关闭 Draft）**：每次提交固定生成 **1 组 4 张图**（`33329261836941-getting-started-guide.md`）。
  - **草图模式（`--draft` 或网页开启 Draft 开关）**：每次产出 **24 张** 小图、约 0.5 分钟 GPU（V8.1 / V8.2 / V9 一致；V7 为 4 张、半价）。**V8.X / V9 的 Discord 端不提供 Draft**，只能在网页端用（`35577175650957-resolution.md`）。
  - **视频（Video V1）**：默认每次提交产出 **4 段视频**，可用 `--bs 1` 或 `--bs 2` 设为每次 1 段或 2 段（`37460773864589-video.md`）。

## 规范卡导航

| 文件 | 内容 |
|---|---|
| [01-image-params.md](./01-image-params.md) | V9 图片参数全表、Thinking、4K 放大、单向 `--tile x/y`、单任务出图数与**双引号文字渲染** |
| [02-style-reference.md](./02-style-reference.md) | `--sref` / `--sw` / `--sv` / `--profile` / Moodboards、sv4 旧码在 MJ 8.2 不兼容实测与 **Style Creator 自建风格码** |
| [03-video.md](./03-video.md) | Video V1 图生视频、参数白名单、`--end` 首尾帧、Batch Size 与「MJ 首帧 + Mivo Seedance」双路线 |
| [04-niji.md](./04-niji.md) | Niji 8 二次元与东方美学模型特性、编辑与一致性 |
| [05-editor.md](./05-editor.md) | V9 图像编辑（V8.2 Edit Model：Select / Reframe / Add / Change Style）与 **Describe / Variations / Remix** |
| [06-removed-and-pitfalls.md](./06-removed-and-pitfalls.md) | V9 已移除参数（`--q`/`--cref`/`--cw`/`--oref`/`--ow`/`--stop`/`--turbo`/`::` 权重）与常见写法坑 |
| [07-web-references.md](./07-web-references.md) | 网页附件用途、逐项混合比例、各组权重和模型限制 |

## 按任务选读与常用创作流程索引

> Cindy 默认按 **Midjourney 网页版** 选版本、查卡和准备配方。默认 V9，用户指定版本时按该版本校验。先交付提示词与网页设置。仅在用户当次明确要求代点，或调用方出示按片授权核对通过时，才可在网页出图或编辑图片。按片授权仅适用于出图和网页图片编辑。生成视频（包括图生视频）仍须用户当次明确授权。Mivo 仅在用户明确指定时按实时能力处理，两个通道不自动切换。Agent 不操作 Discord。

| 创作需求 | 对应功能 | 支持版本 | 详见位置 |
|---|---|---|---|
| 看图反推提示词 / 找风格词 | **Describe**（拖到**空的** Imagine 栏只写 1 条进栏；右键图片、或在**已有文字的** Imagine 栏上投放，返回 4 条建议） | V8.1 / V8.2 / V9（已升级长描述） | [05-editor.md §4](./05-editor.md#4-describe看图反推提示词) |
| 微调细节或大幅换构图 | **Variations**（Subtle / Strong）与 **Reframe**（扩图/改画幅） | V9 / V8.2 / V7 / Niji 8 | [05-editor.md §5](./05-editor.md#5-variations微调与强变体) |
| 在变体基础上改提示词/参数 | **Remix**（点开图片 → Creation actions 选 **Remix** → 选 Subtle/Strong，原提示词自动带入 Imagine 栏（原图替代实时预览）后再改词提交；切勿点会立即生成的 Vary；改画幅请用 Edit Model 提示框或 Reframe 而非 Remix） | 常规成图（Edit Model 结果暂不兼容 Remix） | [05-editor.md §6](./05-editor.md#6-remix带改词重混) |
| 画面中精准渲染文字 / 招牌 / 排版 | **双引号文字渲染**（`"words"`，须用英文双引号） | V6 及以上（V9 显著增强长段文字） | [01-image-params.md §双引号文字渲染](./01-image-params.md#双引号文字渲染text-generation) |
| 交互式筛选并生成专属 `--sref` 风格码 | **Style Creator**（仅限 `midjourney.com` 网页端） | 官方 2026-12-15 口径：兼容 **V7 及之后**；产出的风格码可用于任意提示词（含 V9） | [02-style-reference.md §4](./02-style-reference.md#4-style-creator自建---sref-风格码) |
| 局部重绘 / 角色一致 / 多图合成 | **V8.2 Edit Model**（Select / Reframe / Add 最多 4 图 / `--edit`，注意不兼容 `--tile`） | V9（自动调用 V8.2 Edit Model）/ V8.2 / Niji 8 专属编辑模型 | [05-editor.md §1–§2](./05-editor.md) |

## 机器可读校验规则（`preflight.mjs` 唯一规则来源）

> `scripts/preflight.mjs` 只解析下方 `mj-rules` 代码块，不另外硬编码参数规则。官方文档变动后，先更新此块并提交 PR 审阅。

```json mj-rules
{
  "schema_version": 3,
  "verified_at": "2026-12-19",
  "default_version": "9",
  "media_recipe": {
    "versions": { "9": ["imagine", "edit"], "8.2": ["edit"] },
    "fields": ["prompt", "version", "engine", "mode", "ratio", "images", "iw", "sw", "sref"]
  },
  "unknown_version_policy": "error",
  "sref_version_rejects": {
    "8.2": ["4"]
  },
  "channels": {
    "mj-web": {
      "references": {
        "inspiration": { "menu": "Attachments", "control": "Use for inspiration", "weight": "--iw", "blend_min": 2 },
        "style": { "menu": "Styles", "control": "Uploads", "weight": "--sw" },
        "omni": { "menu": "Attachments", "control": "Use subject", "weight": "--ow", "max_images": 1, "conflicts": ["--fast", "--draft"], "blocked_quality": ["3", "4"] },
        "character": { "menu": "Imagine", "control": "Character Reference", "weight": "--cw" },
        "edit": { "menu": "Attachments", "control": "Edit with prompt", "conflicts": ["--tile"] }
      },
      "versions": {
        "9": { "roles": ["inspiration", "style", "edit"], "edit_model": "8.2", "edit_max": 4 },
        "8.2": { "roles": ["inspiration", "style", "edit"], "edit_model": "8.2", "edit_max": 4, "unsupported": ["--turbo"] },
        "niji8": { "roles": ["inspiration", "style", "edit"], "edit_model": "niji8", "edit_max": 2, "iw_max": 2 },
        "7": { "roles": ["inspiration", "style", "omni"], "code_sv": ["4", "6"], "quality": ["1", "2", "4"] },
        "6": { "roles": ["inspiration", "style", "character"], "legacy": true },
        "niji6": { "roles": ["style", "character"], "legacy": true }
      }
    },
    "mivo": {
      "capability": "mivo.image.midjourney",
      "ratio_flags": ["--ar", "--aspect"],
      "version_flags": ["--v", "--version", "--niji"],
      "smarted": false
    }
  },
  "submit_mode": {
    "forbidden_params": ["--r", "--repeat"],
    "forbid_permutations": true,
    "images_per_job": {
      "default": 4,
      "draft_v7": 4,
      "draft_v8": 24,
      "draft_v9": 24
    },
    "videos_per_job": {
      "default": 4,
      "supported_bs": ["1", "2", "4"]
    }
  },
  "versions": {
    "9": {
      "label": "V9",
      "aliases": ["9", "v9"],
      "valid_params": [
        "--ar", "--aspect",
        "--c", "--chaos",
        "--s", "--stylize",
        "--w", "--weird",
        "--no",
        "--raw",
        "--sref", "--sw", "--sv",
        "--p", "--profile",
        "--seed",
        "--tile",
        "--iw",
        "--r", "--repeat",
        "--v", "--version",
        "--hd", "--sd",
        "--thinking",
        "--exp",
        "--draft",
        "--fast", "--relax",
        "--stealth", "--public",
        "--edit"
      ],
      "supports_multi_prompt_weights": false,
      "tile_directions": ["x", "y"]
    },
    "8.2": {
      "label": "V8.2",
      "aliases": ["8.2", "v8.2", "8"],
      "valid_params": [
        "--ar", "--aspect",
        "--c", "--chaos",
        "--s", "--stylize",
        "--w", "--weird",
        "--no",
        "--raw",
        "--sref", "--sw", "--sv",
        "--p", "--profile",
        "--seed",
        "--tile",
        "--iw",
        "--r", "--repeat",
        "--v", "--version",
        "--hd", "--sd",
        "--exp",
        "--draft",
        "--fast", "--relax", "--turbo",
        "--stealth", "--public",
        "--edit"
      ],
      "supports_multi_prompt_weights": false,
      "tile_directions": ["x", "y"],
      "tile_directions_by_channel": { "mivo": [] }
    },
    "7": {
      "label": "V7",
      "aliases": ["7", "v7"],
      "valid_params": [
        "--ar", "--aspect",
        "--c", "--chaos",
        "--s", "--stylize",
        "--w", "--weird",
        "--no",
        "--q", "--quality",
        "--raw",
        "--sref", "--sw", "--sv",
        "--oref", "--ow",
        "--p", "--profile",
        "--seed",
        "--tile",
        "--iw",
        "--r", "--repeat",
        "--v", "--version",
        "--exp",
        "--draft",
        "--fast", "--relax", "--turbo",
        "--stealth", "--public"
      ],
      "supports_multi_prompt_weights": true,
      "tile_directions": []
    },
    "niji8": {
      "label": "Niji 8",
      "aliases": ["niji8", "niji 8"],
      "valid_params": [
        "--ar", "--aspect",
        "--c", "--chaos",
        "--s", "--stylize",
        "--w", "--weird",
        "--no",
        "--raw",
        "--sref", "--sw", "--sv",
        "--p", "--profile",
        "--seed",
        "--tile",
        "--iw",
        "--r", "--repeat",
        "--niji",
        "--hd", "--sd",
        "--fast", "--relax",
        "--stealth", "--public",
        "--edit"
      ],
      "supports_multi_prompt_weights": false,
      "tile_directions": []
    }
  },
  "removed_in_v9": {
    "--q": "V9 已移除 --q/--quality；画质与细节请改用 --hd（2048px）或 --thinking，成图后再用 4K Upscaler",
    "--quality": "V9 已移除 --q/--quality；画质与细节请改用 --hd（2048px）或 --thinking，成图后再用 4K Upscaler",
    "--cref": "V9 已移除 --cref（角色参考）；人物一致性请改用 Edit Model（在网页 Add 上传参考图，或 --edit）",
    "--cw": "V9 已移除 --cw（角色权重）；请改用 Edit Model",
    "--oref": "V9 已移除 --oref（全能参考）；请改用 Edit Model（最多 4 张图参考）",
    "--ow": "V9 已移除 --ow（全能参考权重）；请改用 Edit Model",
    "--stop": "V9 已移除 --stop（提前终止渲染）",
    "--turbo": "V9 不支持 --turbo（Turbo 模式）；请改用 --fast 或 --relax",
    "::": "V9 不支持 :: 多重提示词权重语法；请用自然语言句子清晰描述主次与比重"
  },
  "video": {
    "model_version": "video-v1",
    "whitelist": ["--motion", "--raw", "--loop", "--end", "--bs", "--video"],
    "auto_detect_params": ["--video", "--motion", "--loop", "--end", "--bs"],
    "ranges": {
      "--motion": { "type": "enum", "values": ["low", "high"] },
      "--bs": { "type": "enum", "values": ["1", "2", "4"] },
      "--raw": { "type": "flag" },
      "--loop": { "type": "flag" },
      "--video": { "type": "flag" },
      "--end": { "type": "string", "description": "结束帧图片 URL 或 loop" }
    }
  },
  "ranges": {
    "--ar": { "type": "ratio", "max_ratio_sd": 14, "max_ratio_hd": 4 },
    "--aspect": { "type": "ratio", "max_ratio_sd": 14, "max_ratio_hd": 4 },
    "--c": { "type": "number", "min": 0, "max": 100 },
    "--chaos": { "type": "number", "min": 0, "max": 100 },
    "--s": { "type": "number", "min": 0, "max": 1000 },
    "--stylize": { "type": "number", "min": 0, "max": 1000 },
    "--w": { "type": "number", "min": 0, "max": 3000 },
    "--weird": { "type": "number", "min": 0, "max": 3000 },
    "--sw": { "type": "number", "min": 0, "max": 1000, "default": 100 },
    "--sv": { "type": "enum", "values": ["1", "2", "3", "4", "6"] },
    "--seed": { "type": "integer", "min": 0, "max": 4294967295 },
    "--iw": { "type": "number", "min": 0, "max": 3, "default": 1 },
    "--r": { "type": "integer", "min": 2, "max": 40 },
    "--repeat": { "type": "integer", "min": 2, "max": 40 },
    "--exp": { "type": "number", "min": 0, "max": 100 },
    "--v": { "type": "enum", "values": ["9", "8.2", "8", "7"] },
    "--version": { "type": "enum", "values": ["9", "8.2", "8", "7"] },
    "--niji": { "type": "enum", "values": ["8"] },
    "--tile": { "type": "optional_enum", "values": ["x", "y"] },
    "--raw": { "type": "flag" },
    "--hd": { "type": "flag" },
    "--sd": { "type": "flag" },
    "--thinking": { "type": "flag" },
    "--draft": { "type": "flag" },
    "--fast": { "type": "flag" },
    "--relax": { "type": "flag" },
    "--turbo": { "type": "flag" },
    "--stealth": { "type": "flag" },
    "--public": { "type": "flag" },
    "--edit": { "type": "flag" },
    "--no": { "type": "text" },
    "--sref": { "type": "text" },
    "--p": { "type": "optional_text" },
    "--profile": { "type": "optional_text" },
    "--q": { "type": "enum", "values": ["0.25", "0.5", "1", "2", "4"] },
    "--quality": { "type": "enum", "values": ["0.25", "0.5", "1", "2", "4"] },
    "--ow": { "type": "number", "min": 1, "max": 1000, "default": 100 },
    "--cw": { "type": "number", "max": 100, "default": 100, "min_verified": false }
  },
  "conflicts": [
    {
      "params": ["--v", "--niji"],
      "aliases": [["--v", "--version"], ["--niji"]],
      "severity": "error",
      "reason": "--v/--version 与 --niji 不能同时指定，请二选一"
    },
    {
      "params": ["--hd", "--sd"],
      "aliases": [["--hd"], ["--sd"]],
      "severity": "error",
      "reason": "--hd 与 --sd 互斥，请只保留一个分辨率模式"
    },
    {
      "params": ["--fast", "--relax"],
      "aliases": [["--fast"], ["--relax"]],
      "severity": "error",
      "reason": "--fast 与 --relax 互斥"
    },
    {
      "params": ["--stealth", "--public"],
      "aliases": [["--stealth"], ["--public"]],
      "severity": "error",
      "reason": "--stealth 与 --public 互斥"
    },
    {
      "params": ["--r", "--relax"],
      "aliases": [["--r", "--repeat"], ["--relax"]],
      "severity": "error",
      "reason": "--r/--repeat 仅支持 Fast 模式，不能与 --relax 同时使用"
    },
    {
      "params": ["--edit", "--tile"],
      "aliases": [["--edit"], ["--tile"]],
      "severity": "error",
      "reason": "官方 Edit Model（--edit）当前不兼容 --tile 参数（见 48495453462797-edit-model.md）"
    },
    {
      "params": ["--loop", "--end"],
      "aliases": [["--loop"], ["--end"]],
      "severity": "error",
      "reason": "视频模式下 --loop（首帧即尾帧）与自定义 --end 尾帧互斥"
    },
    {
      "params": ["--p", "--sv"],
      "aliases": [["--p", "--profile"], ["--sv"]],
      "severity": "warning",
      "reason": "官方文档指出 Moodboards（通过 --p 调用）不兼容 --sv 与 --sw；若 --p 为 Moodboard 请移除 --sv"
    },
    {
      "params": ["--w", "--seed"],
      "aliases": [["--w", "--weird"], ["--seed"]],
      "severity": "warning",
      "reason": "--weird 与 --seed 并非完全兼容，固定种子实验建议先关闭 --weird"
    }
  ]
}
```
