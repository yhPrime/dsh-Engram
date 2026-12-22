# 忆痕工具名重构 · 计划书（exp_* → engram_*）

> 起草：2026-12-13 · 仓：dsh-Engram-dev · 基线 HEAD e7231f2（0.56.0）· 状态：**已实施并提交（2026-12-13，main 的 0.57.0 改名 commit），未发版**
> 唯一写入物：本文件。确认前不改任何源文件。

## 1 任务理解（第一人称复述，请纠偏）

你要的是：把忆痕（dsh-Engram）**对外注册给模型的 9 个工具**，从前缀 `exp_` 统一改成 `engram_`。
工具名是模型直接调用的接口，所以凡是「名字必须一致才能工作」的地方都要跟着改：

1. 注册契约里的 `name`（模型看到的工具名）；
2. 派发/查表（按名找到实现的那一层）；
3. 插件内部按名 `find` 工具、探测工具是否存在的代码；
4. 每轮提示段里的用法文案（`exp_recall 取经验 / exp_record 记一条` 这种）；
5. UI 设置项说明、示例数据、使用记录页文案；
6. 测试断言与校验脚本；
7. 活文档（README / RELEASES 新条目 / 项目信息 / ui/API.md）与代码注释。

**不做**（除非你另有指示）：数据目录仍叫 `.exp`、真实库不迁移；函数名/变量名/文件名里的 exp 不重命名；`exp-ui` 这类历史包名不动；历史计划书与历史 RELEASES 条目不重写。

**兼容性判断**：这是一次破坏性接口变更。升级后，旧提示或旧会话里写的 `exp_recall(...)` 会失效——但只要提示段同时改掉，新会话不会再用旧名。我倾向**不保留旧别名**：注册别名会让工具列表翻倍到 18 个，模型会看到两套名字，更乱。

## 2 命名映射（9 个，一一对应，不改语义）

| 旧名 | 新名 | 职责 |
|---|---|---|
| exp_record | **engram_record** | 记一条经验 |
| exp_recall | **engram_recall** | 按意图召回经验/技能 |
| exp_feedback | **engram_feedback** | 用后反馈 |
| exp_consolidate | **engram_consolidate** | 同族沉淀技能 |
| exp_skill_attach | **engram_skill_attach** | 技能挂附件/补正文 |
| exp_type | **engram_type** | 主分类管理 |
| exp_family | **engram_family** | 动作族管理 |
| exp_object | **engram_object** | 对象链（多步任务） |
| exp_review | **engram_review** | 时效复核 |

## 3 现状取证（已核实，行号为当前 HEAD）

| 层 | 文件:行 | 现状 | 处理 |
|---|---|---|---|
| 契约 | kernel/tool-schemas.js:9/46/68/79/94/104/122/136/153 | 9 个 `name` 字段 | 逐个改 |
| 契约文案 | 同文件 10/28/31/47… | 描述里互相引用 `exp_*` | 同步改 |
| 组装 | kernel/tools.js:87（import）、:2111（guarded 表） | 工具名作键 | 同步改 |
| 用量日志 | kernel/tools.js 356/629/695/773/837/885/953/983/1227/1331/1377/1396/1443/1456/1680/1710/1974/2010/2076/2085/2110 | `tool:'exp_*'` | 同步改（影响新写入的 usage 记录） |
| 引擎派发 | kernel/engine.js:220-234 | `call(name)` + record/recall/feedback/consolidate/types/review 映射 | 同步改 |
| 插件按名查 | kernel/plugin.js:93/94/188-191/238 | `find(tool.name==='exp_record')` 等 | 同步改 |
| 提示段 | kernel/store.js:3249；renderHintFull :3273；注释 3153/3161/3200/3240 | 硬编码 `exp_*` 用法 | 同步改 |
| 被动召回 | kernel/passive-recall.js:266 | 头部仍是【一痕·经验提醒】 | 顺带修成【忆痕·经验提醒】 |
| 其余内核 | auto-record.js / session.js / skills.js / shard-store.js / shard-cold.js / cluster.js / family-tools.js / objects.js / tag-rank.js / token-budget.js / tool-helpers.js / settings.js / tag-registry.js:85 | 文案、注释、aliases | 只改工具名出现处；`aliases:['exp_consolidate']` **先核语义**，若用于读旧数据则保留旧别名并新增 |
| UI | ui/api-settings.js（SETTINGS_SPEC 多条 tip）、ui/mock.js、ui/live.js、ui/API.md | 工具名文案/示例 | 同步改 |
| 客户端 | client/50-skills.js:1 处；client.js 是构建产物 | 改源 + `npm run build:client` 重建，**不手改 client.js** | 重建 |
| 测试 | kernel/tests（299 文件 5383 处，绝大多数在此）、ui/tests、tools/tests | 断言工具名 | 批量替换后跑门禁 |
| 文档 | README.md(25)、RELEASES.md(19)、项目信息.md、docs 活文档 | 用法说明 | 只改活文档；历史计划书/过往记录不动 |

发生量参考：kernel 299 文件 5383 处、ui 11 文件 43 处、tools 10 文件 55 处、docs 23 文件 147 处、README 25、RELEASES 19。

## 4 明确不动的边界

