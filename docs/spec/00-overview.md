# Midjourney 官方用法总览（V9 基准）

- 核对基准：Midjourney 官方文档文字快照 `docs/official/snapshot.json`（2026-12-14 拉取）
- 当前默认模型：**V9**（2026-12-09 起成为默认版本）
- 二次元模型：**Niji 8**（`--niji 8`，2026-11-24 发布）
- 视频模型：**Video V1**（图生视频，默认 5 秒，最多延展 4 次至 21 秒）
- 编辑模型：**V8.2 Edit Model**（对 V9 图片执行编辑时自动使用 V8.2 Edit Model）

## 规范卡导航

| 文件 | 内容 |
|---|---|
| [01-image-params.md](./01-image-params.md) | V9 图片参数全表、Thinking、4K 放大、单向 `--tile x/y`、分辨率与速度 |
| [02-style-reference.md](./02-style-reference.md) | `--sref` / `--sw` / `--sv` / `--profile` / Moodboards 与旧 V8 风格码迁移注意 |
| [03-video.md](./03-video.md) | Video V1 图生视频、参数白名单、`--end` 首尾帧、Batch Size 与「MJ 首帧 + Mivo Seedance」双路线 |
| [04-niji.md](./04-niji.md) | Niji 8 二次元与东方美学模型特性、编辑与一致性 |
| [05-editor.md](./05-editor.md) | V9 图片编辑（V8.2 Edit Model：Select / Reframe / Add / Change Style） |
| [06-removed-and-pitfalls.md](./06-removed-and-pitfalls.md) | V9 已移除参数（`--q`/`--cref`/`--cw`/`--oref`/`--ow`/`--stop`/`--turbo`/`::` 权重）与常见写法坑 |

## 机器可读校验规则（`preflight.mjs` 唯一规则来源）

> `scripts/preflight.mjs` 只解析下方 `mj-rules` 代码块，不另外硬编码参数规则。官方文档变动后，先更新此块并提交 PR 审阅。

```json mj-rules
{
  "schema_version": 1,
  "verified_at": "2026-12-14",
  "default_version": "9",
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
      "supports_multi_prompt_weights": false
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
      "supports_multi_prompt_weights": true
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
      "supports_multi_prompt_weights": false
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
    "--sw": { "type": "number", "min": 0, "max": 1000 },
    "--sv": { "type": "enum", "values": ["1", "2", "3", "4", "6"] },
    "--seed": { "type": "integer", "min": 0, "max": 4294967295 },
    "--iw": { "type": "number", "min": 0, "max": 3 },
    "--r": { "type": "integer", "min": 2, "max": 40 },
    "--repeat": { "type": "integer", "min": 2, "max": 40 },
    "--exp": { "type": "number", "min": 0, "max": 100 },
    "--v": { "type": "enum", "values": ["9", "8.2", "8.1", "7", "6.1", "6", "5.2", "5.1", "5"] },
    "--version": { "type": "enum", "values": ["9", "8.2", "8.1", "7", "6.1", "6", "5.2", "5.1", "5"] },
    "--niji": { "type": "enum", "values": ["8", "7", "6", "5"] },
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
    "--ow": { "type": "number", "min": 1, "max": 1000 }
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
