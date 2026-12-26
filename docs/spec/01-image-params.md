# 01 — V9 图片参数规范

- 依据：`docs/official/articles/32199405667853-version.md`、`32859204029709-parameter-list.md`、`33329374594957-image-size-resolution.md`、`32016412137741-gpu-speed-fast-relax-turbo.md`、`31894244298125-aspect-ratio.md`、`32502277092109-text-generation.md`、`33329261836941-getting-started-guide.md`、`35577175650957-resolution.md`
- **V9** 自 2026-12-09 起为官方默认模型。网页会保留用户在 Settings 里选定的版本。按 V9 准备时，请核对当前版本或在本条末尾写 `--v 9`，无需更改用户的全局设置。

## 单次任务产出张数（官方文档基准）

- **标准生图（SD，默认）**：每次提交固定生成 **1 组 4 张图**、约 1 分钟 GPU（网页 Create 页直接显示 4 张候选图）。
- **HD（`--hd`，V8.1 起支持）**：每次 4 张，尺寸为 SD 的 2 倍，约 2 分钟 GPU；对已有 SD 批次可用「Run batch as HD」同种子重跑（是重跑而非放大）。
- **Draft 模式（`--draft` 或网页持续开启 Draft 开关）**：每次 **24 张** 小图、约 0.5 分钟 GPU；V8.X / V9 的 **Discord 端不提供**，混用时以网页为准。Draft 图的延伸：Vary / Change style 按当前分辨率生成（Draft 开着则回 SD），Upscale 重新按 HD 生成，Edit Model 对 Draft 图的编辑结果固定为 SD。
- **代点防批量约束**。用户当次明确要求代点，或调用方出示按片授权核对通过时，先核对网页模型、Draft 开关与预期张数。图片使用 `web-recipe.mjs` 的完整单任务预检。确认 `preflight.submit=true` 且预检通过。相对权重在网页滑杆中，参数有变请重跑原配方，不能只用粘贴文本复检套装。每次提交一单，禁用 `--r`、`--repeat` 和 `{a,b}` 排列组合，不循环、不重试。

## V9 核心变化

0. **分辨率三档（Draft / SD / HD）**：与版本解耦——Draft 兼容 V7 及之后，HD 兼容 V8.1 及之后；网页 Image 菜单选「Draft / Standard / HD」，命令行用 `--draft` / `--sd` / `--hd`，两者互斥（`--hd` 与 `--sd` 同时出现会被拦截）。
1. **更长、更准的提示词理解**：支持最长约 V8.2 四倍的提示词，文字渲染更稳（包括较长段落），小物体与精细材质更清晰。
2. **Thinking 模式（`--thinking`）**：V9 支持在**首次生图**时直接加 `--thinking`（或在 Imagine 栏下方 Image 菜单开启 Thinking），投入更多推理来提升构图、解剖、文字与指令遵循度。
3. **4K Upscaler**：取代旧版 Subtle / Creative 放大器，对 SD（1024px）放大 4×、对 HD（2048px）放大 2×，均输出 4096px（约 2.5 分钟 GPU 时长）。
4. **单向无缝平铺**：除常规双向 `--tile` 外，还支持 `--tile x`（水平循环）与 `--tile y`（垂直循环），官方口径兼容 **MJ 8.X 及之后**。

## 常用参数速查

| 参数 | 作用 | 取值范围 / 说明 |
|---|---|---|
| `--ar` / `--aspect` | 画幅比例 | 整数比（禁小数，如 `139:100` 而非 `1.39:1`）；SD 最高 `14:1`，HD 最高 `4:1` |
| `--s` / `--stylize` | 风格化强度 | `0–1000`，默认 `100`；越低越贴合字面，越高越有艺术加工 |
| `--raw` | Raw 模式 | 减少自动美化，写实摄影/字面控制推荐 |
| `--c` / `--chaos` | 4 图差异度 | `0–100`，默认 `0` |
| `--w` / `--weird` | 怪诞/实验感 | `0–3000`，默认 `0`；与 `--seed` 不完全兼容 |
| `--exp` | 实验性美学增强 | `0–100`（V9 保留支持） |
| `--no` | 排除元素 | `--no text, watermark, blur`；每项独立理解，避免含糊词组 |
| `--hd` / `--sd` | 生成分辨率 | `--sd` 默认、约 1 min GPU；`--hd` 尺寸 2 倍、约 2 min GPU；`--hd` 与 `--sd` 互斥，HD 仅 V8.1+ |
| `--thinking` | 推理增强 | 首次生成即生效，耗更多 GPU 时长；Draft 提示词点「Thinking」重跑固定出 4 张 SD（不受 Resolution 影响），V8.2 Thinking 重跑按 SD 1.5 min / HD 2 min 计费 |
| `--draft` | 草图模式 | 每次 24 张小图、约 0.5 min GPU（V7 为 4 张）；V8.X/V9 仅网页端可用 |
| `--tile` | 无缝平铺 | `--tile`（双向）、`--tile x`（水平，MJ 8.X+）、`--tile y`（垂直，MJ 8.X+）；不兼容 `--edit` |
| `--seed` | 随机种子 | `0–4294967295`；Seeds 专文已删去「约 99% 一致」的说法，Version 对照表仍保留该数字。相同种子适合用作 A/B 对照起点，不保证跨会话复现 |
| `--iw` | 垫图整体权重 | V9 为 `0–3`，默认 `1`。只影响 `Use for inspiration` 的图片 |
| `--sw` | 风格参考整体权重 | `0–1000`，默认 `100`。多种风格的相对占比在 `Styles` 菜单分别调节，见[网页参考图与权重](./07-web-references.md) |
| `--r` / `--repeat` | 重复提交次数 | Basic 2–4、Standard 2–10、Pro/Mega 2–40；仅 Fast 模式可用（禁与 `--relax` 同用；**agent 代点模式禁止使用**） |
| `--fast` / `--relax` | GPU 速度 | V9 支持 Fast 与 Relax，**不支持 `--turbo`** |
| `--stealth` / `--public` | 隐私可见性 | Pro/Mega 套餐支持 `--stealth` |

## 双引号文字渲染（Text Generation）

- **适用版本**：Midjourney **V6 及以上**（V9 显著增强长段文字和排版准确率）。
- **网页端用法**：在 Imagine 栏正文里，把希望出现在画面中的词句放进**英文双引号 `" "` **（单引号 `' '` 无效），并配合 `with the words` / `written` / `neon sign that says` 等载体说明。
  - 正确示例：`a pastel watercolor landscape with "imagine" written in the clouds --v 9`
  - 错误示例：`put the text 'Hello' in a frame`（用了单引号）
- **最佳实践**：
  - 拉丁字母（英文短词或短句）最稳；V9 也更能胜任较长段落。
  - 若字形变形或多余装饰，可加 `--raw`、降低 `--s`（如 `--s 50`），或开启 `--thinking`。
  - 局部错字可用网页图片页的 **Select** 局部重绘修正（旧独立 Editor 入口已被 Edit Model 工具集取代）；Discord 端的 Vary Region 仅作人类用户参考（agent 严禁访问 Discord）。

## 语法铁律

- 所有参数必须放在提示词**末尾**，参数之后不能再跟正文。
- `--` 前必须有一个空格，不能写成 `portrait--ar 2:3`。
- 参数值内不加逗号或句号（`--no` 列表除外）。
