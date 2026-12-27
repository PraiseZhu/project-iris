# Project Iris

> 创建日期：2026-12-14 | 技术栈：Node.js (ESM, zero-dependency) | 仓库：`PraiseZhu/project-iris`（公开）

## Agent 入口

请先阅读 [AGENTS.md](./AGENTS.md) 获取完整资源查询、Prompt 校验、实测入箱（inbox）与合规禁令。

## 项目目标

Midjourney 资源库：官方用法规范（`docs/spec/`）、官方文字快照（`docs/official/`）、上游资源卡与词条（`data/`）、风格墙与视频帧墙（`README.md` + `docs/gallery/` + `media/`），供 Cindy 各 agent 调用，由 M4 PRO 工作台同步管家每日 06:00 维护。

另从上游每日同步 X 实战 AI 提示词到 `data/ai-prompts/`，仅通过 `--type ai_prompt` 查询。

## 校验与测试

- 全套检查与测试：`npm test`
- 单独校验：`npm run validate:manifest`、`npm run validate:cards`、`npm run check:no-mj`、`npm run check:readme`

## 版本管理与协作

- 详见 `VERSIONING.md`。
- 严禁将 `_tmp/`、`inbox/` 或任何密钥文件提交入库。
- 定时任务与脚本一律通过 PraiseBuild GitHub App 令牌推送，禁止访问 MJ 非文档站点。
