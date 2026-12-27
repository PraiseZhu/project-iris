# Project Iris — Midjourney 资源库与 X 实战 AI 提示词

> **许可声明：仅自用，按各源许可。本仓自 2026-12-24 起公开。9 个开源/CC 许可原文与适用范围见 [docs/licenses/THIRD_PARTY_NOTICES.md](docs/licenses/THIRD_PARTY_NOTICES.md)。其余 11 个上游源未声明开源许可，相关内容的版权归原作者，本仓不授予这些内容任何使用许可。**
> **合规声明：本库与维护伙伴绝不自动化访问 `midjourney.com` / `cdn.midjourney.com` / Discord MJ；仅允许每日最多 1 次从 `docs.midjourney.com` 拉取纯文字官方规范快照。**

当前基准：**Midjourney V9**（默认） · **Niji 8** · **Video V1** ｜ 资源卡 **11741** 张（V9 原生原文 **81** 张 · 规范与跨模型参考 **102** 张） · 词条 **11069** 条 · 本地缩略图 **2843** 张（145.58 MB） · 上游源 **20** 个（每日跟踪 11 / 一次性收录 9）

---

## 1. 我的实测

| 作品 / 风格 | 作品 / 风格 | 作品 / 风格 | 作品 / 风格 |
| :---: | :---: | :---: | :---: |
| <a href="media/mine/mine-2026-12-22-m1-max-92104de0.jpg"><img src="media/mine/mine-2026-12-22-m1-max-92104de0.jpg" width="180" alt="雨夜白渡鸦双联头像"></a><br>[**雨夜白渡鸦双联头像**](media/mine/mine-2026-12-22-m1-max-92104de0.jpg)<br>`--no human faces, lettering, borders, smok` · V9 网页实测 | <a href="media/mine/mine-2026-12-22-m1-max-95fc85bf.jpg"><img src="media/mine/mine-2026-12-22-m1-max-95fc85bf.jpg" width="180" alt="悬浮球体与一小块晴天双联头像"></a><br>[**悬浮球体与一小块晴天双联头像**](media/mine/mine-2026-12-22-m1-max-95fc85bf.jpg)<br>`--no lettering, logos, borders, people --a` · V9 网页实测 |  |  |

## 2. 风格墙

> 缩略图规格说明：原图宽度 ≥512px 的样图均按宽度 **512px** 等比压缩（单张 ≤150 KB）；**原图本身宽度小于 512px 的小图保持原宽不放大**（避免插值糊化）。

### 2.1 V9 原生案例与风格配方（精选 12 张 · 原文可追溯）

查看完整 **60** 张 V9 原生风格墙：[docs/gallery/styles-v9.md](docs/gallery/styles-v9.md) ｜ V8 / Niji 8 及其他版本样图（**28** 条）：[docs/gallery/styles-other.md](docs/gallery/styles-other.md)

