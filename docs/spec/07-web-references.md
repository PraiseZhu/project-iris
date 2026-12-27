# 07 网页参考图与权重

先给每张图指定用途，再选模型和权重。**网页上传后默认选中 `Edit with prompt`。只借构图时，要改选 `Use for inspiration`。只借画风时，直接在 `Styles` 中选图。**

## 1. 每张图放在哪

| 想保留什么 | 网页操作 | 正文和张数 | 权重 |
|---|---|---|---|
| 主体、构图、配色 | 在 `Attachments` 选图，切到 `Use for inspiration`（垫图） | 单图必须写正文，描述最终画面。两张以上可以不写正文，直接混图 | `Image weight` 或 `--iw` 调整整组垫图，默认 1 |
| 画风、材质、光影 | 在 `Styles` 选风格图、风格码，或混合使用 | 必须写正文，重点描述画面内容 | 左侧滑杆调各项相对占比。底部 `Style weight` 或 `--sw` 调整整组强度，0–1000，默认 100 |
| 原图细节、具体人物或物件 | 在 `Attachments` 保留 `Edit with prompt`，或在已有图的编辑框下用 `Add` | 写清要保留和改变的部分。张数见下表 | 官方快照未给出编辑图逐张权重。用指令说明每张图的用途 |
| V7 的指定人物、物件或载具 | 在 `Attachments` 选图，再把默认的 `Use for inspiration` 切换为 `Use subject` | 仅一张，必须写正文 | 网页 `Omni Strength` 滑杆或 `--ow`，1–1000，默认 100 |
| V6 或 Niji 6 的指定角色 | 在 `Character Reference` 放角色图 | 旧版功能，按当前网页核实可放张数 | `--cw` 默认且最高 100。调低时更侧重面部。快照未列最低值 |

同一类权重只设置一次。两张风格图可分别调混合比例，随后用一个 `--sw` 改变整体影响。官方快照没有给出单张风格滑杆的数值范围，也没有给出逐张垫图的独立 `--iw`。

## 2. 按版本核对

| 模型 | 垫图 `--iw` | 保持主体一致的做法 |
|---|---|---|
| V9 | 0–3 | 编辑 V9 图时，网页调用 V8.2 Edit Model，最多 4 张编辑图，含原图 |
| V8.2 | 0–3 | Edit Model 最多 4 张编辑图。已打开原图时，`Add` 最多再选 3 张 |
| Niji 8 | 0–2 | 专属编辑模型可附 1–2 张角色参考图 |
| V7 | 0–3 | 用一张 Omni Reference，可同时配垫图与风格参考 |
| V6 | 0–3 | 用 Character Reference |
| Niji 6 | 快照未单列 | 用 Character Reference |

- 需要 V9、V8.2 或 Niji 8 的人物一致性时，走对应编辑流程。不要添加旧版的 `--oref`、`--ow`、`--cref`、`--cw`。
- V8.2 Edit Model 支持同时使用垫图、风格参考和个性化配置。默认尝试沿用第一张编辑图的比例，指定比例用 `--ar`。编辑不兼容 `--tile`，编辑结果暂不支持 Remix。
- V7 Omni 需要约两倍普通 V7 的 GPU 时间（官方 2026-12-17 说明是因按 Turbo mode 计费）。不兼容 Draft mode 与 `--q 4`，也不能用于 Vary Region、Pan、Zoom Out 这类仍走 V6.1 的功能。官方建议通常将 `--ow` 设在 400 以下，超过 400 仍可落在合法范围内。
- 情绪板（Moodboard）不能配 `--sw` 或 `--sv`。用 `--s` 调整体风格化强度。普通个性化配置与情绪板都能用 `--p` 指定，先确认选的是哪一种。
- V6、Niji 6 仅供查阅旧版用法。遇到未收录的版本或未证实的取值，先核对网页，不能套用其他模型的范围或擅自换版。

## 3. 混合使用示例

