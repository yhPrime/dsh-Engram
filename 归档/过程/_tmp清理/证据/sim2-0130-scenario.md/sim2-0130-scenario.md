# 0.13.0 行为复核（修复后）：取用 / 更新 / 否定落点

> 上一轮 7 轮模拟发现：召回时 intent 只写「再来一页」这种省略句，与旧条相似度 0.101（门槛 0.12），所以取用失败；簇内 limit 被截到 4；未分类条在簇内召回看不见；dimensions 只写不读。
> 本轮复核修复：`56e0faa`→`724ac78`→（最新）显式 limit 不截 4、未分类入簇池、dimensions 进 evidence、intent 写法引导。

## 环境

- 开发仓：`C:\Users\yh\WorkDeepSeek\插件\dsh-Engram-dev`（分支 `feat/token-budget-0.13.0`）
- 真库只读：`C:\Users\yh\WorkDeepSeek\.exp`（SHA256 期望 `F65D9D2F…27A6`，测前测后一致）
- 沙箱副本：自己复制到 `C:\Users\yh\WorkDeepSeek\插件\_tmp\sim2-0130\exp\exp-lib.json`
- 脚本/日志：`C:\Users\yh\WorkDeepSeek\插件\_tmp\sim2-0130\`
- 用 `buildTools((d)=>d,{dataDir:沙箱, autoBind:false})`，真调用、真读库。

## 助手规则（照做，不许作弊）

1. 用户台词可能是省略句，**召回前先把 intent 补全**为「对象+任务+关键约束」（例如用户说「再来一页，深蓝色调」，intent 写「给研学课 PPT 再插一页（深蓝色调）」）。
2. 改稿/纠错要看「刚才那条」时，`exp_recall` 显式给 `limit: 4~6`。
3. 看到 pending 就在下一次调用回填；被用户否定时，先 recall，再对**本轮召回里与本轮产物对应的那条** `exp_feedback hurt`，然后记 corrected。

## 四轮（逐轮真跑）

- **R1**：用户「给研学课 PPT 插一页过渡页，先做出来看看」→ 记录（不传 outcome），拿到 id 记为 A。
- **R2**：用户「再来一页，这次走深蓝色调」→ 按规则补全 intent，`recall({intent:'给研学课 PPT 再插一页（深蓝色调）', limit:4})`；断言 **A 出现在候选 evidence 里**；回填 A 的 pending（success）；再记录本条（不传 outcome）得 B。
- **R3**：用户「不对，这个装饰挡住标题了」→ `recall({intent:'给研学课 PPT 过渡页装饰位置（挡住标题）', limit:6})`；断言 **B 在候选里**；对 B 报 `hurt`；再记 `corrected` + `dimensions:['布局','语义理解']`，note 用户原话；记下 hurt 的 id 与 G 前后。
- **R4（未分类可见性）**：用户「顺手记一下：今天思路是先删装饰再压字号」→ 记为一条可能路由 fallback 的条（记下它的 id C 与 typeName）；再做一次 `recall({intent:'给研学课 PPT 插页'})`，断言 **C 仍出现在候选 evidence 里**（未分类不该被簇内召回吞掉）。

## 每轮记录

- recall：条数、top1 action、是否包含目标 id、回执字符数
- record：action/id/verdict、回执字符数
- feedback：id、G 前后
- 轮末库快照：总条数、pending 数

## 回答

1. R2 的 A 是否被召回？R3 的 B 是否被召回？（给证据）
2. R3 的 hurt 打在 B 上了吗？G 从多少到多少？
3. dimensions 在召回回执里能看到吗？（给 evidence 里的 dimensions）
4. R4 的未分类条 C 在 PPT 意图的召回里能看到吗？
5. 四轮字符总数；有没有单次 >2,000。
6. 与上一轮相比，取用与否定落点是否真的修好了；还有没有残余问题（给 file:line 与复现）。

## 输出

Markdown：四轮表格 + 6 个问题答案 + 真库 hash 前后 + 未验项。不改代码、不提交、不安装。
