# Third-Party Licenses & Notices（第三方上游许可与版权声明）

本仓库（`PraiseZhu/project-iris`）自 2026-12-24 起公开。以下列出所有已声明开源/知识共享许可的上游源及其导入范围、版权声明与原文副本。其余 11 个上游源未声明开源许可，均标记为 `license: null` / `private_only: true`。这些内容的版权归原作者，本仓不授予这些内容任何使用许可。

其中 `x-ai-prompts` 来自 [MagicLizi/x-ai-prompts](https://github.com/MagicLizi/x-ai-prompts)，仅收录提示词正文、实测摘要和出处。报告链接固定到同步时的提交。

| Source ID | 上游仓库 | 许可 | 导入范围（适用范围） | 版权/归属摘要 | 许可原文 |
|---|---|---|---|---|---|
| `nereo-v9-prompts` | `nereo-io/awesome-midjourney-v9-prompts` (`00faa3419b20`) | `CC-BY-4.0` | `data/cases.json, assets/**` | Attribution 4.0 International | [notices/nereo-v9-prompts.txt](./notices/nereo-v9-prompts.txt) |
| `jessemetcalfe-realism` | `jessemetcalfe/midjourney-realism` (`dff722634d7d`) | `MIT` | `skills/midjourney-realism/**, gallery/**` | Copyright (c) 2026 Midjourney Realism Prompting contributors | [notices/jessemetcalfe-realism.txt](./notices/jessemetcalfe-realism.txt) |
| `seosoyoung-blog` | `eiaserinnys/seosoyoung-blog` (`613f943951d2`) | `MIT` | `content/gallery/mj-*.md` | Copyright (c) 2026 Jubok Kim | [notices/seosoyoung-blog.txt](./notices/seosoyoung-blog.txt) |
| `rockbenben-lexicon` | `rockbenben/img-prompt` (`35f4f640959d`) | `MIT` | `src/app/data/prompt/prompt-zh.json, src/app/data/prompt/prompt-en.json` | Copyright (c) 2023 rockbenben | [notices/rockbenben-lexicon.txt](./notices/rockbenben-lexicon.txt) |
| `vigozhao-cookbook` | `VigoZhao/AI-Visual-Prompt-Cookbook` (`b842db3a8fd7`) | `MIT` | `data/catalog.json, site/styles-detail.json` | Copyright (c) 2026 VigoZhao | [notices/vigozhao-cookbook.txt](./notices/vigozhao-cookbook.txt) |
| `haaaappyday-spec` | `HaaaappyDay/midjourney-prompt-engineering` (`404d966dc596`) | `MIT` | `**` | Copyright (c) 2026 midjourney-prompt-engineering contributor(s) | [notices/haaaappyday-spec.txt](./notices/haaaappyday-spec.txt) |
| `calesthio-video` | `calesthio/generative-media-skills` (`8c85352d5d75`) | `MIT` | `skills/providers/video-generation/midjourney-video/SKILL.md, skills/providers/video-generation/midjourney-video/EVAL.md` | Copyright (c) 2026 generative-media-skills contributors | [notices/calesthio-video.txt](./notices/calesthio-video.txt) |
| `jawhnycooke-anime` | `jawhnycooke/claude-code-anime-mj` (`981c6a207e6b`) | `MIT` | `plugins/anime-mj/docs/video-animation.md, plugins/anime-mj/docs/sref-library.md` | Copyright (c) 2025 Jawhny Cooke | [notices/jawhnycooke-anime.txt](./notices/jawhnycooke-anime.txt) |
| `shanyu-keyframe` | `shanyu13568021-eng/shanyu-ai-prompts` (`ea45215810e8`) | `MIT` | `01-ai-video-generation/keyframe-首尾帧/提示模板集_25种场景.md` | Copyright (c) 2026 Shanyu (OPCshanyu) | [notices/shanyu-keyframe.txt](./notices/shanyu-keyframe.txt) |

## 维护约定

- 新增或更新带开源/CC 许可的上游源时，必须在 `docs/licenses/notices/<source-id>.txt` 保留其版权与许可全文，并在本页登记适用范围。
- `scripts/validate-manifest.mjs` 会校验每个 `license !== null` 的上游源均已在 `docs/licenses/notices/<id>.txt` 保留声明文件。
