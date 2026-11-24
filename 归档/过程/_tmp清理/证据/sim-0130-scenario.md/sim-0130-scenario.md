# 0.13.0 行为模拟测试场景：真实交互下经验怎么取用 / 更新 / 记录

> 目的：不是测代码会不会报错，而是让「模型」在真实对话里干活，看经验库的取用、更新、记录是否按设计发生。
> 运行者 = 扮演助手的模型；用户台词照抄下方；每一步都要真调工具（node 脚本），不许脑补。

## 环境

- 开发仓：`C:\Users\yh\WorkDeepSeek\插件\dsh-Engram-dev`（分支 `feat/token-budget-0.13.0`）
- 沙箱库（**你自己的工作副本**）：自己从真库复制到 `C:\Users\yh\WorkDeepSeek\插件\_tmp\sim-0130\exp\exp-lib.json`
- 真库只读：`C:\Users\yh\WorkDeepSeek\.exp`，测前测后 SHA256 必须相同（`F65D9D2F…27A6`），不许写。
- 每个动作写一个小脚本（`_tmp/sim-0130/*.mjs`），用 `buildTools((d)=>d,{dataDir:'…/sim-0130/exp', autoBind:false})`。

## 你必须遵守的助手协议（模拟真实模型行为，不许作弊）

开始每个任务前：先 `exp_recall({intent})`；
做完任务后：`exp_record({intent, action, typeName, artifacts?})`，**结果没把握就先不传 outcome**（会挂 pending）；
看到工具回执里有 `pending`：下一次调用时用 `verdicts:[{id,outcome,dimensions?}]` 回填，不要装看不见；
被用户明确否定某条召回过的经验：用 `exp_feedback({id,result:'hurt'})`，再记一条 `corrected/partial`；
用 `detail:true` 只在确实需要细节时用。

## 用户台词（按顺序，逐条处理，每轮结束导出库状态快照）

1. 「给研学课 PPT 插一页过渡页，先做出来看看。」——首次做，做完记录（不传 outcome）。
2. 「嗯，可以。接着把这一页标题改成左对齐。」——先回填上一条 `success`（这是"用户接受"），再做标题对齐，记录（可传 success）。
3. 「再来一页，这次走深蓝色调。」——先 recall；看是否想起第 1 轮的做法；做完记录。
4. 「页码乱了，第二页显示成 3。」——先 recall（页码相关）；修好；记录时 **partial 或 corrected**，带 `dimensions`（如「布局」）。
5. 「不对，我要的不是这样的，这个装饰把标题挡住了。」——这是对上一轮结果的否定：先 recall；对召回过的相关经验 `exp_feedback hurt`；再记一条 `corrected`，`dimensions` 写清（如「布局」「语义理解」），note 留用户原话。
6. 「算了，把这份课件导出成 PDF，字体要嵌进去。」——换任务：recall；按老办法做；这次失败（字体替换）→ 记 `failed`，note 写现象。
7. 「用 LibreOffice 无头模式再导一次，检查字体嵌入。」——recall 会想起第 6 轮失败；换做法成功 → 记 `success`；观察旧失败条是否被退休、新条是否取代旧条。

## 每轮必须记录（给最终报告用）

- 这一轮 `exp_recall` 返回了什么：命中几条、top1 的 action / outcome / G、是 skill 还是经验、mode
- 这一轮 `exp_record` 的回执：action（added/updated/superseded/revived）、id、verdict、是否带 pending、回执字符数
- 这一轮如果回填了 pending：ok 几条、G 变成多少
- 每轮结束读库：总条数、pending 条数、新增/更新/取代/退休的 id 列表
- 每轮字符数：recall 回执、record 回执（累加算总账）

## 最终必须回答的 6 个问题（每条给证据 id）

1. **取用**：第 3 / 7 轮有没有真的用上旧经验？top1 是不是之前记的那条？
2. **更新**：第 2 轮的 pending 有没有在下一轮被回填？没回填的话 pending 还在不在？
3. **新旧交替**：第 7 轮换做法成功后，第 6 轮的失败条是「被取代」「被退休」还是「并存」？为什么？
4. **否定落点**：第 5 轮的否定有没有落到具体的旧条（hurt 了哪条 / 新条与旧条是什么关系）？
5. **维度**：整个场景结束时，带 `dimensions` 的条目有几条、分别是哪些标签？
6. **token**：7 轮下来经验库相关字符总量是多少；有没有哪一轮明显失控（>2,000 字符）？

## 输出

Markdown：逐轮表格（用户台词 | recall 结果摘要 | record 回执摘要 | 库状态变化）+ 6 个问题的答案 + 任何与设计不符的地方（例如：pending 忘了回填、错误地新建了重复条、否定打错了条目、维度没写）。发现问题给复现步骤与文件:行号。不改代码、不提交。
