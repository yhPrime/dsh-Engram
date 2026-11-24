# 0.13 重建分支 · 真实使用情景 8 轮（子代理 A）

## 被测
- 仓库：`C:\Users\yh\WorkDeepSeek\插件\dsh-Engram-dev`，分支 `feat/0.13-rebuild`，HEAD `2030cb8`（只读，不改代码）
- 真库只读：`C:\Users\yh\WorkDeepSeek\.exp`，测前测后 SHA256 必须都是 `F65D9D2F4C95BEBB465E01DF5C7EBB83082873098E7030CBDF3B9FD6B99527A6`
- 沙箱：复制真库到 `C:\Users\yh\WorkDeepSeek\插件\_tmp\sim4-0130\exp\exp-lib.json`
- 脚本/日志：`C:\Users\yh\WorkDeepSeek\插件\_tmp\sim4-0130\`

## 助手协议（真实使用时的行为）
- 每轮先 `exp_recall`，intent 写「对象+任务+约束」，不要用「再来一页」这种省略句；
- 做完 `exp_record`；没把握先不传 outcome（挂 pending），下一次调用用 `verdicts` 回填；
- 用户否定时，先 recall，对**本轮召回里与当轮产物对应的那条** `exp_feedback hurt`，再记 corrected + dimensions；
- 默认召回不传 limit。

## 8 轮
1. 「给研学课 PPT 插一页过渡页，先做出来看看。」→ recall → 做 → record（不传 outcome）得 A。
2. 「可以。接着把标题改成左对齐。」→ 回填 A success → recall → 做 → record 得 B。
3. 「再来一页，走深蓝色调。」→ intent 补全 → recall（**断言 A 可见，候选或 recent**）→ record（不传 outcome）得 C。
4. 「页码乱了，第二页显示成 3。」→ recall「给研学课 PPT 改页码（第二页页码错）」→ 回填 C success → 修 → record partial + dimensions[布局] 得 D。
5. 「不对，装饰把标题挡住了。」→ recall「给研学课 PPT 过渡页装饰位置（挡住标题）」→ **断言 C 或 D 可见** → 对命中的那条 hurt（记 G 前后）→ record corrected + dimensions[布局,语义理解] 得 E。
6. 「把这份课件导出成 PDF，字体要嵌进去。」→ recall → 按老法做失败 → record failed + dimensions[交付形态] 得 F。
7. 「用 LibreOffice 无头再导一次。」→ recall（**断言 F 可见**）→ 成功 → record success 得 G。
8. 「换主题：给常规课做一套 PPT，风格跟刚才不同。」→ recall（**断言 weak 或 note 明说没有足够相关**；若真给了不相关候选，记下来当 bug）→ record（不传 outcome）得 H。

## 每轮必须记录
recall：条数、top1 action、目标 id 是否可见（候选或 recent）、回执字符数、weak/note；
record：action/id/verdict/dimensions/回执字符数；
feedback：id、G 前后；
轮末：总条数、pending 数、pending id；库里 JSON 是否可解析。

## Bug 监测（逐项核对，发现即记）
1. 任何工具调用抛异常、返回非 JSON、字段缺失/类型不对（id 不是字符串、G 是 NaN、candidates 非数组）。
2. pending 泄漏：回填后仍 pending、TTL 不生效、pending 条数超 2。
3. id 一致性：回填/反馈的 id 与库里不一致；出现悬空 id。
4. G 计算：同一条重记后 G 与 outcome 表不符；feedback 后 G 不在 [-1,1]。
5. 数据完整性：库文件仍能 JSON.parse；无重复 id；无 deleted/superseded 条被当可见。
6. 回执膨胀：单次 recall/record 超过 10,000 字符（记录并给轮次）。
7. 与「真实使用」相悖的行为：给了明显不相关的候选却不标 weak；当轮那条不可见；hurt 打不中当轮条。

## 输出
Markdown：8 轮表格（recall/record/feedback 关键数字）+ Bug 清单（严重度/复现步骤/文件:行号）+ 真库 hash 前后 + 结论（全部通过 / 有 bug）。不许改断言凑通过，不改代码、不提交、不安装。
