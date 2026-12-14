# MJ 资源库上游收录清单（证据记录）

- 核实日期：2026-12-13（Asia/Shanghai），全部用 GitHub 接口实读，不凭上一轮调研结论。
- 核实范围：75 个仓拿到元数据和完整文件树；其中 44 个仓下载了关键数据文件逐条统计。搜索结果里另有约 30 个是灌水、广告、接口推销或与资源无关的小工具，按描述排除，未下载。
- 反证检查：按星数列出前 25 个 MJ 相关仓，没有一个是「仍在维护、专门收 MJ 提示词或风格码」的大库——高星仓多是聊天界面、MJ 代理接口（违反条款）、通用课程，或 2025 年前停更的老库（willwulfken）。
- 原始输出：同目录 `meta-round1.txt`、`meta-round2.txt`、`probe-batch1.txt` 至 `probe-batch7.txt`、`search-raw.jsonl`。
- 分级含义：A 每日跟踪（每天比对提交，变了才拉）；B 一次性收录（固定在核实时的提交，不每天查）；C 只留书签（不导入，记原因）；D 排除。
- 样图规则：只收仓内图片文件或作者自有图床；任何 MJ 域名（cdn.midjourney.com、*.mj.run）一律不下载。

## A. 每日跟踪（10 个仓）