- 数据根 `C:\Users\yh\WorkDeepSeek\.exp`、shard 文件格式、`.exp/skills` 目录名（460 条经验/48 族/32 技能原地不动）。
- 历史 usage 记录里的旧工具名（已落盘的事实不洗；见 D2）。
- `docs/计划书/*`、`docs/过往/*` 等历史文档（它们记录当时状态，改了就是伪造历史）。
- 函数/变量/文件名中的 exp（如 `expDir`、`exp-ui` 注释）。
- 包名 `dsh-engram` 已是 engram，不用改。

## 5 待你拍板的 5 个决策

| 编号 | 问题 | 我的建议 |
|---|---|---|
| D1 | 是否保留 `exp_*` 旧名作为兼容别名？ | **不留**。注册别名 → 工具列表翻倍；派发别名 → 宿主根本不会用未注册名调用，等于死代码 |
| D2 | 历史 usage 里旧工具名怎么办？ | **原样保留**。不洗历史数据；若之后统计分桶难看，再单开读侧映射 |
| D3 | 文档改到哪一层？ | 只改活文档 + 代码注释；历史计划书与历史 RELEASES 条目不动 |
| D4 | 版本号怎么走？ | **0.57.0**（破坏性接口变更），RELEASES 加一条迁移说明 |
| D5 | 本轮做到哪？ | **只做 dev 仓改造 + 门禁绿 + 提交**；发版到 `..\dsh-Engram` 与装 desktop 下一轮单独做（需重启宿主，属运行态变更） |

## 6 执行步骤

- **S0 基线**：`npm test` 记通过数/失败数；确认 `git status`（当前有 1 个未提交修改 `tools/gam-migrate.mjs` 与若干未跟踪临时文件，**均不纳入本轮提交**）。
- **S1 契约层**：改 kernel/tool-schemas.js 的 9 个 name + 描述文案。
- **S2 派发与内核**：tools.js / engine.js / plugin.js / store.js / passive-recall.js + 其余内核引用；逐个文件精确替换 9 个名字，不用 `exp_` 泛替换。
- **S3 UI 与客户端源**：api-settings.js / mock.js / live.js / API.md / client/50-skills.js。
- **S4 测试与工具脚本**：kernel/tests、ui/tests、tools/tests、tools/*.mjs 批量替换。
- **S5 活文档**：README、RELEASES 新条目、项目信息.md。
- **S6 重建**：`npm run build:client`（client.js 由源合并，产物不手改）。
- **S7 守卫测试**：新增 `kernel/tests/tool-names-engram.test.mjs`——断言 createTools 返回的 9 个名字恰为 engram_*、且提示段渲染不含 `exp_`。
- **S8 门禁**：`npm test` 全绿 + 复扫 `exp_(record|recall|feedback|consolidate|skill_attach|type|family|object|review)` 在源码/活文档中为 0。
- **S9 提交**：单个 commit，按显式文件清单 `git add`，禁 `add -A`。

## 7 验收判据（全部要回读，不接受"应该可以"）

1. `kernel/tools.js` 的 createTools 实际返回 9 个工具，名字全为 `engram_*`，`exp_*` 计数 0；
2. 提示段渲染结果只含 `engram_*`，不含 `exp_`；
3. 复扫命令在 kernel/ ui/ client/ tools/ README.md RELEASES.md 项目信息.md 命中 0（历史 docs 与 `.exp` 排除在外）；
4. `npm test` EXIT=0，通过数不低于 S0 基线；
5. `client.js` 重建后含 `engram_` 且不含 `exp_`；
6. `git show --stat` 文件清单与本计划一致，无夹带。

## 8 回滚

- 代码：`git revert <commit>` 即可；本次不涉及数据写入、不迁移数据，真实库零风险。
- 若已发版装机：装回 0.56.0 tgz + 重启宿主。

## 9 风险与规避

| 风险 | 规避 |
|---|---|
| 批量替换误伤（如把 `exp_report` / 普通单词改坏） | 只替换 9 个精确名字，正则带词边界；改完复扫 |
| 历史文档被顺手改掉 | 以目录白名单控制，docs 只改明确列出的活文档 |
| 测试断言旧名导致大面积红 | 属于预期变更，同步改断言；先分清本次红与既存红 |
| `tag-registry.js` 的 `aliases:['exp_consolidate']` 是旧数据兼容用的 | 先核语义再决定：若用于解析历史标签，保留值不动 |
| 装 desktop 后模型仍按旧名调用 | 提示段与注册名同一版一起改，重启后新提示立即生效 |
| client 端缓存 | 重跑 `build:client`，不手改产物 |

## 10 工作量估计

改文件约 40–60 个（多为测试断言），核心逻辑改动集中在 6 个内核文件；预计实施 40 分钟 + 全量测试时间。无新增依赖、无数据迁移。

## 11 待办清单（确认后执行）

- [x] D1–D5 拍板（2026-12-13，m00107）
- [x] S0 基线
- [x] S1–S5 改造
- [x] S6 重建（client.js 447088 字节）
- [x] S7 守卫测试（kernel/tests/tool-names-engram.test.mjs）
- [x] S8 门禁 + 复扫（全量 197 文件；仅既存红 build-release-safety + 2 条 DPAPI）
- [x] S9 提交并回报
