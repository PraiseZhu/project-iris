# 02 — Style Reference（`--sref`）、Profile 与 Moodboard 规范

- 依据：`docs/official/articles/32180011136653-style-reference.md`、`32433330574221-personalization.md`、`39193335040013-moodboards.md`、`41308374558221-style-creator.md`

## 1. `--sref` 风格参考

- **作用**：迁移画风（色调、材质、笔触、光影），不复制原图人物或物体。
- **两种形式**：
  - 数字风格码：`--sref 3681152159`，支持多码空格混搭（如 `--sref 123 456`），也支持 `--sref random`。
  - 在网页 `Styles` 菜单上传或点选风格图。可以把图片和数字风格码混合使用。图片网址的参数写法见官方 Discord 说明，网页流程直接选图。
- **必须配正文**：使用 `--sref` 时必须同时写提示词正文，避免正文中写与目标画风冲突的风格形容词。
- **多风格混合**。在 `Styles` 左侧分别调整各项占比。用底部 `Style weight` 或 `--sw` 调整整组强度，范围 `0–1000`，默认 `100`。与垫图一起用时，另用 `--iw` 调垫图。详见[网页参考图与权重](./07-web-references.md)。
- **算法版本 `--sv`**。官方在 V7 章节列出数字风格码和 `--sref random` 只兼容 `--sv 4` 和 `--sv 6`。不能推断 V9 和 V8.2 也接受旧算法。

## 2. 旧版风格码（sv4）与 MJ 8.2 / V9 兼容性（实测事实）

以下结论基于 2026-12-14 在企业版 Mivo（`mivo.image.midjourney`，MJ 8.2）完成的实测回执：

1. **MJ 8.2 拒绝 `--sv 4`**：实测 G（`aigc_immediately`，task `826e6493-440a-4a94-82e9-04d50ebe50fc`）与实测 I（`aigc_run`，task `afea8e45-c6f3-4414-a00c-17f2c25bccc5`）提交 `portrait --sv 4` 加风格码 `3888887470`，均被 MJ 原文拒绝：
   `Upstream task failed: "Invalid parameter, Unsupported Style Reference version \`4\` for \`--version 8.2\`"`。
   此外，`--sv 7` 不属于合法集（实测 task `0879877c-75b9-45f1-9d50-7bd7cc311168` 同样被拒）；8.2 接受 `--sv 6`（实测 I′，task `bd9069af-1e6a-4543-b229-7bd94c810579`），其输出与不传 `--sv` 同族（同族不等于相等，不能推出 `6` 即默认）。因此 **`--sv` 不能作为把旧码拉回旧版样图的可控旋钮**。
2. **旧版风格码（sv4）在 MJ 8.2 默认算法下风格与样图完全不同**：实测 E（`portrait` + `3888887470`，task `c9bc40e9-4f6f-439a-a6aa-9199fcdcab3c`）与实测 F（`portrait` + `1080106253`，task `05cfff55-e134-44c7-8f41-1724f62eb60a`）在 `smarted=false` 下均成功出图，证实数字风格码逐码生效且码间隔离，但成图画风与旧版样图完全脱钩（且 F 四格均带入了原作者手写签名水印，实测件入库前须筛查是否带他方签名或水印）。因此旧版 sv4 样图不能代表 MJ 8.2 的出图效果；本库卡片已记录来源声明的 `sref_version`，并在 `preview_note` 区分「V8.2 样图」与「旧版码样图（sv4，MJ 8.2 不可复现）」。
3. **Mivo 通道暂不支持图片风格参考**：实测 D（外层附件传图，task `2d745dd5-2ac6-4dc8-b4be-00dad6098970`）表现为图像提示词，会把参考图主体内容一起带入；实测 H（绑定图片到 `/modelFormat/sref`，task `0f1da63c-0c16-414b-883c-7aee7ce9efbe`）被静默忽略、不产生风格迁移效果。Mivo 通道仅使用数字风格码（正文 `--sref <码>` 与结构化 `modelFormat.sref` 均生效，见实测 A task `9cf452c3-4d61-4bab-872e-45dfa9ebda72`、实测 C task `9a4420ec-f1b0-40b4-befd-8016ba2a9e42`）。
4. **旧码在 V9 的表现：未验证**。在 V9 完成对照实测前，旧码在 V9 下的兼容性统一按「未验证」处理，不承诺与旧版样图一致。

## 3. `--p` / `--profile`（个性化配置与 Moodboard）

- **Personalization Profile**：通过网页 Personalize 页面点选偏好解锁，调用方式 `--p`（默认配置）或 `--p <profile_code>`，支持多 profile 叠加。
  - 注意：**V8.X 与 V9 都没有全局 Profile**；`--p` 用的是「当前版本兼容、最近创建」的那份。
  - **Imagine 栏下方**的 **Personalization 菜单**里有 **Preview all** 按钮，可预览每份 profile 套在当前/上一句 prompt 上的效果，选型前先看这一屏。
- **Moodboard（情绪板）**：由一组精选参考图组成的宽域审美集合，比 `--sref` 更偏向整体氛围，同样通过 `--p <moodboard_code>` 调用。
- **强度控制**：Profile 与 Moodboard 的影响强度由 `--s` / `--stylize`（`0–1000`，默认 `100`）控制。
- **兼容性红线**：**Moodboard 不兼容 `--sv` 与 `--sw`**，混用时需移除 `--sv`/`--sw`。

## 4. Style Creator（自建 `--sref` 风格码）

- **适用范围与版本**：**仅限 `midjourney.com` 网页端**（无 Discord 入口）。官方 2026-12-15 更新后口径为「兼容 Midjourney 版本 **7 及之后**」，并删掉了旧文「预览固定由 V7 引擎生成」的说法；起点提示词若带与当前默认版本不兼容的旧参数，需先清理。产出的自定义风格码可用于任意提示词（含 V9）。
- **网页端操作步骤**：
  1. 左侧导航点击 **Style Creator** 并输入一条简洁提示词；也可在 Create 页悬停已有提示词 → **More** → **Style Creator**。可加 `--draft` 省预览 GPU 时长（官方指向 Resolution 文章）。
  2. 向下滚动并勾选贴近目标审美方向的样本图（关注画风而非内容；系统会同时学习你选与不选的样本）。
  3. 系统按轮次重新生成带自定义风格码的预览图（每轮预览都消耗 GPU）：通常 **5–10 轮** 风格趋稳，**10–15 轮** 补足细节，15 轮后变化微弱。
  4. 满意后点击 **End session**（关闭后不可重新打开会话）；所有预览图和风格码会自动保存在 Create 页，点击风格码即可填回 Imagine 栏复用。
- **风格码管理（新界面）**：Imagine 栏下方 **Styles** 菜单里可点风格码上的心形收藏进 **Liked styles**；官方明确 Style Creator 产出的码**没有预览图、也没有自定义名称**，只能靠码本身识别。
- **代点提示**：因 Style Creator 需要多轮交互筛选且每轮耗费 GPU，建议由用户在网页亲自完成，agent 可先帮拟定简洁测试提示词。