| 需求 | 选图和设置 | 正文怎么写 |
|---|---|---|
| 用海景构图画一幅水彩港口 | V9。海景放入垫图，`Image weight` 设为 1。两幅水彩放入 `Styles`，让第一幅占比更高，整组 `Style weight` 设为 100 | 描述码头、帆船、日落的位置与光线 |
| 保持角色服装，替换背景 | Niji 8。把正面与侧面两张图放入编辑流程 | 指出保留面部与服装，把背景改成雪后的车站 |
| 保留同一辆车，改变构图与画风 | V7。车放在 Omni，街景作垫图，插画放入 `Styles`。三类权重可各自调整 | 描述车在街道中的位置、视角和光线 |

## 4. 提交前核对

1. 核对网页当前版本、Draft、速度、画幅、可见性和预期张数。网页会保留默认设置，也可能保留上次锁定的参考图。
2. 对照本次要求逐张核对缩略图、顺序和用途。确认风格参考没有误放入编辑图，垫图也没有占用编辑图名额。
3. 网页用菜单选图，已知数字风格码可通过 `--sref` 输入。官方将图片网址与逐图网址加权写法列在 Discord 说明中。不要把链接、本机路径或 Cindy 媒体标识拼入网页提示词，Agent 不操作 Discord。
4. 用户当次明确要求代点，或调用方出示按片授权核对通过时才提交。先按 [Agent 指引](../../AGENTS.md) 预检，每次提交一单。结果不明时不要重复点击。仅准备配方时不上传、不生成。
5. **出图后核对**（普通出图与编辑器 / `Select` 出图均须执行）：逐张打开成图 `More options` 读回可见性（私密应显示 `Make public`），再到 Organize 按 `Published`（当前网页筛选器 `Filters → More filters → Visibility → Public`）筛一次。只核对本单成图，私密单应为零张，获准公开的 `--public` 单应全部出现。发现非预期公开图立即改私密、停止后续提交并上报。

## 5. 官方依据

本卡按 2026-12-19 的官方文字快照整理。网页菜单会更新，操作前以用户当前页面为准。

- [垫图与图片权重](../official/articles/32040250122381-inspiration-images.md)、[风格图与风格码](../official/articles/32180011136653-style-reference.md)、[情绪板](../official/articles/39193335040013-moodboards.md)
- [模型版本与 Niji 8](../official/articles/32199405667853-version.md)、[编辑模型](../official/articles/48495453462797-edit-model.md)、[已有图的 Add 和 Change Style](../official/articles/33329329805581-modifying-your-creations.md)
- [Omni 及其限制](../official/articles/36285124473997-omni-reference.md)、[V7 质量档](../official/articles/32176522101773-quality.md)、[旧版角色与垫图权重](../official/articles/33329788681101-legacy-features.md)

## 离线跨通道计划

从 `scripts/lib/media-recipe.mjs` 导入 `compileMediaRecipe`。输入示例如下，另传同一实例的完整 `ability` 查询响应。正文只写描述，图号从 1 起，数字风格码用字符串 `sref`。

```json
{"prompt":"tram","version":"9","ratio":"3:4","iw":1.5,"sw":180,"images":[{"role":"edit","image":4},{"role":"inspiration","image":1},{"role":"style","image":3,"share":2},{"role":"style","image":2,"share":1}]}
```

返回 `media-recipe/v1`。按 `bindings` 的零起始槽位保留原顺序，第一张编辑图为底图，占四个编辑名额之一。构图与风格独立计数。按 `settings.engine` 核对实际引擎，V9 入口的编辑结果记在 8.2。每项份额用网页滑杆设置，组权重只设一次。缺声明时看 `differences`，不可改为混图。仅当 `web.ok` 成立才可交付网页配方，仍须人工核对与授权。

`ok` 只表示目标校验结果。正式入口只生成支持的文生图请求描述。离线测试可单独传 `target`（见 `tests/fixtures/media-recipe/edit.json`），逐一声明字段、必填项、有序角色、画幅和份额支持，返回的模拟请求禁止执行。两者都不发单。入箱仅收确认选用且有任务来源的原生结果，分享时使用 `sharedEvidence` 白名单，禁止公开本机记录。
