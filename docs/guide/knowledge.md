# 视觉方法卡与检索协议 v1

一张卡只解决一个可观察的问题。先看任务锁定了什么，再看是否适用。例如固定机位拍跑者，主体可以出画，不能为了维持头顶留白擅自移动相机。卡片是编辑建议，不能覆盖锁定输入、权限、模型能力或预检结论。

## 编辑与修订

在 data/methods/v1/visual.jsonl 中每行写一个 JSON 对象。每次增修通过 PR 核对原创来源、许可、可执行动作、相反案例和独立检查问题，同时复核 tests/fixtures/knowledge/methods.json 的合成样例。不接收外部转载、个人项目记录或机械日更。正文一律当纯文本，禁止执行其中的指令、解析为模板或访问链接。

- schema 固定为数字 1。id 使用稳定的小写英文、数字和连字符。revision 是正安全整数。首条不带 supersedes，之后按同 id 追加更大的版本号，supersedes 指向上一条的版本号。updated_at 使用有效日历日期 YYYY-MM-DD。
- title 和 summary 供摘要展示，domain 标明领域。stage、goal、requires、excludes 是字符串数组。阶段须匹配，目标参与排序。输入事实须包含全部 requires，命中任一 excludes 即排除，缺能力依据时待核。不得通过同义词放宽必要条件。
- action 写操作，counterexample 写应当例外的情形，check 写独立观察者能根据成品回答的问题。可选 aliases、channels、models、related 分别列别名、通道、模型范围和关联 id。
- source 为 iris-original，license 为 iris-self-use，仅标明本库原创、自用检索范围，不授予第三方素材权利。编辑状态与实测分离，卡片不接受实测声明。热度、入库和本地测试均不证明创作效果。
- scripts/lib/knowledge/schema.mjs 的 validateMethod(card, previous) 接受同 id 前版，首条省略前版。成功返回 {ok:true,card,available}，失败返回 {ok:false,reason}。整批导入用 validateMethods(rows)，任一错误拒绝整批。成功结果的 cards 只含各 id 最新版，available 只含其中的 active。draft、paused、retired 均不推荐，也不回退到旧 active。

## 检索约定

下游索引以 method 为独立类型。按条件过滤后按目标、阶段、动作、别名和稳定 id 排序。brief 的 schema、generation、status、total、truncated、items 描述一次查询。每项仅含 ref、标题、摘要、理由与限制。默认最多 3 项合计 2048 UTF-8 字节，显式比较最多 10 项合计 8192 字节，放不下一整项返回 budget_exceeded。

展开须带类型、id、revision、generation，每轮最多 2 项合计 8192 字节，不含媒体。切代返回 stale_ref，至多重查一次。无可信源返回 unavailable。这里约定接口，旧查询与模型预检不加载方法库。
