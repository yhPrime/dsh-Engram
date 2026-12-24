# K8c17 技能完整化 P0 暂停交接

- 日期：2026-12-24（Asia/Shanghai）。
- 停手原因：用户明确「当前项目有结构性问题暂停开发，等待新计划」「做个交接先停手」。不要再自动推进、复核、改码或提交未审代码；恢复需用户给出新计划并明确说继续。
- 本文件是暂停时的工作树快照交接；正式基准以 `git rev-parse HEAD` 与 `git status --short` 实时结果为准。

## 1. 已提交且可信任的基线

- 分支 `v5/main`；HEAD 与 `origin/v5/main` 同为 `98d6477829e6d3910fa5392a361604e2bf658b4d`。
- 已独立复核并提交的最近一批：`f6766d8`（K8c16 四页重做）→`23d3ffd`（P2 收尾）→`98d6477`（Outbox 元数据与死文案微修）。lead 在 `23d3ffd` 后实跑全仓 **893/893**，`98d6477` 后实跑 **894/894**；第四轮独立复核通过（P0/P1 无）。
- K8c16 四页（沉淀台/知识地图/运行轨迹/控制台）与技能管理第一批、旧版星图直移、默认沉淀台/内部滚动、旧版侧栏图标均已落盘提交。E2E 证据：`_tmp/k8c16-ui/e2e/`（33 检查、脚本+日志），截图：`_tmp/k8c16-ui/preview/`（20 张，最终时间晚于源码）。这是隔离真实 Web 证据，**真桌面签收尚未做**。
- 已提交的文档与计划：`docs/operations/k8c15-v5-ui-blueprint-audit.md`（差距审计）、`docs/plans/2026-12-24-k8c16-workbench-redesign.md`（四页设计与验收）、`docs/plans/2026-12-24-k8c17-skill-completeness.md`（技能完整化计划；其中 §4.5 reviewer 口径已统一为会话级）。
- 此前历史归档：`归档/项目信息-2026-12-dsh-engram.md`（K8c14 星图直移、早前 UI 复核等）。

## 2. 工作树里尚未提交、不要丢弃的 K8c17 P0

- 停手时快照：29 个 tracked M（其中 28 个为 K8c17/K8c16 相关代码、测试、计划与两份包内 README；另一个 `项目信息.md` 含并行产生的结构讨论记录）；7 个 untracked：`docs/API key/`（用户私密目录，绝不读/不提交）、两份非本轮计划（`docs/plans/2026-12-24-zero-human-continuous-recall.md`、`docs/plans/2026-12-24-session-context-pack.md`）、4 个 K8c17 新文件（`packages/packs/skill/src/skill-markdown.js`、test/skill-files.test.js、test/skill-import.test.js、test/skill-revise-scripts.test.js）。
- 这些 K8c17 改动**未提交、未最终验收**；不要当成已交付，也不要 reset/discard。不要把 docs/API key、非本轮未跟踪计划或 `项目信息.md` 中并行结构笔记擅自提交。
- 已实现内容（无 SQLite schema/migration）：
  - P0-1 修订不丢脚本：`skill.revise` 省略 `scripts` 保留旧版本脚本原字节；`scripts: []` 清空；显式完整数组替换；失败不留下新 revision/目录。
  - P0-2 `SKILL.md` 导入：严格 frontmatter 共用 parser、规范化 Base64、≤40 KiB、严格 UTF-8、typed diagnostics、规范化 revHash 去重与同名 warning、导入为 draft（不会自动 active）。
  - P0-3 只读文件查看：manifest-exact 路径、hash/size、realpath 到当前版本目录、有界读取与 UTF-8/二进制/大小门限、稳定错误码；不执行脚本。
  - P0-4 外部技能诊断/roots 优先级/遮蔽/missing 的只读投影，加 4 个专属开关 `skill.external`、`skill.external.overlay`、`skill.external.fork`、`skill.import`，provider/disclosure/Command 后端强制；外部总关不扫描、不写 stateFile。
  - P0-5 五段（草案/生效中/已弃用/回收站/外部技能）、回收仅 restore、模板标为本地示例、不与导入混淆。
  - P0-6 CommandApi 可信 context：UI 写为 `ui:skill-manager` + `ui:skill.*`；import/fork/sleep 保留真实 actor/reason；客户端伪造 actor/reason 被剥除；来源 origin/refs 由真实记录派生。
  - P0-7 睡眠 provenance 呈现 source/batch/item/status 等，不显示 dedupeKey；无原文引用时明确说明。
  - 额外修复：导入/成功/打开已有不绕过 dirty editor 守卫；ImportDialog 初始焦点、Tab 圈定、Esc、关闭还原；旧 importFile 残留；F1-F4 安全发现（外关副作用/500、空白字段 typed 422、JSON 转义控制字符/代理、U+2028 导致 refs 丢失）与 readText 当前版本目录 path containment。