| 仓库 | 收什么（路径） | 规模（实测） | 样图 | 许可 | 星 / 最近提交 / 近 30 天提交 | 理由 |
|---|---|---|---|---|---|---|
| nereo-io/awesome-midjourney-v9-prompts | data/cases.json、assets/ | 38 条 V9 案例，7 类（电影科幻 7、人像 6、风格插画 6、海报排字 5、角色概念 5、建筑室内 5、商业摄影 4）；21 条明写 --v 9，5 条用 --thinking，13 处 --sref | 仓内 38 张（约 110 KB/张） | CC BY 4.0（LICENSE 原文） | 0 / 12-12 / 1 | 唯一成规模的 V9 原生案例库，字段齐（作者、推文链接、点赞、多语标题） |
| jessemetcalfe/midjourney-realism | skills/midjourney-realism/**、gallery/** | references/examples.md 含 14 处 --v 9；gallery 17 张 | 仓内 17 张 | MIT | 0 / 12-12 / 4 | V9 写实与去 AI 味写法，带实拍样图 |
| mia981028/style-atlas | styles.json、images/ | 15 个 V9 风格配方（sref + 多个 profile 叠加 + HEX 色卡） | 仓内 44 张 | 无 | 0 / 12-10 / 39 | V9 风格墙；活跃 |
| sue1231511/skills-repository | 只取 ai-prompts-mj-sref/ | 89 张中文风格码卡（来源 X 链接、核验日期、适合场景、标签） | 无 | 无 | 14 / 12-13 / 60 | 每天新增风格码，中文说明，逐条核验原帖 |
| eiaserinnys/seosoyoung-blog | 只取 content/gallery/mj-*.md | 「MJ 画风目录 100」：同一形象画成 100 种风格，101 个 --sref，201 张图（--v 7 59 处、--niji 39 处）；另一篇 V9 英伦艺术摄影 4 条（--exp） | 作者图床 pub-236dc9dc170e487faec4c8b5e2d084c6.r2.dev（非 MJ 域名） | MIT | 12 / 12-12 / ≥100（博客整体） | 同一主体对比风格，最适合做风格墙；样图实测可下载（示例 606239494.jpg，HTTP 200，250 KB） |
| daiyixiang666/awesome-ai-video-prompts | data/works.json 中 model 含 Midjourney 的条目、docs/thumbs/ | 557 条里 153 条 MJ 作品（X 143、TikTok 10），79 条带提示词；中文标签：画风、地域氛围、题材、情绪、用途 | 25 张封面图（约 23 KB/张） | 无 | 1 / 12-03 / 2 | 唯一成规模的 MJ 视频作品集，视频帧墙起点 |
| rockbenben/img-prompt | src/app/data/prompt/prompt-zh.json、prompt-en.json | 5,040 个中英对照词（object/attribute 两级分类） | 外站 img.aishort.top，不收 | MIT | 378 / 11-26 / 6 | 中文想法转英文提示词 |
| VigoZhao/AI-Visual-Prompt-Cookbook | data/catalog.json、site/styles-detail.json | 351 套风格（摘要、中文、锚点词、可替换变量、画幅、相似风格） | 仓内 3,205 张，但未标生成模型，不当 MJ 样图收 | MIT | 980 / 12-09 / 19 | 风格词典 |
| HaaaappyDay/midjourney-prompt-engineering | 全部（15 个文件） | parameters.md 含 V9 9 处、Niji 8、--thinking | 无 | MIT | 1 / 12-10 / 2 | 已按 V9 校准的规范蒸馏，只作官方文档对照 |
| FarAwayAI-lab/media-prompt-craft | 全部（12 个文件） | midjourney.md 含 V9 11 处；另有 seedance.md、google-veo.md、kling.md、google-nano-banana.md | 无 | 无 | 0 / 12-11 / 3 | 规范对照；Seedance 写法供「MJ 首帧 + Seedance」路线用 |

## B. 一次性收录（9 个仓）

| 仓库 | 收什么 | 规模（实测） | 样图 | 许可 | 最近提交 | 理由与收法 |
|---|---|---|---|---|---|---|
| jokerfree/Midjourney-SREF | data/srefs.json、assets/ | 9,298 条：sref-midjourney 4,728、midlibrary 4,462、srefhunt 178；版本标记 8.2 有 4,400、4 有 4,376；分类前列 sketch 1,905、painting 850、surreal 763、comic 728、cyberpunk 408 | 仓内 9,246 张缩略图（平均约 21 KB） | 无；数据抓自 sref-midjourney.com 与 midlibrary | 10-29 | 只收 sref-midjourney 与 srefhunt 来源的风格码；按收藏数取前 1,500 张缩略图，其余只进索引；midlibrary 的 V4 年代风格词不收 |
| Bloginya/mj-sref-library | data.js | 1,659 个 --sref + 38 个 --profile + 174 组混搭，均带标签 | 无仓内图；样例是 MJ 作品编号（如 00960314-…/0_0） | 无 | 09-21 | 只收文字；样例做成 MJ 作品页链接，由用户在浏览器里点开 |
| LINYIQ66/rare-style-explorer | style_library.json | 620 种冷门风格（中文名、英文 tokens、类别、视觉 DNA、材质色彩光线、建议强度、容易翻车、补救提示）+ 7 条组合语法 + 7 个模板 + 24 个示例 | 无 | 无 | 07-09 | 中文风格混搭最好用的一份 |
| observerfriendly/mj-reference | data/keywords.json | 4,951 个风格关键词，25 类；全部源自 willwulfken 的 V4 页面 | 链到 willwulfken 的 V4 图，不收 | 无 | 11-29 | 经典风格词全集，机器可读；params.json 是 V8.2 的，不收 |
| calesthio/generative-media-skills | 只取 skills/providers/video-generation/midjourney-video/SKILL.md、EVAL.md | Video V1 写法与评测清单（2026-07-10 核实） | 无 | MIT（281 星） | 07-14 | 视频写法参考；同仓图片技能是 V7/V8.1，不收 |
| jawhnycooke/claude-code-anime-mj | plugins/anime-mj/docs/video-animation.md、sref-library.md | --motion 写法 44 处、Niji 11 处；动漫风格码 | 无 | MIT（15 星） | 2025-12-09 | 动漫视频动效；LSX-ink/managing-work 是它的拷贝（文件大小逐字节相同），收原版 |
| savanasunilkumar/split_second | midjourney_video_prompts.md、assets/*.mp4 | --motion 13 处、--raw 11 处；4 段视频（4–7.7 MB） | 从 4 段视频截 4 张三帧图 | 无 | 04-23 | 推断这 4 段视频由该文件的 MJ 提示词生成（文件名与项目说明一致，未逐帧核对） |
| shanyu13568021-eng/shanyu-ai-prompts | 只取 01-ai-video-generation/keyframe-首尾帧/提示模板集_25种场景.md | 25 种中文首尾帧转场模板 | 无 | MIT | 12-12 | MJ 视频 --end 首尾帧写法；同仓 MJ 6.1 旧提示词不收 |
| fortunto2/superduperai-landing | 只取 public/markdown/blog/en/midjourney-v1-video.md | 一篇 Video V1 提示词合集（--motion 5 处） | 无 | 无 | 11-02 | 视频提示词样例 |

## C. 只留书签（不导入）

| 仓库 | 原因（实测） |
|---|---|
| YouMind-OpenLab/ai-image-prompts-skill（1,430 星，MIT） | game-asset.json 732 条里只有 11 条用 MJ 参数，主要是 GPT Image / Nano Banana 自然语言提示词 |
| ailingqu/awesome-image-video-prompts-updating（835 MB） | x-examples 2,171 条里 Midjourney 34 条；prompts.json 2,324 条里 0 条 |
| BaYue-SYJ/shuixian-prompts（653 星） | part1 1,810 条里 29 条带 MJ 参数；数据里写明 ALL RIGHTS RESERVED |
| levi-qiao/ai-video-library（MIT） | 444 条逐条核验，质量高，但 MJ 只有 6 条，主要是 Seedance 2.x / Runway；走 Seedance 路线时再收 |
| BeatAPI/awesome-midjourney-v9-prompts | 名为 V9，60 条实为 V8.x 基线；README 推广自家图像接口；LICENSE 文件不存在 |
| Hao0321/ai-media-generator（286 星）、pbotsaris/midjourney-skill、avienor/midjourney-prompts | V7/V8.x 年代写法，已过时 |
| Nihilist-ZIO/prompt-library（232 星，MIT） | 含少量 V8 年代中文写实人像 MJ 段落，量小 |
| willwulfken/MidJourney-Styles-and-Keywords-Reference（12,326 星，24.6 GB） | V2–V4 年代；关键词已经通过 observerfriendly 的 JSON 收录 |
| Rylaispirit/cinematic-video-prompt-skill、CyberJ0605/cinematic-video-prompt-engineer-skill（MIT） | 通用电影运镜词表，不针对 MJ；CyberJ0605 的 4 段示例视频不是 MJ 出的 |
| wquguru/shisei（627 星，Apache-2.0） | 288 个姿势 + 68 个场景，四语；20,751 张样图太大；做角色图时再收文字 |
| alirezach/glossary-of-design（README 写 CC BY-SA 4.0） | 531 种设计风格（全球 485、伊朗 46），样图为 AI 生成但模型未知 |
| WeryAI-Developer/awesome-ai-video-benchmarks（MIT） | 50 条视频/图像标准测试提示词，可作试样备选 |
| niobium617/prompt-reverse-engineer-skill（MIT） | 看图反推提示词的技能；MJ 自带 /describe |
| wchao6891/PromptDirector（337 星，Apache-2.0） | 浏览器里「刷到就存」的提示词收集插件 |
| transitive-bullshit/skills（midjourney-images） | 用浏览器操作 MJ 网页的技能，V8.x 界面 |
| 2053197099/midjourney-wuxia-environments、2053197099/midjourney-oriental-game-characters、dashian1/monumental-civilization-aesthetics | 东方武侠场景、游戏角色、巨构文明的中文写法技能，无许可证；做游戏美术时可收 |
| wangjs-jacky/niji-prompt-alchemy、wangjs-jacky/wk-jacky-ova-mechanics | Niji 8 风格实验，2026-12-13 刚建，先观察 |
| leolx0623-art/midjourney-prompt-assistant（MIT） | 双语 MJ 写法技能，10 月停更，V8 年代 |
| thinkingjimmy/Learning-Prompt（5,301 星）、TanShilongMario/PromptFill（1,963 星） | 前者是通用提示词课程（含 MJ 入门），后者是多模型提示词填空工具，都不是 MJ 资源库 |
| xianwins4ever-ux/director-visual-color-cards | 200 位导演色卡，但仓内放了电影截图（版权素材） |

## D. 排除

| 类别 | 仓库 | 原因 |
|---|---|---|
| 灌水 / 广告 | t9hid1p6ue2a、xbuu0、cvrwq0、apimartcgk9repgu、h5fd0cofy、ocvewn2-9ueo、l-ca0、sfpxvicw 的 midjourney-prompts 系列；4 个 nor-canvas-online-midjourney-niji-8 | 随机用户名、同日建、体积相同；README 外链指向 go.apimart.ai / api.apimart.ai（实测 xbuu0） |
| 违反 MJ 条款的自动化或第三方接口 | Dooy/chatgpt-web-midjourney-proxy、novicezk/midjourney-proxy、zcpua/midjourney-api、remorses/egaki、thenavidm/midjourney-mcp-cli、AceDataCloud/MidjourneyMCP、trueai-org/midjourney-proxy、AresJimmy25/agy-midjourney-explore、JustinPerea/midjourney-cc-skill、QuickLinkNet/testcafe-midjourney-bot、runapi-ai/midjourney、verdantflarehub/verdantflare-app-apimart、martianzhang/aigc-cli、kajica2/digital-twin | 自动操作 MJ 网页、逆向接口或第三方 MJ 接口；MJ 条款禁止自动化 |
| 许可 / 来源 | AlonAI4/forge、linuxing3/Prompt-Optimization | 前者保留全部权利；后者整站抓取 promptsref.com |
| 空 / 重复 / 无实质内容 | huihuihui-wq/rainy-night-image-prompts（空仓）、LSX-ink/managing-work（拷贝，整仓 5.9 GB）、Wanrd0Geri/midjourney-prompt（已归档，数据是 YouMind 拷贝）、Edison-Deep/mj-sref（只有 21 张图）、jtatum/srefs（数据在对方云存储）、jiuhan/oddball-hospital（只有图）、alexfisenkov/aimaster（V8.2 教程）、cliprise/awesome-image-to-video-prompts、ai9app/AI-Cinematic-Prompt-Director、paran-coder/midjourney-sref-combiner（837 个裸码）、illsound-cmd/unipromter-v4、illsound-cmd/mj-mutator、proyavan-code/sanzo-wada-midjourney-palettes、bnprt-lab/midjourney-prompts-for-stock-photos、SachiraChin/workflowmanager、Benrobo/ascend、deomiarn/claude-setup-template、1394780571zkm-coder/prompt-atelier | 没有可用的 MJ 资源，或只有一段已被官方规范覆盖的说明，或只是桌面小工具 |

## 对执行方案的调整

1. 联网白名单：在 GitHub 三个域名和 docs.midjourney.com 之外，允许清单里逐个登记的非 MJ 作者图床（目前只有 eiaserinnys 的 r2.dev）。MJ 域名仍一律禁止。
2. 清单字段新增 `sync: daily | once`；`once` 的源固定在核实时的提交 SHA，不每日检查。
3. 预览图配额：jokerfree 1,500（按收藏数），其余源全收；首批约 1,830 张，低于原定 2,000。
4. Bloginya 的样例只生成 MJ 作品页链接，链接格式在建仓时按官方页面核实。
5. 视频帧墙起步素材：daiyixiang666 的 25 张封面 + split_second 4 段视频截出的 4 张三帧图。

## 未核实与风险

- 10 个收录源没写许可证（默认保留所有权利），只能放私有仓自用，不能公开。
- jokerfree 的数据抓自 sref-midjourney.com 和 midlibrary，两站的使用条款未核实。
- 风格码大多来自 V8.2 年代；按官方文档，旧风格码在 V9 可用，但效果可能不同，样图要标「V8 样图」。
- V9 原生内容目前约 71 条（nereo 38 + jessemetcalfe 14 + mia981028 15 + eiaserinnys 4），多数源建立不到一周，是否持续更新未知。
- split_second 的 4 段视频由 MJ 生成属推断。
