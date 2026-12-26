# 迁移接收验证记录（2026-12-27）

> 本文记录 dsh-Engram 从老机迁到本机后的接收验证（R0–R5）。验证范围与证据边界以各阶段报告为准；原始证据在仓库根 `_tmp/reloc/`，未入 git。本文与原始报告不一致处，以原始报告及 lead 的 G2/G3 复核为准。

## 背景

- 迁移方向：老机 → 本机（迁移接收机）。老机是生产态所在机器（此前有官方安装的 0.1.0-k9.0 与真实 Engram 库）；本机 `.dsh` 无 engram 插件加载（profile 声明与插件注册表 0 命中，仅 `node_modules/dsh-engram@0.0.0` 目录残留＋一条 pnpm 日志），无 `engram.db`。不能把老机生产态当作本机读数。
- 交接文档：[换地开发上下文交接（2026-12-26 晚）](<2026-12-26-relocation-handover.md>)。其 §5 为当时在途与剩余待办（行 45–53），§6 为环境与纪律，§7 为证据索引。该文档写于交接当晚；本轮接收后的当前事实（推送完成、S4t 已由老机提交、本机验证完成）见 [项目信息.md](../../项目信息.md) 顶部「换地开发交接」与本记录。
- 起点与终点：接收时 HEAD 为 `7dd2027`；本轮修复提交并推送后 HEAD＝`origin/v5/main`＝`5b950ec`。
- 范围：只做迁移接收验证与文档口径更正；不改产品源码行为、不改真实库、不在本机安装/加载 engram 插件。

## 验证架构

本轮按 G0–G3 关卡执行：lead 只规划、下发精确指令与裁决，不直接实施；实施由 Flash 执行，独立复核由非实施者的另一名 Flash（kernel-reviewer）执行；本地千问（qwen4-35b-a3b，LM Studio）只承接繁琐、费 token 的机械任务，同一时刻只开一个。

| 关卡 | 口径 |
|---|---|
| G0 任务准入 | 只读盘点/对账/调查；唯一写域是 `_tmp` 报告（lead 在任务卡里预批）。 |
| G1 变更意图 | 实施者动被追踪文件前先写 `gates/G1-*.md`（路径/改前/改后/理由）；lead 下发时附精确改动清单即视为已批准。 |
| G2 变更后独立复核 | 由非实施者的另一名 Flash 逐条对照验收标准核查 diff 与数字，输出 P0/P1/P2；P0/P1=0 才通过，自报不算。 |
| G3 里程碑验证 | lead 对照验证合约（`r5-final-report.md` 等）逐项对账、分笔提交、推送收口；也包含里程碑级系统性覆盖报告（R5）。 |

- 角色分工：lead 规划、定验收、裁决与提交推送；Flash 实施者按批准的清单落盘；独立 Flash 复核员（kernel-reviewer）出 G2 结论；本地千问承担机械任务且串行单开。
- 变更关卡实例：R2 两测试文件修复有 `_tmp/reloc/gates/G1-r2-fix.md`，独立复核见 `_tmp/reloc/gates/G2-r2-review.md`（P0/P1/P2=0）。本轮文档更正另见 `_tmp/reloc/gates/G1-r6-doc.md` 与 `_tmp/reloc/r6-doc-report.md`。

## 阶段结果

### R0 接收盘点（3 份报告）

| 报告 | 结论摘要 |
|---|---|
| `_tmp/reloc/r0-inventory.md` | 全仓 26 个 private workspace 包、125 个测试文件（约 5.0 万行）、5 个顶层脚本、94 份 docs markdown；旧路径/用户标识命中 39 处（去重 33 处/27 文件）；junction/symlink 0；未安装依赖（node_modules 0）。 |
| `_tmp/reloc/r0-env-report.md` | node v24.22.0、pnpm 11.21.0、git 2.56.0.windows.1；DSH profile=desktop；本机 `.dsh` 无 `engram.db`。 |
| `_tmp/reloc/r0-doc-audit.md` | 对账交接文档与仓库现实：接收时 HEAD＝7dd2027 且 origin 已到 7dd2027（交接称「已推送至 cc56e0d」已过时）；交接所述 `_tmp/m7` 任务卡/快照未随迁；S6 的 12 组测试不是全仓基线；本机无真实库、profile 未加载 engram（仅有 0.0.0 目录残留）；`gh` 未安装（H）；§8 有 18 条未关闭 P2；并列出文档矛盾（顶部推送状态等）待更正。 |

### R1 基线复验：1207 过＋21 败 → 1228/1228

- 依赖：首次 `pnpm install --lockfile=false` 退出 0 但 `node_modules` 无目录（仅 2 个隐藏文件），判为存疑；按 lead 裁决改 `npm ci`（exit 0，node_modules 26 个目录，`git status --short` 干净），结论 OK。见 `r1-deps-report.md`、`r1-deps.log`、`r1-deps.log2`。
- 修复前全量：`ℹ tests 1228`、`pass 1207`、`fail 21`。21 败均为硬编码旧机路径 `C:\Users\yh\AppData\Local\Temp` 导致 `mkdtemp` ENOENT。见 `r1-test-report.md`、`r1-test-run.log`。
- 修复后全量：`tests 1228 / pass 1228 / fail 0 / cancelled 0 / skipped 0 / todo 0`（exit 0，duration 10685.5914ms）。见 `r1-test-run2.log`、`r2-fix-report.md`。

### R2 迁移修复：`5b950ec` 已推送

