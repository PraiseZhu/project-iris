# 05 — V9 图像编辑与迭代流程（Edit Model / Describe / Variations / Remix）

- 依据：`docs/official/articles/32199405667853-version.md`、`48495453462797-edit-model.md`、`33329329805581-modifying-your-creations.md`、`32764383466893-editor.md`、`32497889043981-describe.md`、`32692978437005-variations.md`、`32799074515213-remix.md`

## 1. Edit Model 架构要点

- **对 V9 成图进行编辑时，底层使用更新后的 V8.2 Edit Model**（产出的编辑结果为 V8.2 图像，V9 发布时同步增强了跨场景人脸与角色细节保持能力）。
- **官方 2026-12-15 更新的兼容口径**：Edit Model **兼容 MJ 8.X 与 9**，可与 Inspiration Images、Style References、Moodboards、Personalization 与 HD 图同用；官方同时把玩法收敛为**两种**（文字指令改现有图、用最多 4 张参考图生成新图），不再把独立 Editor 的 inpainting / outpainting 列为 Edit Model 的用法。上传图片在做过第一次编辑前，只开放 Edit Model 提示框与 Animate（`48495453462797-edit-model.md`、`33329329805581-modifying-your-creations.md`）。
- Edit Model 已正式取代旧版的 **Omni Reference（`--oref`）**、**Character Reference（`--cref`）** 与独立 **Retexture** 工具。
- **新版网页把独立 Editor 入口换成了 Edit Model 工具集**：大部分功能在 Edit Model 输入框下方的 Creation actions（`Select` 局部编辑、`Reframe` 平移/缩放/改画幅、`Change style` 重绘）；旧的 **Layers（图层）已下线**，**Retexture 由 Change style 取代**，**会话式模式（Conversational mode）在新界面不再提供**（`32764383466893-editor.md`、`35577175650957-resolution.md`）。
- 新版网页在详情页右侧维护完整编辑历史链。
- **官方兼容性限制**：
  - Edit Model（`--edit`）**不兼容 `--tile`**（`preflight.mjs` 会拦截 `--edit` 与 `--tile` 混用）。
  - Edit Model 产出的编辑图**暂不兼容 Remix**。
  - 对 Draft 图的编辑固定输出 SD，不受当前 Resolution 设置影响。

## 2. 常用编辑操作（网页图片页 / Edit Model 输入框下方）

| 工具 | 作用 | 写法建议 |
|---|---|---|
| **Edit with prompt**（Edit Model 提示框 / 附件菜单的 Edit Model 图 / `--edit`） | 自然语言改图 | **只描述要改的部分**（如 `"make it nighttime, add neon reflections"`），不要重写整幅场景 |
| **Select** | 局部涂抹/点选重绘 | 仅重绘选中区域，未选区域保持不变 |
| **Reframe** | 扩图 / 平移 / 改画幅 | 替代旧 Pan / Zoom Out，可配文字引导新增空白区域内容 |
| **Add** | 多图合成与角色/物体迁移 | 除原图外最多再加 **3 张参考图**（共 4 张），用来锁人物脸部或把道具放进新场景 |
| **Change Style** | 一键套用 `--sref` / Moodboard 重绘 | 强度四档（Low / Mid / Full / Double），输出为 V8.2 |

## 3. 可见性与合规提醒

- 使用 Edit Model 编辑画廊图或外部上传图时，结果会自动进入 Create / Organize 页面；若未开启 Stealth Mode，其他成员可见。
- 编辑外部上传人物图时，须遵守官方 External Image Guidelines，禁止未授权或贬损性伪造。

## 4. Describe（看图反推提示词）

- **适用版本**：V8.1 / V8.2 / V9 均可（已升级为更长、更细的自然语言描述）；图生文灵感工具，不会原样复制原图，同一张图每次运行结果都不同。
- **要 1 条（写进 Imagine 栏）**：把本地图或已上传图拖到**空的 Imagine 栏**附近，出现投放菜单后松手放在 **"Describe image"** 区域，Midjourney 会直接把提示词写进 Imagine 栏，可修改后再提交。
- **要 4 条（建议卡）**，三种做法任选：
  - 在 Imagine 栏下方 **Attachments** 菜单里右键图片 → **"Describe"**；
  - 在 Create / Organize 页右键任意图片 → **"Describe"**；
  - 把图片拖到**已有文字的** Imagine 栏上，松手放进 **"Describe image"** 区域。
- **使用建议卡**：4 条建议出现在 Create 页图片旁边；点任意一条即可把文字填进 Imagine 栏（可编辑后提交）；点图片上的 **"Run all prompts"** 会一次跑完 4 条（agent 代点时严禁点它）。
- **刷新会丢**：刷新 Create 页后 Describe 建议消失，想留哪条先点进 Imagine 栏。
- **Discord 参考（仅作人类参考，agent 严禁操作 Discord）**：`/describe` 上传图片或粘贴链接，返回 4 条建议。

## 5. Variations（微调与强变体）

- **作用与分档**：
  - **Subtle Variations（微调）**：保持整体构图，只细修局部细节。
  - **Strong Variations（强变体）**：保留核心主题，大幅重排构图与视觉元素。
- **网页端操作步骤**：在 Create / Organize 页点开目标图片 → 右侧 **Creation Actions** → **Vary** 选择 **Subtle** 或 **Strong**（若未显示，点 More options 勾选 Vary）。每次变体会生成 1 组 4 张新候选图。
- **Discord 参考（仅作人类参考，agent 严禁操作 Discord）**：网格下方 `V1–V4` 按钮，变体强度由 `/settings` 中的 Strong/Subtle Variation Mode 决定。

## 6. Remix（带改词重混）

- **作用与限制**：在生成变体的同时修改提示词或兼容参数（支持影响变体的参数如 `--ar`、`--no`、`--tile` 等；参数之间必须仍兼容）。
  - **重要避坑**：用 Remix 直接改 `--ar` 会**拉伸画面**而不是自然扩图；需要改画幅或补齐被裁切边缘时，请改用网页 **Reframe**。
  - Edit Model 生成的图像目前不兼容 Remix。
- **网页端操作步骤**（依据 `32799074515213-remix.md`）：
  1. 在 Create 或 Organize 页点开目标图片，在右侧 **Creation Actions** 找到 **Remix**（若未显示，点击 **More options** 并勾选 **Remix**）。
  2. 选择强度 **Subtle** 或 **Strong**（注意：**不要点 Vary**，Vary 会立即提交新生成而消耗一次任务）。
  3. 确认 Imagine 栏自动带入原图与原提示词并显示 **"Remix"** 标签后，再修改提示词或兼容参数并提交（若改坏可用 Reset Prompt 恢复原词）。
  4. 如需同时做扩图或局部重绘，改用图片页的 **Reframe** / **Select**（可与文字指令混用在同一轮编辑里；旧独立 Editor 入口已下线）。
- **Discord 参考（仅作人类参考，agent 严禁操作 Discord）**：通过 `/settings` 开启 Remix Mode 或 `/prefer remix` 开关，之后点 `V1–V4` / Vary Region / 刷新 / Pan 会弹出提示词编辑框。
