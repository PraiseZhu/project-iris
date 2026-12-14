# 02 — Style Reference（`--sref`）、Profile 与 Moodboard 规范

- 依据：`docs/official/articles/32180011136653-style-reference.md`、`32433330574221-personalization.md`、`39193335040013-moodboards.md`、`41308374558221-style-creator.md`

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

## 4. Style Creator（自建 `--sref` 风格码）

- **适用范围与版本**：**仅限 `midjourney.com` 网页端**（无 Discord 入口）。预览图由 **V7** 引擎生成（起点提示词若含不兼容 V7 的旧参数需先清理）；最终产出的自定义 `--sref` 风格码可用于任意提示词（含 V9）。
- **网页端操作步骤**：
  1. 在网页左侧导航栏点击 **Style Creator** 并输入一条简洁提示词（或从 Create 页悬停已有提示词点击 Style Creator 按钮）；可加 `--draft` 节省预览 GPU 时长。
  2. 向下滚动并勾选贴近目标审美方向的样本图（关注画风而非内容；系统会同时学习你选与不选的样本）。
  3. 随着筛选推进，系统按轮次重新生成带自定义 `--sref` 码的预览图（每轮预览都会消耗 GPU 时间）：通常 **5–10 轮** 风格趋稳，**10–15 轮** 补足细节，15 轮后变化微弱。
  4. 满意后点击 **End Session**（关闭后不可重新打开会话）；所有预览图和 `--sref` 风格码会自动保存在 Create 页，点击风格码即可填回 Imagine 栏复用。
- **代点提示**：因 Style Creator 需要多轮交互筛选且每轮耗费 GPU，建议由用户在网页亲自完成，agent 可先帮拟定简洁测试提示词。