| 作品 / 风格 | 作品 / 风格 | 作品 / 风格 | 作品 / 风格 |
| :---: | :---: | :---: | :---: |
| <a href="docs/gallery/styles-v9.md#nereo-001-90s-tennis-club-editorial"><img src="media/styles/nereo-001-90s-tennis-club-editorial.jpg" width="180" alt="90年代复古网球俱乐部运动时尚大片"></a><br>[**90年代复古网球俱乐部运动时尚大片**](docs/gallery/styles-v9.md#nereo-001-90s-tennis-club-editorial)<br>`--ar 4:5 --raw` · V9 样图 | <a href="docs/gallery/styles-v9.md#nereo-002-macro-freckles-golden-sunlight"><img src="media/styles/nereo-002-macro-freckles-golden-sunlight.jpg" width="180" alt="微距金色侧光雀斑双眸特写人像"></a><br>[**微距金色侧光雀斑双眸特写人像**](docs/gallery/styles-v9.md#nereo-002-macro-freckles-golden-sunlight)<br>`v9` · V9 样图 | <a href="docs/gallery/styles-v9.md#nereo-003-candid-fujifilm-restaurant-toast"><img src="media/styles/nereo-003-candid-fujifilm-restaurant-toast.jpg" width="180" alt="富士 X100V 第一视角餐厅举杯抓拍"></a><br>[**富士 X100V 第一视角餐厅举杯抓拍**](docs/gallery/styles-v9.md#nereo-003-candid-fujifilm-restaurant-toast)<br>`v9` · V9 样图 | <a href="docs/gallery/styles-v9.md#nereo-035-4k-skin-texture-wizard-thinking"><img src="media/styles/nereo-035-4k-skin-texture-wizard-thinking.jpg" width="180" alt="4K 毛孔级真实皮肤与单反自然光人像（--thinking）"></a><br>[**4K 毛孔级真实皮肤与单反自然光人像（--thinking）**](docs/gallery/styles-v9.md#nereo-035-4k-skin-texture-wizard-thinking)<br>`--ar 3:2 --raw --stylize 150 --hd --thinki` · V9 样图 |
| <a href="docs/gallery/styles-v9.md#jesse-gal-open-studio"><img src="media/styles/jesse-gal-open-studio.jpg" width="180" alt="Open Studio (available-light)"></a><br>[**Open Studio (available-light)**](docs/gallery/styles-v9.md#jesse-gal-open-studio)<br>`--ar 3:4 --v 9 --raw --s 45 --c 0 --hd` · V9 样图 | <a href="docs/gallery/styles-v9.md#jesse-gal-stillness"><img src="media/styles/jesse-gal-stillness.jpg" width="180" alt="Stillness (available-light)"></a><br>[**Stillness (available-light)**](docs/gallery/styles-v9.md#jesse-gal-stillness)<br>`--ar 3:4 --v 9 --raw --s 45 --c 0 --hd` · V9 样图 | <a href="docs/gallery/styles-v9.md#jesse-gal-silver"><img src="media/styles/jesse-gal-silver.jpg" width="180" alt="Silver (available-light)"></a><br>[**Silver (available-light)**](docs/gallery/styles-v9.md#jesse-gal-silver)<br>`--ar 3:4 --v 9 --raw --s 45 --c 0 --hd` · V9 样图 | <a href="docs/gallery/styles-v9.md#jesse-gal-voice-note"><img src="media/styles/jesse-gal-voice-note.jpg" width="180" alt="Voice Note (available-light)"></a><br>[**Voice Note (available-light)**](docs/gallery/styles-v9.md#jesse-gal-voice-note)<br>`--ar 3:4 --v 9 --raw --s 30 --c 0 --hd` · V9 样图 |
| <a href="docs/gallery/styles-v9.md#mia-mix-3633824304-z7c2z8i"><img src="media/styles/mia-mix-3633824304-z7c2z8i.jpg" width="180" alt="复古网点角色设定"></a><br>[**复古网点角色设定**](docs/gallery/styles-v9.md#mia-mix-3633824304-z7c2z8i)<br>`--ar 3:4 --sref 3633824304 3683770044::3.5` · V9 样图 (5图) | <a href="docs/gallery/styles-v9.md#mia-mix-1irsfzt"><img src="media/styles/mia-mix-1irsfzt.jpg" width="180" alt="sref 3529837638"></a><br>[**sref 3529837638**](docs/gallery/styles-v9.md#mia-mix-1irsfzt)<br>`--sref 3529837638 --profile 423jq1r --prof` · V9 样图 (2图) | <a href="docs/gallery/styles-v9.md#seo-v9-01"><img src="media/styles/seo-v9-01.jpg" width="180" alt="V9 英伦艺术摄影：트라이플 앞의 눈물"></a><br>[**V9 英伦艺术摄影：트라이플 앞의 눈물**](docs/gallery/styles-v9.md#seo-v9-01)<br>`--ar 4:5 --v 9 --exp 40 --stylize 400` · V9 样图 | <a href="docs/gallery/styles-v9.md#seo-v9-02"><img src="media/styles/seo-v9-02.jpg" width="180" alt="V9 英伦艺术摄影：빙고장의 EYES DOWN"></a><br>[**V9 英伦艺术摄影：빙고장의 EYES DOWN**](docs/gallery/styles-v9.md#seo-v9-02)<br>`--ar 3:2 --v 9 --exp 40 --stylize 400 --hd` · V9 样图 (2图) |

### 2.2 同主体画风对照（精选 8 张 · 画风目录 100）

查看全部 **101** 条同主体对照（含单图与四宫格多图）：[docs/gallery/styles-catalog-100.md](docs/gallery/styles-catalog-100.md)

| 作品 / 风格 | 作品 / 风格 | 作品 / 风格 | 作品 / 风格 |
| :---: | :---: | :---: | :---: |
| <a href="docs/gallery/styles-catalog-100.md#seo-cat100-001-606239494"><img src="media/styles/seo-cat100-001-606239494.jpg" width="180" alt="001 촘촘한 해칭과 펜선, 고대비 청년만화"></a><br>[**001 촘촘한 해칭과 펜선, 고대비 청년만화**](docs/gallery/styles-catalog-100.md#seo-cat100-001-606239494)<br>`--sref 606239494 --v 7 --sv 6` · V7 同主体对比样图 (2图) | <a href="docs/gallery/styles-catalog-100.md#seo-cat100-002-1367659478"><img src="media/styles/seo-cat100-002-1367659478.jpg" width="180" alt="002 연한 회색 톤, 단순한 선, 둥근 눈"></a><br>[**002 연한 회색 톤, 단순한 선, 둥근 눈**](docs/gallery/styles-catalog-100.md#seo-cat100-002-1367659478)<br>`--sref 1367659478 --v 6.1` · V6.1 同主体对比样图 (2图) | <a href="docs/gallery/styles-catalog-100.md#seo-cat100-003-2787751998"><img src="media/styles/seo-cat100-003-2787751998.jpg" width="180" alt="003 굵은 먹 면과 흑백 대비, 성숙한 얼굴"></a><br>[**003 굵은 먹 면과 흑백 대비, 성숙한 얼굴**](docs/gallery/styles-catalog-100.md#seo-cat100-003-2787751998)<br>`--sref 2787751998 --v 7 --sv 6` · V7 同主体对比样图 (2图) | <a href="docs/gallery/styles-catalog-100.md#seo-cat100-004-3039995348"><img src="media/styles/seo-cat100-004-3039995348.jpg" width="180" alt="004 깔끔한 펜선, 넓은 검정 면, 스크린톤"></a><br>[**004 깔끔한 펜선, 넓은 검정 면, 스크린톤**](docs/gallery/styles-catalog-100.md#seo-cat100-004-3039995348)<br>`--sref 3039995348 --niji 7` · Niji 7 同主体对比样图 (2图) |
| <a href="docs/gallery/styles-catalog-100.md#seo-cat100-005-821489068"><img src="media/styles/seo-cat100-005-821489068.jpg" width="180" alt="005 가는 선과 회색 톤, 섬세한 옷 주름"></a><br>[**005 가는 선과 회색 톤, 섬세한 옷 주름**](docs/gallery/styles-catalog-100.md#seo-cat100-005-821489068)<br>`--sref 821489068 --niji 7` · Niji 7 同主体对比样图 (2图) | <a href="docs/gallery/styles-catalog-100.md#seo-cat100-006-423367548"><img src="media/styles/seo-cat100-006-423367548.jpg" width="180" alt="006 굵은 먹 면, 검정 의상, 선명 대비"></a><br>[**006 굵은 먹 면, 검정 의상, 선명 대비**](docs/gallery/styles-catalog-100.md#seo-cat100-006-423367548)<br>`--sref 423367548 --niji 7` · Niji 7 同主体对比样图 (2图) | <a href="docs/gallery/styles-catalog-100.md#seo-cat100-007-1304956996"><img src="media/styles/seo-cat100-007-1304956996.jpg" width="180" alt="007 회색 톤 매끈한 선, 흰 서가"></a><br>[**007 회색 톤 매끈한 선, 흰 서가**](docs/gallery/styles-catalog-100.md#seo-cat100-007-1304956996)<br>`--sref 1304956996 --niji 7` · Niji 7 同主体对比样图 (2图) | <a href="docs/gallery/styles-catalog-100.md#seo-cat100-008-4283510526"><img src="media/styles/seo-cat100-008-4283510526.jpg" width="180" alt="008 세밀한 펜선 흑백, 스크린톤 서가"></a><br>[**008 세밀한 펜선 흑백, 스크린톤 서가**](docs/gallery/styles-catalog-100.md#seo-cat100-008-4283510526)<br>`--sref 4283510526 --v 7 --sv 6` · V7 同主体对比样图 (2图) |

### 2.3 精选 SREF 风格码（精选 8 张 · V8.2 样图 / 已实测）

分页浏览全部 **2500** 张 SREF 缩略图（V8.2 样图 **1000** 张 · 旧版 sv4 归档 **1366** 张）：[第 1 页（1–100）](docs/gallery/styles-sref-p1.md) · [第 2 页（101–200）](docs/gallery/styles-sref-p2.md) · [第 3 页（201–300）](docs/gallery/styles-sref-p3.md) · [第 4 页（301–400）](docs/gallery/styles-sref-p4.md) · [第 5 页（401–500）](docs/gallery/styles-sref-p5.md) · [第 6 页（501–600）](docs/gallery/styles-sref-p6.md) · [第 7 页（601–700）](docs/gallery/styles-sref-p7.md) · [第 8 页（701–800）](docs/gallery/styles-sref-p8.md) · [第 9 页（801–900）](docs/gallery/styles-sref-p9.md) · [第 10 页（901–1000）](docs/gallery/styles-sref-p10.md) · [第 11 页（1001–1100）](docs/gallery/styles-sref-p11.md) · [第 12 页（1101–1200）](docs/gallery/styles-sref-p12.md) · [第 13 页（1201–1300）](docs/gallery/styles-sref-p13.md) · [第 14 页（1301–1400）](docs/gallery/styles-sref-p14.md) · [第 15 页（1401–1500）](docs/gallery/styles-sref-p15.md) · [第 16 页（1501–1600）](docs/gallery/styles-sref-p16.md) · [第 17 页（1601–1700）](docs/gallery/styles-sref-p17.md) · [第 18 页（1701–1800）](docs/gallery/styles-sref-p18.md) · [第 19 页（1801–1900）](docs/gallery/styles-sref-p19.md) · [第 20 页（1901–2000）](docs/gallery/styles-sref-p20.md) · [第 21 页（2001–2100）](docs/gallery/styles-sref-p21.md) · [第 22 页（2101–2200）](docs/gallery/styles-sref-p22.md) · [第 23 页（2201–2300）](docs/gallery/styles-sref-p23.md) · [第 24 页（2301–2400）](docs/gallery/styles-sref-p24.md) · [第 25 页（2401–2500）](docs/gallery/styles-sref-p25.md)

| 作品 / 风格 | 作品 / 风格 | 作品 / 风格 | 作品 / 风格 |
| :---: | :---: | :---: | :---: |
| <a href="docs/gallery/styles-sref-p1.md#jf-sref-10000"><img src="media/styles/jf-sref-10000.jpg" width="180" alt="Operatic Mosaic"></a><br>[**Operatic Mosaic**](docs/gallery/styles-sref-p1.md#jf-sref-10000)<br>`--sref 10000 --v 8.2` · V8.2 样图 | <a href="docs/gallery/styles-sref-p1.md#jf-sref-1001126442"><img src="media/styles/jf-sref-1001126442.jpg" width="180" alt="Hagiovapography"></a><br>[**Hagiovapography**](docs/gallery/styles-sref-p1.md#jf-sref-1001126442)<br>`--sref 1001126442 --v 8.2` · V8.2 样图 | <a href="docs/gallery/styles-sref-p1.md#jf-sref-10014"><img src="media/styles/jf-sref-10014.jpg" width="180" alt="Hatched Kingdoms"></a><br>[**Hatched Kingdoms**](docs/gallery/styles-sref-p1.md#jf-sref-10014)<br>`--sref 10014 --v 8.2` · V8.2 样图 | <a href="docs/gallery/styles-sref-p1.md#jf-sref-1002489378"><img src="media/styles/jf-sref-1002489378.jpg" width="180" alt="Axialectica"></a><br>[**Axialectica**](docs/gallery/styles-sref-p1.md#jf-sref-1002489378)<br>`--sref 1002489378 --v 8.2` · V8.2 样图 |
| <a href="docs/gallery/styles-sref-p1.md#jf-sref-10026"><img src="media/styles/jf-sref-10026.jpg" width="180" alt="Vortecel"></a><br>[**Vortecel**](docs/gallery/styles-sref-p1.md#jf-sref-10026)<br>`--sref 10026 --v 8.2` · V8.2 样图 | <a href="docs/gallery/styles-sref-p1.md#jf-sref-1004298731"><img src="media/styles/jf-sref-1004298731.jpg" width="180" alt="Sunleaf Illumination"></a><br>[**Sunleaf Illumination**](docs/gallery/styles-sref-p1.md#jf-sref-1004298731)<br>`--sref 1004298731 --v 8.2` · V8.2 样图 | <a href="docs/gallery/styles-sref-p1.md#jf-sref-1006885474"><img src="media/styles/jf-sref-1006885474.jpg" width="180" alt="Cinechrome Mechanism"></a><br>[**Cinechrome Mechanism**](docs/gallery/styles-sref-p1.md#jf-sref-1006885474)<br>`--sref 1006885474 --v 8.2` · V8.2 样图 | <a href="docs/gallery/styles-sref-p1.md#jf-sref-100703832"><img src="media/styles/jf-sref-100703832.jpg" width="180" alt="Aquatintroph"></a><br>[**Aquatintroph**](docs/gallery/styles-sref-p1.md#jf-sref-100703832)<br>`--sref 100703832 --v 8.2` · V8.2 样图 |

## 3. 视频帧墙

收录 MJ Video V1 视频三帧横拼图（5% / 50% / 95%）与作品封面共 **15** 张，外加 **25** 套中文首尾帧转场模板。查看完整视频帧墙：[docs/gallery/video-frames.md](docs/gallery/video-frames.md)

| 作品 / 风格 | 作品 / 风格 | 作品 / 风格 | 作品 / 风格 |
| :---: | :---: | :---: | :---: |
| <a href="docs/gallery/video-frames.md#split-dispatch"><img src="media/frames/split-dispatch.jpg" width="180" alt="Split Second 场景：dispatch"></a><br>[**Split Second 场景：dispatch**](docs/gallery/video-frames.md#split-dispatch)<br>`--motion low --raw` · 三帧横拼图（5%/50%/95%，MJ 生成属推断） | <a href="docs/gallery/video-frames.md#split-escalation"><img src="media/frames/split-escalation.jpg" width="180" alt="Split Second 场景：escalation"></a><br>[**Split Second 场景：escalation**](docs/gallery/video-frames.md#split-escalation)<br>`--motion high --raw` · 三帧横拼图（5%/50%/95%，MJ 生成属推断） | <a href="docs/gallery/video-frames.md#split-immediate"><img src="media/frames/split-immediate.jpg" width="180" alt="Split Second 场景：immediate"></a><br>[**Split Second 场景：immediate**](docs/gallery/video-frames.md#split-immediate)<br>`--motion high --raw` · 三帧横拼图（5%/50%/95%，MJ 生成属推断） | <a href="docs/gallery/video-frames.md#split-secure"><img src="media/frames/split-secure.jpg" width="180" alt="Split Second 场景：secure"></a><br>[**Split Second 场景：secure**](docs/gallery/video-frames.md#split-secure)<br>`--motion low --raw` · 三帧横拼图（5%/50%/95%，MJ 生成属推断） |
| <a href="docs/gallery/video-frames.md#dyx-tt-7533490775435250974"><img src="media/frames/dyx-tt-7533490775435250974.jpg" width="180" alt="镜面之岛"></a><br>[**镜面之岛**](docs/gallery/video-frames.md#dyx-tt-7533490775435250974)<br>`video-v1` · MJ 视频封面 | <a href="docs/gallery/video-frames.md#dyx-tt-7547456543185210679"><img src="media/frames/dyx-tt-7547456543185210679.jpg" width="180" alt="okie dokie"></a><br>[**okie dokie**](docs/gallery/video-frames.md#dyx-tt-7547456543185210679)<br>`video-v1` · MJ 视频封面 | <a href="docs/gallery/video-frames.md#dyx-tt-7559386178349206797"><img src="media/frames/dyx-tt-7559386178349206797.jpg" width="180" alt="空心"></a><br>[**空心**](docs/gallery/video-frames.md#dyx-tt-7559386178349206797)<br>`video-v1` · MJ 视频封面 | <a href="docs/gallery/video-frames.md#dyx-tt-7696915816025197837"><img src="media/frames/dyx-tt-7696915816025197837.jpg" width="180" alt="永恒帝国"></a><br>[**永恒帝国**](docs/gallery/video-frames.md#dyx-tt-7696915816025197837)<br>`unknown` · 跨模型视频封面（Midjourney + Higgsfield） |
| <a href="docs/gallery/video-frames.md#dyx-tt-7698193075356585230"><img src="media/frames/dyx-tt-7698193075356585230.jpg" width="180" alt="统治"></a><br>[**统治**](docs/gallery/video-frames.md#dyx-tt-7698193075356585230)<br>`unknown` · 跨模型视频封面（Midjourney + Higgsfield） | <a href="docs/gallery/video-frames.md#dyx-x-2113142010966384982"><img src="media/frames/dyx-x-2113142010966384982.jpg" width="180" alt="缓慢而强大的机甲"></a><br>[**缓慢而强大的机甲**](docs/gallery/video-frames.md#dyx-x-2113142010966384982)<br>`unknown` · 跨模型视频封面（Midjourney + Kling 4.0） | <a href="docs/gallery/video-frames.md#dyx-x-2110269414834852256"><img src="media/frames/dyx-x-2110269414834852256.jpg" width="180" alt="二维奔跑炸成三维"></a><br>[**二维奔跑炸成三维**](docs/gallery/video-frames.md#dyx-x-2110269414834852256)<br>`unknown` · 跨模型视频封面（MiniMax H3 (+Midjourney, Blender)） | <a href="docs/gallery/video-frames.md#dyx-x-2112838254752145456"><img src="media/frames/dyx-x-2112838254752145456.jpg" width="180" alt="玉不惧剑"></a><br>[**玉不惧剑**](docs/gallery/video-frames.md#dyx-x-2112838254752145456)<br>`unknown` · 跨模型视频封面（Seedance 2.5 + Midjourney） |

## 4. 按需求找

| 需求场景 | 推荐查询命令 / 入口 |
|---|---|
| [查 X 实战 AI 提示词](AGENTS.md#查-x-实战-ai-提示词) | `node scripts/query.mjs "去 AI 味" --type ai_prompt --category writing` |
| 找赛博朋克 / 人像风格码 | `node scripts/query.mjs "赛博朋克 人像" --type sref` |
| 找 V9 原生写实/商业提示词 | `node scripts/query.mjs "写实 摄影" --version v9 --has-preview` |
| 找首尾帧转场模板（`--end`） | `node scripts/query.mjs "转场" --type keyframe` |
| 找 MJ Video V1 运镜提示词 | `node scripts/query.mjs "运镜 电影" --type video_prompt` |
| 找动漫 / Niji 8 风格与动效 | `node scripts/query.mjs "动漫" --version niji8` |
| 中文想法转英文风格词条 | `node scripts/query.mjs "液态金属" --type lexicon` |
| 校验 Prompt（代点提交必加 `--submit`） | `node scripts/preflight.mjs --submit "<prompt>"` |

## 5. 给 AI 的入口

- [查 X 实战 AI 提示词](AGENTS.md#查-x-实战-ai-提示词)，按分类、盲测结论筛选并查看分差与出处。
- **总入口**：[AGENTS.md](AGENTS.md)（查资源、校验 Prompt、写 inbox、MJ 条款红线）
- **官方规范卡（7 张，含常用创作流程索引）**：[00-overview.md](docs/spec/00-overview.md)（含 `mj-rules` 机器可读规则块） · [01-image-params.md](docs/spec/01-image-params.md) · [02-style-reference.md](docs/spec/02-style-reference.md) · [03-video.md](docs/spec/03-video.md) · [04-niji.md](docs/spec/04-niji.md) · [05-editor.md](docs/spec/05-editor.md) · [06-removed-and-pitfalls.md](docs/spec/06-removed-and-pitfalls.md)
- **选用建议（经验参考）**：[tips.md](docs/guide/tips.md)（含 `mj-tips` 机读块；预检只提示不拦截，实测统计 `node scripts/tips.mjs report`）
- **风格套装指南（项目锁定配方）**：[kits.md](docs/guide/kits.md)（按通道锁定风格码与用途画幅；校验 `node scripts/kits.mjs validate`）
- **收录真源、清单与第三方许可声明**：[docs/research/upstream-decision-2026-12-13.md](docs/research/upstream-decision-2026-12-13.md) · [upstream/manifest.json](upstream/manifest.json) · [docs/licenses/THIRD_PARTY_NOTICES.md](docs/licenses/THIRD_PARTY_NOTICES.md)
- **官方文档文字快照**：[docs/official/snapshot.json](docs/official/snapshot.json)（仅拉取 `docs.midjourney.com` 文字，用于每日哈希对比）
- **本地自检**：`npm test`（跑清单/资源卡/MJ 禁访/README 与媒体上限/单元测试）

## 6. 最近更新

- **2026-12-23**：同步 19 个上游仓（11741 张资源卡、V9 原生原文 81 张、11069 条词条），生成 2843 张本地压缩缩略图（145.58 MB），按宽度 512px 规范压缩并完成画廊全覆盖索引。
- 上游 `nereo-v9-prompts`（`nereo-io/awesome-midjourney-v9-prompts` @ `00faa34`）：cards=38, lexicon=0
- 上游 `jessemetcalfe-realism`（`jessemetcalfe/midjourney-realism` @ `dff7226`）：cards=31, lexicon=0
- 上游 `mia-style-atlas`（`mia981028/style-atlas` @ `489ea3d`）：cards=16, lexicon=0
- 上游 `sue-mj-sref`（`sue1231511/skills-repository` @ `bded226`）：cards=89, lexicon=0
- 上游 `seosoyoung-blog`（`eiaserinnys/seosoyoung-blog` @ `0432e9d`）：cards=108, lexicon=0
- 上游 `daiyixiang-video`（`daiyixiang666/awesome-ai-video-prompts` @ `3ebd79e`）：cards=153, lexicon=0