- 改动文件（2 个）：`packages/adapters/dsh-engram/test/host-wiring.test.js`、`packages/adapters/dsh-engram/test/external-skill-manager.test.js`。
- 改动内容：每文件新增 `import os from 'node:os';`，并把 `const TMP = 'C:\\Users\\yh\\AppData\\Local\\Temp';` 改为 `const TMP = os.tmpdir();`；保留原有 mkdtemp 后缀。合计 4 insertions(+), 2 deletions(-)。
- 定向测试 22/22 通过（修复轮 `r2-fix-2files.log`；独立复核轮 `r2-review-2files.log` 也 22/22）。
- 独立复核：`gates/G2-r2-review.md` 判 P0=0、P1=0、P2=0，通过。
- 提交与远端：commit `5b950ec`（`test(dsh-engram): use os.tmpdir() for temp dirs (relocation fix)`）；`git rev-parse HEAD`、`git rev-parse origin/v5/main`、`git rev-parse v5/main` 均为 `5b950ecda56257b34682999a29b149466684e519`。已推送。

### R3 S4t：静态验证 a–e 通过，老机证据边界

- 老机侧：S4t 已由老机完成并提交（脚本 `70898ec`＋关闭文档 `7dd2027`）；本机未运行 `m7-rule-demote.mjs`（dry-run 也未运行），无真实库可重放或回读。
- 静态验证（`_tmp/reloc/r3a-static-report.md`，对照脚本 `70898ec` 的提交说明）a–e 均通过：
  - a dry-run：只在隔离副本预览，不调用业务写 API；`applied` 为空、`writes`/`apiMutationCalls` 为 0、`index.rebuilt=false`；仍会写预览副本与 `--out` JSON。
  - b 真实入口：硬拒真实 `~/.dsh/engram` 及其子路径（`S4T_REAL_PATH_FORBIDDEN`）；默认 run 目录是带 marker 的 `_tmp/m7/impl/s4t/work/trial` 隔离副本；`--out` 也经 realpath 防护。
  - c 幂等：正常重复 run 走零业务写入校验分支；不承诺并发、重复 dry-run 或重复 `--out` 为空操作。
  - d 动态盘点：运行时从 `graph.listNodes({})` 过滤 `rule.directive@1`、active、仅有 `auto-governor:*` 批准记录的规则；无硬编码 ID 或数量（24 仅注释）。
  - e provenance：新建同数据 draft 并写确定性 source/证据，原 active 节点 retire；回读 revision、actor/reason、数据 SHA、来源/证据与原有证据/评审列表，前后计数核对。
- 老机证据边界：`7dd2027` 的「24 rules demoted ... on live DB, plugin re-enabled」是提交说明/关闭文档的运维声明，静态报告不认证 live DB 写入或插件重新启用；本机也没有老机 live 运行结果 JSON、快照前后计数、备份可恢复性/插件 enabled 的原始证据。本机只确认「静态验证通过」；live 结果与预期数字（规则 draft29/active0、偏好14 不变、总节点≈1284）须以老机证据/工作台批核对账为准（预期数字依赖输入副本，脚本未写死，源码不独立证明）。

### R5 汇总报告

- 自动执行汇总：[r5-final-report.md](../../_tmp/reloc/r5-final-report.md)（草稿）。要点：修复前 1207/21；修复后 1228/1228；2 个测试文件修复（4 insertions(+)、2 deletions(-)）、commit `5b950ec`、G2 P0/P1/P2=0 且已推送；S4t 老机已执行提交、本机无真实库无法重放；环境 node v24.22.0／pnpm 11.21／git 2.56、npm 管理、本机 `.dsh` 无 engram；并列出用户决策清单。
- 该报告 §6 为用户决策清单；本轮 R6 文档批仅在 lead 批准范围内更正项目信息顶部、CHANGELOG 与台账 §8 末尾 P2，其余原文与决策项保留。

## 剩余队列（5 项）

交接文档 §5（行 45–53）原列 7 项，其中 S4t 真实降级与推送 v5/main 已完成；更新后的剩余 5 项（顺序不变）：

1. 用户在工作台批核 29 条草稿（老机）：逐条批准/退役。
2. GitHub Releases 更新日志（本机 `gh` 未安装，需凭据或换机；未创建 tag/release）。
3. S3d 真机观察（老机）：压缩前后各一次注入行为/epoch 生效证据。
4. M7.1 立项：规则激活最终确认权归用户（词法自动 active 收紧）；控制台不显示规则的 UI 问题。
5. m8 UI 整体改版（paused）：先出方案给用户审，再动手。

来源：[换地开发上下文交接 §5](<2026-12-26-relocation-handover.md#L45-L53>)；对应当前简版见 [项目信息.md](../../项目信息.md) 顶部「换地开发交接」的剩余待办。

## 证据索引

`_tmp/reloc/` 文件清单（本地落盘，未入 git；截至本文落盘时）：

- R0：`r0-env-report.md`、`r0-inventory.md`、`r0-doc-audit.md`
- R1：`r1-deps-report.md`、`r1-deps.log`、`r1-deps.log2`、`r1-test-report.md`、`r1-test-run.log`、`r1-test-run2.log`
- R2：`r2-find-report.md`、`r2-fix-report.md`、`r2-fix-2files.log`、`r2-review-2files.log`
- 关卡记录：`gates/G1-r2-fix.md`、`gates/G2-r2-review.md`、`gates/G1-r6-doc.md`
- R3：`r3a-static-report.md`
- R5：`r5-final-report.md`
- R6：`r6-doc-report.md`（本次改动前后对照）；另有 Releases 准备物 `r6-rel-options.md`、`r6-release-notes.md`

所有验证证据均在未入 git 的 `_tmp/reloc/`；仓库跟踪的验证记录仅本文。
