# 02 — Style Reference（`--sref`）、Profile 与 Moodboard 规范

- 依据：`docs/official/articles/32180011136653-style-reference.md`、`32433330574221-personalization.md`、`39193335040013-moodboards.md`

## 1. `--sref` 风格参考

- **作用**：迁移画风（色调、材质、笔触、光影），不复制原图人物或物体。
- **两种形式**：
  - 数字风格码：`--sref 3681152159`，支持多码空格混搭（如 `--sref 123 456`），也支持 `--sref random`。
  - 风格参考图 URL（后缀 `.png/.jpg/.jpeg/.webp/.gif`）或在网页 Styles 菜单上传/点选。
- **必须配正文**：使用 `--sref` 时必须同时写提示词正文，避免正文中写与目标画风冲突的风格形容词。
- **风格强度 `--sw`**：范围 `0–1000`，默认 `100`；控制整组 `--sref` 对成图的影响强度。
- **算法版本 `--sv`**：`--sref random` 与风格码仅兼容 `--sv 4` 和 `--sv 6`。

## 2. 旧风格码（V6/V7/V8）在 V9 的迁移说明

- 本资源库中大量存量风格码（尤其是 `jokerfree-sref`、`bloginya-sref`、`seosoyoung-blog` 的历史条目）来自 V7/V8.2 时期。
- 按官方文档：
  - V6→V7→V8→V9 之间风格参考算法有迭代，**旧风格码在 V9 依然可用，但呈现效果可能与 V8 样图存在偏差**。
  - 因此本库所有非 V9 时期样图均在 `preview_note` 标注「V8 样图」或对应版本，供 agent 选用时提示用户。
  - 若需要严格复现旧码效果，可尝试 `--sv 4` 或显式切回 `--v 8.2` / `--v 7`。

## 3. `--p` / `--profile`（个性化配置与 Moodboard）

- **Personalization Profile**：通过网页 Personalize 页面点选偏好解锁，调用方式 `--p`（默认配置）或 `--p <profile_code>`，支持多 profile 叠加。
  - 注意：V8.X/V9 不再使用统一全局 Profile，`--p` 调用你在网页菜单勾选的默认配置。
- **Moodboard（情绪板）**：由一组精选参考图组成的宽域审美集合，比 `--sref` 更偏向整体氛围，同样通过 `--p <moodboard_code>` 调用。
- **强度控制**：Profile 与 Moodboard 的影响强度由 `--s` / `--stylize`（`0–1000`，默认 `100`）控制。
- **兼容性红线**：**Moodboard 不兼容 `--sv` 与 `--sw`**，混用时需移除 `--sv`/`--sw`。
