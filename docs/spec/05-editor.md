# 05 — V9 图像编辑（V8.2 Edit Model）规范

- 依据：`docs/official/articles/32199405667853-version.md`、`48495453462797-edit-model.md`、`33329329805581-modifying-your-creations.md`、`32764383466893-editor.md`

## 1. 架构要点

- **对 V9 成图进行编辑时，底层使用更新后的 V8.2 Edit Model**（产出的编辑结果为 V8.2 图像，V9 发布时同步增强了跨场景人脸与角色细节保持能力）。
- Edit Model 已正式取代旧版的 **Omni Reference（`--oref`）**、**Character Reference（`--cref`）** 与独立 **Retexture** 工具。
- 新版网页已用详情页右侧 **Creation actions** 取代旧 Editor 独立入口，并在右侧维护完整编辑历史链。

## 2. 常用编辑操作

| 工具 | 作用 | 写法建议 |
|---|---|---|
| **Edit with prompt**（`--edit`） | 自然语言改图 | **只描述要改的部分**（如 `"make it nighttime, add neon reflections"`），不要重写整幅场景 |
| **Select** | 局部涂抹/点选重绘 | 仅重绘选中区域，未选区域保持不变 |
| **Reframe** | 扩图 / 平移 / 改画幅 | 替代旧 Pan / Zoom Out，可配文字引导新增空白区域内容 |
| **Add** | 多图合成与角色/物体迁移 | 除原图外最多再加 **3 张参考图**（共 4 张），用来锁人物脸部或把道具放进新场景 |
| **Change Style** | 一键套用 `--sref` / Moodboard 重绘 | 强度四档（Low / Mid / Full / Double），输出为 V8.2 |

## 3. 可见性与合规提醒

- 使用 Edit Model 编辑画廊图或外部上传图时，结果会自动进入 Create / Organize 页面；若未开启 Stealth Mode，其他成员可见。
- 编辑外部上传人物图时，须遵守官方 External Image Guidelines，禁止未授权或贬损性伪造。
