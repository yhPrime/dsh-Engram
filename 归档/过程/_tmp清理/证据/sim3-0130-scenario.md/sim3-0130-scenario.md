# 0.13.0 行为模拟（第 3 轮，老样子）：7 轮真实交互

> 前两轮：第一轮发现 intent 省略句取不回、limit 截 4、未分类不可见、dimensions 只写不读；第二轮发现**排序把新条饿死**（新条 Â 低，被成熟条挤出输出）。
> 本轮代码已修：相似度预留（最像的 2 个候选必进输出，显式 limit 也适用）、默认 4 条、note 200、未分类入池、dimensions 进 evidence、回执回显 dimensions。

## 环境
- 开发仓：`C:\Users\yh\WorkDeepSeek\插件\dsh-Engram-dev`（分支 `feat/token-budget-0.13.0`）
- 真库只读：`C:\Users\yh\WorkDeepSeek\.exp`（SHA256 期望 `F65D9D2F…27A6`，测前测后一致）
- 沙箱库：自己复制到 `C:\Users\yh\WorkDeepSeek\插件\_tmp\sim3-0130\exp\exp-lib.json`
- 脚本/日志：`C:\Users\yh\WorkDeepSeek\插件\_tmp\sim3-0130\`
- 一律 `buildTools((d)=>d,{dataDir:沙箱, autoBind:false})`，真调用、真读库。

## 助手规则（这轮的重点就是照这个做）
1. 召回前把 intent 补全成「对象+任务+关键约束」，不要用「再来一页」这种省略句。
2. 默认召回不传 limit；**纠错/否定**时给 `limit:5`。
3. 做完就记；没把握先不传 outcome（挂 pending），下一次调用回填。
4. 被否定时：先 recall，对**本轮召回里与当轮产物对应的那条** hurt，再记 corrected + dimensions，note 用用户原话。

## 7 轮
1. 「给研学课 PPT 插一页过渡页，先做出来看看。」→ recall（intent 补全）→ 做 → record（不传 outcome）得 A。
2. 「嗯，可以。接着把这一页标题改成左对齐。」→ 回填 A success → recall → 做标题对齐 → record 得 B。
3. 「再来一页，这次走深蓝色调。」→ intent 补全为「给研学课 PPT 再插一页（深蓝色调）」→ recall；**断言 A 在 evidence 里** → record（不传 outcome）得 C。
4. 「页码乱了，第二页显示成 3。」→ recall「给研学课 PPT 改页码（第二页页码错）」；回填 C success；修好 → record partial + dimensions 得 D。
5. 「不对，我要的不是这样的，这个装饰把标题挡住了。」→ recall「给研学课 PPT 过渡页装饰位置（挡住标题）」，`limit:5`；**断言 D 或 C 在 evidence 里**；对命中的那条 hurt（记录 G 前后）；record corrected + dimensions[布局,语义理解] 得 E。
6. 「算了，把这份课件导出成 PDF，字体要嵌进去。」→ recall「把研学课 PPT 导出成 PDF（嵌入字体）」；按老法做并失败 → record failed 得 F，note 写现象。
7. 「用 LibreOffice 无头模式再导一次，检查字体嵌入。」→ recall；**断言 F 在候选里**（失败条要能当反例看见）→ 换做法成功 → record success 得 G。

## 每轮记录
- recall：条数、top1 action、目标 id 是否在 evidence、字符数
- record：action/id/verdict/dimensions、字符数
- feedback：id、G 前后
- 轮末：总条数、pending 数、pending id

## 最终回答（每条给 id 证据）
1. R2 是否回填了 R1？R3 是否召回了 R1（A）？R7 是否召回了 R6（F）？
2. R5 的 hurt 是否打在当轮那条（C 或 D）？G 从多少到多少？
3. dimensions 在召回/回执里能看到吗？整个场景结束时带 dimensions 的条目几条？
4. 7 轮里有没有「记了但取不到」的情况？如果有，给 id 与召回字符数。
5. 新旧交替：第 7 轮成功后，第 6 轮失败条是取代、退休还是并存？给出字段。
6. 字符总量与单次 >2,000 的轮次（只记录，不作为通过条件）。

## 输出
Markdown：逐轮表格 + 6 问答案 + 真库 hash 前后 + 残余问题（file:line）。断言失败要如实报，不许改断言凑通过。不改代码、不提交、不安装。
