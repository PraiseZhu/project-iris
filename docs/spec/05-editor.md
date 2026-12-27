# 05 — V9 图像编辑与迭代流程（Edit Model / Describe / Variations / Remix）

- 依据：`docs/official/articles/32199405667853-version.md`、`48495453462797-edit-model.md`、`33329329805581-modifying-your-creations.md`、`32764383466893-editor.md`、`32497889043981-describe.md`、`32692978437005-variations.md`、`32799074515213-remix.md`

## 1. Edit Model 架构要点

- **对 V9 成图进行编辑时，底层使用更新后的 V8.2 Edit Model**（产出的编辑结果为 V8.2 图像，V9 发布时同步增强了跨场景人脸与角色细节保持能力）。
- **官方 2026-12-15 更新的兼容口径**：Edit Model **兼容 MJ 8.X 与 9**，可与 Inspiration Images、Style References、Moodboards、Personalization 与 HD 图同用；官方把玩法收敛为**两种**（文字指令改现有图、用最多 4 张参考图生成新图），不再把独立 Editor 的 inpainting / outpainting 列为 Edit Model 的用法。上传图片在做过第一次编辑前，只开放 Edit Model 提示框与 Animate（`48495453462797-edit-model.md`、`33329329805581-modifying-your-creations.md`）。
- 在 V9 和 V8.2 中，用编辑图保持人物或物件特征。V7 用 Omni Reference，V6 与 Niji 6 用 Character Reference，Niji 8 用专属编辑模型。详见[网页参考图与权重](./07-web-references.md)。
- 在 Imagine 栏的 `Attachments` 中，编辑图保留 `Edit with prompt`。默认比例随第一张编辑图，按需用 `--ar` 指定。用 `Use for inspiration` 加入的垫图权重只影响垫图。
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
| **Change Style** | 用风格码或情绪板重绘 | 点击缩略图会立即生成。先选强度（Low / Mid / Full / Double），输出为 V8.2 |

## 3. 可见性与合规提醒

- 上传前核对用户授权和网页可见性设置。旧 Editor 对外部上传图有专门的可见性说明，不要据此判断所有新版编辑结果都公开或都私密。
- **编辑器与 `Select` 可见性实测与出图后核对**（2026-12-27 实测；起因：一次网页编辑出图出现公开图）：
  - **输入框对 `--stealth` 的实测结论**：新版 Edit Model / `Select` 局部重绘输入框接受末尾带 `--stealth` 提交（不报错，成图详情页会将其从正文中解析移除，与 Imagine 栏一致；原图右侧编辑历史预览行仍原样显示输入文字）。因编辑页无独立设置开关，且实测仅在全局 `Stealth: On` 下验证、未关闭私密做反向覆盖测试，**每单提交前仍须先在 Create 页 Settings 核对 `Stealth` 为 `On`**。
  - **出图后逐张核对**：编辑器和 `Select` 出图同样须在出图后逐张打开 `More options` 读回可见性（私密应显示 `Make public`），并在 Organize 按 `Published`（当前网页筛选器 `Filters → More filters → Visibility → Public`）筛一次；发现非预期公开图立即改回私密、停止提交并上报。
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
- **网页端操作步骤**：在 Create / Organize 页点开目标图片 → 右侧 **Creation actions** → **Vary** 选择 **Subtle** 或 **Strong**（若未显示，用三点图标勾选 Vary）。每次变体会生成 1 组 4 张新候选图。
- **Discord 参考（仅作人类参考，agent 严禁操作 Discord）**：网格下方 `V1–V4` 按钮，变体强度由 `/settings` 中的 Strong/Subtle Variation Mode 决定。

## 6. Remix（带改词重混）

- **作用与限制**：在生成变体的同时修改提示词或兼容参数；官网新版说明只有会影响变体的参数在 Remix 里生效，包括 `--ar`、`--no`、`--tile`（参数之间必须仍兼容）。
  - **重要避坑**：用 Remix 直接改 `--ar` 会**拉伸画面**而不是自然扩图；改画幅或补齐被裁切边缘，网页端用 **Pan** 或 **Edit Model 提示框**，Discord 端用 **Custom Zoom**。
  - Edit Model 生成的图像目前不兼容 Remix。
- **网页端操作步骤**（依据 `32799074515213-remix.md`）：
  1. 在 Create 或 Organize 页点开目标图片，在右侧 **Creation actions** 找到 **Remix**（若未显示，用三点图标勾选 **Remix**）。
  2. 选择强度 **Subtle** 或 **Strong**（注意：**不要点 Vary**，Vary 会立即提交新生成而消耗一次任务）。
  3. 选完后原提示词会自动带入 Imagine 栏，原图会替代实时预览显示；此时修改提示词或兼容参数再提交。
  4. 想做得更精准（如局部修改），改用 **Edit Model 提示框**（已取代旧版独立 Editor）。
- **Discord 参考（仅作人类参考，agent 严禁操作 Discord）**：通过 `/settings` 开启 Remix Mode 或 `/prefer remix` 开关；之后点 `V1–V4` / Vary Region / 刷新 / Pan 会弹出提示词编辑框（`V#` 变体使用设置里的默认 Variation Mode）。
