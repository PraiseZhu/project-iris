# 04 — Niji 8 二次元与东方美学规范

- 依据：`docs/official/articles/32199405667853-version.md`、`33329788681101-legacy-features.md`、`32433330574221-personalization.md`

## 核心特性

- **调用方式**：提示词末尾加 `--niji 8`（**不能**与 `--v` / `--version` 同时出现）。
- **发布时间**：2026-11-24（Midjourney 与 Spellbrush 联合开发）。
- **画面表现**：兼具 Niji 7 的精致线稿/细节清晰度与 Niji 6 的多样性，更快且空间关系理解显著提升，能够排布简单的多格漫画分镜。
- **提示词长度建议**：较短的提示词会带来更高的角色与构图多样性；长提示词更贴近字面控制。
- **风格与分辨率**：支持 `--sref`、Moodboards、`--p`（拥有独立 Niji Global Profile）以及 `--hd`（2048px）。

## 角色一致性与编辑

- Niji 8 拥有专属编辑模型，**取代了 Niji 6 时代的 `--cref` 角色参考**。
- 做角色跨场景一致时，在编辑流程中附带 **1–2 张角色参考图**。用文字指出要保留的角色特征，无需 `--cw` 或 `--ow`。
- 只借构图时，在 `Attachments` 选 `Use for inspiration`。Niji 8 的 `--iw` 为 **0–2**，默认 **1**。只借画风时，在 `Styles` 选图。详见[网页参考图与权重](./07-web-references.md)。

## 历史版本参考

- `--niji 7`（2026-01-09）：更偏字面、线条扁平干净。
- `--niji 6`（2024-06-07）：支持短日文假名与简单汉字渲染。
- `--niji 5` 专属 `--style cute/expressive/original/scenic` 仅属历史版本，不适用于 Niji 8。