## 3. 验证到哪一步了（关键）

- 第五轮独立功能复核（在安全修复前，当时 921/921）：后端 P0-1~P0-7 逻辑总体通过，但指出 2 个前端 P1（导入绕过 dirty guard、ImportDialog 焦点）和一些 P2/测试缺口。
- 独立安全/对抗复核（同一 921 状态）：未确认高危/严重漏洞；确认 4 个低—中问题 F1–F4（详见上条），当时已提出修正建议。
- `skill-fixer` 之后又修了 P1/P2/F1–F4 并自报：全仓 **934/934**（连续3次一致）、client-shell **71/71**、adapter 124/124、backend targeted 244/244、`node --check`/`git diff --check` 通过；用隔离 headless mock DOM 验证了焦点/守卫，但不是 live DSH。**这些数字是执行者自报，lead 与独立复核者尚未在最终快照确认。**
- 已向 `skill-reviewer`（第六轮功能）与 `skill-security-reviewer`（F1–F4 收口）发出复验请求；用户随即暂停，二者都只回复「已暂停」，**没有给出最终复核结论**。不要当通过。
- 暂停时 `get_goal` 返回空（无 active goal），Timeline `tree-6b7f12445e194655` 的 contract/skill-ui/verify 均为 paused；无运行中子智能体、无运行中 job。

## 4. 尚未完成/已知边界

- 未做：K8c17 最终快照的独立功能/安全复验、隔离真实 DSH Web 新 UI（导入对话框/五段/外部诊断/只读文件）的亮/暗 1440 与 390 目检、键盘焦点实测、E2E 脚本/截图、真桌面用户签收、README/交接/验收文档最终同步。
- `activate` 的可选复核备注未实现（计划 P2-3）。
- 显式 `scripts` 数组仍会丢掉 manifest 中已有的 `references/*`（P1 后续）；脚本/参考文本编辑、睡眠引用表/迁移、大文件上传、外部可写 roots、外部动作审计、真实身份认证等 P1 均未授权、未做。
- 没有 schema migration；所有修改在源码/测试/计划/包 README 层面。
- 用户所说「结构性问题」的具体内容未在本次会话展开；不要把本交接中的实现升级视为对新计划的批准。`项目信息.md` 现有并行结构讨论（界面插件合并、依赖包归属、三大机制等）是待定输入，不是已完成决定。

## 5. 恢复时的最小步骤

1. 先得到用户明确「继续」或新计划；若新计划改变架构，先只读评估未提交 K8c17 改动如何处置，不擅自 reset。
2. `git status --short`、`git rev-parse HEAD`、读本文件与 `项目信息.md`、`k8c15/k8c16/k8c17` 计划；确认哪些未跟踪文件属于其他工作线。
3. 重跑 `node --check`、`git diff --check`、全仓 `npm test`；重新发起独立复核（原 `skill-reviewer`/`skill-security-reviewer` 均已停止，不会自动恢复）。
4. 只复核通过后，按范围分笔 `git add` 显式路径并提交；禁止把 `docs/API key/` 或非本轮计划纳入。
5. 做隔离真实 DSH Web E2E/截图后再由用户刷新真实桌面确认；最后更新 README、`项目信息.md` 与验收文档。

## 6. 相关路径

- 计划：`docs/plans/2026-12-24-k8c17-skill-completeness.md`、`docs/plans/2026-12-24-k8c16-workbench-redesign.md`。
- 审计：`docs/operations/k8c15-v5-ui-blueprint-audit.md`。
- 已验收证据：`_tmp/k8c16-ui/e2e/`、`_tmp/k8c16-ui/preview/`（忽略目录，保留用于回溯）。
- 主要未提交源码：`packages/adapters/dsh-engram/client.js`、`host-plugin-core.js`、`external-skill-manager.js`、`packages/packs/skill/`、`packages/system/command-api/`、`view-api/`、`sleep-runtime/`、`contracts/` 及测试。
