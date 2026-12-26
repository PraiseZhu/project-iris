# Midjourney 选用建议（经验参考，非官方硬规则）

> 本文件收录来自创作者经验与团队实测的**选用建议**，与 [官方规范卡（`docs/spec/`）](../spec/00-overview.md) 严格分开。
> - 官方硬规则在 `docs/spec/00-overview.md` 的 `mj-rules` 块中维护，由 `scripts/preflight.mjs` 强制拦截。
> - 本文件的 `mj-tips` 块**只作预检提醒，绝不改变预检退出码**；未经实测的条目初始状态为 `待实测`，通过实测入箱（在[完整入箱示例](../../AGENTS.md#4-怎么写实测记录inbox)中追加 `--tip <编号> --verdict 有效|无效`）与统计命令（`node scripts/tips.mjs report`）积累证据后，再经 PR 更新状态。

## 状态说明

| 状态 | 含义 | 预检是否提示 |
|---|---|---|
| `待实测` | 来自创作者经验，尚无足够本库实测样本 | 是（按适用通道版本与触发条件提示） |
| `已实测` | 实测记录有效 ≥ 2 次且无效 0 次，经 PR 升级确认 | 是（按适用通道版本与触发条件提示） |
| `已推翻` | 实测表明效果不成立或已过时，经 PR 标记保留记录 | 否（不再提示） |

## 选用建议清单

| 编号 | 建议内容 | 适用通道版本 | 状态 | 来源 |
|---|---|---|---|---|
| **T1** | 探索风格时提示词写短，风格交给风格码，不在正文堆风格形容词 | `mj-web-9` | `待实测` | [Hewar《Midjourney V9: the complete guide》第 4、7 节](https://x.com/hewarsaber/status/2131796799195074707)（2026-12-12） |
| **T2** | 要文字、图表、产品图、写实照片时才写长提示词 | `mj-web-9` | `待实测` | [Hewar《Midjourney V9: the complete guide》第 4、7 节](https://x.com/hewarsaber/status/2131796799195074707)（2026-12-12） |
| **T3** | 有标准答案的图（数量、招牌文字、图表标签）才开 `--thinking`，探索风格时关掉 | `mj-web-9` | `待实测` | [Hewar《Midjourney V9: the complete guide》第 4、7 节](https://x.com/hewarsaber/status/2131796799195074707)（2026-12-12） |
| **T4** | 开了 `--thinking` 想要更多变化，调高 `--c` | `mj-web-9` | `待实测` | [Hewar《Midjourney V9: the complete guide》第 4、7 节](https://x.com/hewarsaber/status/2131796799195074707)（2026-12-12） |

## 机器可读建议块（`preflight.mjs` 与 `tips.mjs` 读取来源）

> `scripts/tips.mjs validate` 校验此块格式；`scripts/preflight.mjs` 读取此块按适用通道版本与 `trigger` 匹配输出提示（`hints`），不改变退出码。正文词数按英文单词计数，中文按每 2 字折算 1 词（统计前剔除 HTTP(S) URL）。

```json mj-tips
{
  "schema_version": 1,
  "updated_at": "2026-12-15",
  "tips": [
    {
      "id": "T1",
      "text": "探索风格时提示词写短，风格交给风格码，不在正文堆风格形容词",
      "applies_to": ["mj-web-9"],
      "source": {
        "label": "Hewar《Midjourney V9: the complete guide》第 4、7 节",
        "url": "https://x.com/hewarsaber/status/2131796799195074707",
        "date": "2026-12-12"
      },
      "status": "待实测",
      "trigger": {
        "has_any_flag": ["--sref"],
        "min_body_words": 20
      }
    },
    {
      "id": "T2",
      "text": "要文字、图表、产品图、写实照片时才写长提示词",
      "applies_to": ["mj-web-9"],
      "source": {
        "label": "Hewar《Midjourney V9: the complete guide》第 4、7 节",
        "url": "https://x.com/hewarsaber/status/2131796799195074707",
        "date": "2026-12-12"
      },
      "status": "待实测",
      "trigger": {
        "without_flags": ["--sref"],
        "min_body_words": 30,
        "body_has_quotes": false,
        "not_body_regex": "\\b(?:chart|diagram|infographic|graph|table|product|packshot|mockup|photo|photograph|photography|photorealistic|realistic|35mm|dslr|camera|studio\\s+shot)\\b|图表|示意图|信息图|产品图|商品图|写实照片|实拍|摄影|照片"
      }
    },
    {
      "id": "T3",
      "text": "有标准答案的图（数量、招牌文字、图表标签）才开 --thinking，探索风格时关掉",
      "applies_to": ["mj-web-9"],
      "source": {
        "label": "Hewar《Midjourney V9: the complete guide》第 4、7 节",
        "url": "https://x.com/hewarsaber/status/2131796799195074707",
        "date": "2026-12-12"
      },
      "status": "待实测",
      "trigger": {
        "any_of": [
          {
            "without_flags": ["--thinking"],
            "body_has_quotes": true
          },
          {
            "without_flags": ["--thinking"],
            "body_regex": "\\b(?:sign|signage|neon\\s+sign|billboard|poster|menu|chart|diagram|infographic|label|labels|flowchart|exactly\\s+\\d+|\\d+\\s+(?:apples|cats|dogs|people|persons|cups|bottles|books|chairs|birds|flowers|cars|houses|items|objects|fingers|hands))\\b|招牌|图表|标签|示意图|流程图|信息图|精确数量|准确数量|\\d+\\s*[个只把张朵颗根条辆台名位]"
          },
          {
            "has_all_flags": ["--thinking", "--sref"],
            "body_has_quotes": false,
            "not_body_regex": "\\b(?:sign|signage|neon\\s+sign|billboard|poster|menu|chart|diagram|infographic|label|labels|flowchart|exactly\\s+\\d+|\\d+\\s+(?:apples|cats|dogs|people|persons|cups|bottles|books|chairs|birds|flowers|cars|houses|items|objects|fingers|hands))\\b|招牌|图表|标签|示意图|流程图|信息图|精确数量|准确数量|\\d+\\s*[个只把张朵颗根条辆台名位]"
          }
        ]
      }
    },
    {
      "id": "T4",
      "text": "开了 --thinking 想要更多变化，调高 --c",
      "applies_to": ["mj-web-9"],
      "source": {
        "label": "Hewar《Midjourney V9: the complete guide》第 4、7 节",
        "url": "https://x.com/hewarsaber/status/2131796799195074707",
        "date": "2026-12-12"
      },
      "status": "待实测",
      "trigger": {
        "has_all_flags": ["--thinking"],
        "without_flags": ["--c", "--chaos"]
      }
    }
  ]
}
```
