# 06 — V9 已移除参数与常见踩坑清单

- 依据：`docs/official/articles/32199405667853-version.md`、`32859204029709-parameter-list.md`、`33329788681101-legacy-features.md`、`32016412137741-gpu-speed-fast-relax-turbo.md`

## 1. V9 已移除 / 不再支持的参数

在默认 V9 下写出以下参数会被 `scripts/preflight.mjs` 拦截并给出替换建议：

| 旧参数 | 状态 | V9 正确替代方案 |
|---|---|---|
| `--q` / `--quality` | 仅 V7 及更早支持（V8.X / V9 不支持；官方原文：Quality is compatible with versions 7 and earlier） | 用 `--hd` 或 `--thinking` 提质，成图后走 4K Upscaler |
| `--cref` | 角色参考限 V6 和 Niji 6 | 网页通过 `Edit with prompt` 或 `Add` 放入角色图，说明要保留的细节 |
| `--cw` | 随 `--cref` 一起移除 | 用 Edit Model 自然语言描述保留/变更细节 |
| `--oref` | V8.2 起被 Edit Model 替代（仅 V7 可用） | 用 Edit Model 最多 4 张参考图合成 |
| `--ow` | 全方位参考权重限 V7 | 用编辑指令说明要保留的特征，不要把 `--ow` 转换成垫图权重 `--iw` |
| `--stop` | V9 不支持 | 用自然语言描述未完成/草稿质感，或 `--draft` |
| `--turbo` | V9 不支持 Turbo 模式 | 改用 `--fast` 或 `--relax` |
| `::` 多重权重语法 | V9 不支持（如 `cat::2 dog::1`） | 用自然语言句式直接表达画面主体与次要元素比例 |

## 2. 界面侧已下线的能力

新版网页把编辑重排成 Edit Model 工具集，下面这些在旧界面里存在的入口已不可用（不要按老教程去点）：

| 已下线 | 现在的做法 |
|---|---|
| **Layers（图层）** | 不再提供；多层拆分请在外部工具完成后再用 Add 合成 |
| **Retexture（重绘纹理）** | 由 **Change style** 取代 |
| **Conversational mode（会话式模式）** | 新界面不再提供 |
| **Draft（Discord 端）** | V8.X / V9 只支持网页端 Draft；Discord 里加 `--draft` 不生效 |

## 3. 常见写法坑

1. **老教程参数直接照抄**：网上大量 V5/V6/V7 提示词带 `--v 6.1 --q 2 --cref ... --style raw`，在 V9 直接照抄会报错或退回旧模型。正确写法是 `--raw`（不是 `--style raw`）且去掉 `--q`/`--cref`。
2. **画幅小数**：`--ar 1.85:1` 非法，必须化为整数比 `--ar 185:100` 或 `--ar 37:20`；HD 模式下比例上限为 `4:1`（SD 为 `14:1`）。
3. **视频带图片参数**：Video V1 只认 `--motion`/`--raw`/`--loop`/`--end`/`--bs`/`--video`；给视频提示词写 `--ar`/`--sref`/`--v 9` 会被忽略或报错。
4. **Moodboard 配 `--sv`/`--sw`**：官方文档明确 Moodboard 不兼容 `--sv` 与 `--sw`，请改用 `--s` 调节强度。
5. **`--r` 配 `--relax`**：`--repeat` 仅限 Fast 模式，和 `--relax` 冲突。
6. **参数后接正文或紧贴单词**：`cyberpunk--ar 16:9` 或 `--ar 16:9 neon rain` 都会解析失败，参数必须独立空格置于末尾。
7. **把 V7 的 Draft 张数当 V9**。V7 Draft 出 4 张，V8.X 和 V9 Draft 出 **24 张**。估算成本和数量前要确认网页设置。
8. **上传后没选对用途**。默认 `Edit with prompt` 会把附件用于编辑。借构图需切换为 `Use for inspiration`，只借画风请在 `Styles` 选图。详见[网页参考图与权重](./07-web-references.md)。
