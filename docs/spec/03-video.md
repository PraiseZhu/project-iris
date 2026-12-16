# 03 — Video V1 视频规范与双路线指引

- 依据：`docs/official/articles/37460773864589-video.md`

## 1. Midjourney Video V1 基础机制

- **网页选帧**。处理自己的图片时，在 Imagine 栏下方的 `Image` 菜单把 `Create` 切到 `Video`。用 `Start frame` 选首帧，按需要在 `End frame` 选尾帧或 `Loop`。画廊已有图可展开 `Creation actions` 下的 `Animate` 面板。文本可选，用来描述镜头运动与主体动作。
- **时长与延展**：初始生成 5 秒；每次 Extend 增加 4 秒，最多延展 4 次，最长 **21 秒**（支持 Extend Auto / Extend Manual）。
- **套餐与速度**：
  - 全套餐支持 Fast 模式视频；仅 Pro / Mega 支持 Relax 模式（限 SD 分辨率）。
  - Standard / Pro / Mega 支持 HD 视频（仅 Fast 模式）。
- **GPU 成本参考**：
  - SD：`--bs 4` 约 8 分钟、`--bs 2` 约 4 分钟、`--bs 1` 约 2 分钟。
  - HD：`--bs 4` 约 26 分钟、`--bs 2` 约 13 分钟、`--bs 1` 约 7 分钟。
  - **试镜省算力建议**：首轮验证动作先用 `--bs 1` 或 `--bs 2`。

## 2. Video V1 参数白名单（严格限制）

官方文档明确：**视频生成只接受以下 6 个参数**，原图生成时带的 `--v`/`--ar`/`--s`/`--sref` 等图片参数会被自动忽略或引发报错：

| 参数 | 取值 | 说明 |
|---|---|---|
| `--motion` | `low` / `high` | 运动幅度：微动氛围选 `low`，大幅运镜或剧烈动作选 `high` |
| `--raw` | 开关 | 减少模型自由发挥，更贴合字面运动指令 |
| `--loop` | 开关 | 首尾无缝循环（首帧兼作尾帧），**不可与 `--end` 同用** |
| `--end` | 图片 URL 或 `loop` | 网页在 `End frame` 选尾帧或循环，避免粘贴链接 |
| `--bs` | `1` / `2` / `4` | 单次生成视频条数，默认 `4` |
| `--video` | 开关 | Discord 下用外部图片 URL 启动视频生成时附加 |

## 3. Cindy 内的两条视频路线

> **注意**：**Mivo 的 MJ 视频当前不可用**（2026-12-14 实测只返回预览四宫格，对预览点 U1 报 `Invalid output locator`），因此不要经 Mivo 提交 MJ 视频任务。

1. **路线 A — Midjourney Video V1**：适合高度依赖 MJ 原生画风延续、氛围循环（`--loop`）或首尾帧创意转场（`--end`）的 5–21 秒短片。仅当**用户当次明确要求代点生成**时，先跑 `node scripts/preflight.mjs --video --submit` 并核对网页视频批量设置（`--bs` 默认 4 段，可改 1 或 2），再由 `ego-browser` 在网页代点。
2. **路线 B — MJ 首帧 + Mivo 视频模型（如 Seedance）**：用 MJ 出高质感首帧（或首尾帧），再用 Mivo 插件调用 Seedance 等视频模型生成复杂叙事镜头与更长动作控制（可结合 `farawayai-craft` 中的 Seedance 写法）。
