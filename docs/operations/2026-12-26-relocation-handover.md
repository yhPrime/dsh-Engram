# 换地开发上下文交接（2026-12-26 晚）

> 用途：用户将更换开发地点。本文件是**完整上下文交接**（项目信息.md 顶部「换地开发交接」段为简版指针）。新环境接手时先读本文件，再读 `docs/plans/2026-12-26-m7-package-responsibility.md` 与台账 `docs/operations/release-known-gaps.md`。

## 1. 仓库与远端

- 本地：`C:\Users\yh\Documents\workSpace\Public AI Agent workspace\WorkDeepSeek\插件\dsh-engram`
- 远端：`https://github.com/yhPrime/dsh-Engram.git`，分支 `v5/main`；已推送至 `cc56e0d`（2026-12-26 晚）。
- 新地点：`git clone` 该仓库并 checkout `v5/main`；未推送的只有 S4t 及其后续（本文件写时在途）。

## 2. 产品现状（截至交接时刻）

- 发布线：**0.1.0-k9.0**（仅本地安装区分新旧；不 tag 不 publish；三发布线包 dsh-engram/client-adapter/server-adapter 升 k9.0，其余 23 包保持里程碑版本）。
- 桌面生产态：k9.0 官方安装＋已加载（`fiberPhase=active`，22/22 服务含 rulePack、backgroundJobs）；真实库已应用（停插件窗口→快照→隔离两遍幂等→文件层替换→启用）。
- 真实库：**38 active（偏好 14＋规则 24）＋规则 draft 5**；其余 1200+ 为候选/dormant；索引 docs=FTS 与节点数一致。
- 备份：配置 `C:\Users\yh\.dsh\engram-upgrade-backups\pre-k9-20261226-1905`；迁移前库在 `_tmp/m7/impl/s4r/`；S4t 快照在 `_tmp/m7/impl/s4t/snapshot/`。

## 3. 用户裁定记录（按时间，均在 2026-12-26）

1. 规则类记忆不该由记忆包管理 → 新建**规则包**；记忆包只存＋取；经验包从记忆素材蒸馏；技能包不变。
2. 记忆包「只负责记」，内容归类是其他包的事（偏好=画像事实，留记忆包）。
3. 8 条规则**降级等规则包做好重审**；规则召回=**按需召回＋渐进披露，无 T0**。
4. 联想注入去重：**上下文丢失感知**（压缩纪元）——S3b 已上线。
5. 认领**两级制**：L1（同句用户主语＋强义务、无否认/条件）自动 active；L2（先归属＋义务、后有条件）→ draft `conditional-review` 待人审；裸祈使/否认/报道/问句不产出。词法 v1 为有界能力，同类新发现登记 P2 不再迭代。
6. 记忆包召回能力必须保留（只去掉分类职责）。
7. README=对外产品介绍（图文）；更新日志写 CHANGELOG.md 与 GitHub Releases；MD 不放进度/里程碑/测试数字。
8. UI 现状不合格 → **先收口功能，UI 整体改版另立项**（m8，方案先审后做）。
9. 顺序裁定：**先安装（新代码）再改真实库**；「退出 DSH」不可行（lead 会话跑在桌面进程里）→ 停写窗口改用**临时停用插件**。
10. 24 条规则用户无印象（旧系统英文蒸馏物）→ 裁定 **A：全部降级为待复核草稿**，用户在工作台逐条批准/退役；规则激活最终确认权归用户（列入 M7.1 改进）。

## 4. 实施完成清单（M7，全部独立复核 P0/P1=0 后分笔提交）

| 片 | 内容 | 提交 |
|---|---|---|
| S1 | 规则包本体 rule.directive@1 四态、rule-gate-v1、认领提取器、contracts 端口、边界守护 | `2cf6d78`＋`67d7848` |
| S2a | 装配 21→22、route、披露 T1–T3、索引、命令 18→20、UI 最小接入（规则标签/天平 glyph/草稿 activate(approve)/retire） | `cc64ece`＋`a4189bf`、`1b1fb32` |
| S3b | 上下文丢失感知召回去重（contextEpoch=compaction 纪元） | `07c46ab` |
| S4 | 隔离迁移脚本（认领＋退休＋幂等＋守卫） | `4aad5e6` |
| S4r | 真实库应用脚本（偏好归属 v1＋规则认领） | `5c291a9` |
| S5 | 记忆包瘦身：schema fact/preference、拒 rule；m4-replay 只产素材 | `465d5fc` |
| S6 | 8 份产品 README＋11 份内部 README 去日志＋CHANGELOG/台账/计划 | `e72ce29` |
| S7 | k9.0 版本批＋bundle（434427B/192 成员/25 bundled）＋隔离三证 | `f36706b` |
| 交接 | 事实更正（真库从未被 M4 重放写入）、完成交接 | `63c0a89`/`09dbad1`/`8bce29f`/`cc56e0d` |

## 5. 在途与剩余待办（按用户已定顺序）

1. **S4t（当下手头活）**：24 条 active 规则降级为待复核草稿（新 draft 节点＋原节点 retire，provenance 保留）。脚本 `scripts/m7-rule-demote.mjs`（dry-run/run、真实入口硬拒、**动态盘点** active rule 集）。**真实执行 SOP**：plugin_manager 停用 `include:dsh-engram-v5` → 窗口快照＋备份 → dry-run 复算 → `--mode run` → 回读核对（规则 draft29/active0、偏好14 不变、节点≈1284）→ 重新启用。任务卡 `_tmp/m7/impl/s4t-TASK.md`；完成后补一笔提交＋推送。
2. 用户在工作台对 29 条草稿逐条批准/退役。
3. 推送 v5/main（随每笔提交）。
4. GitHub Releases 更新日志（需 gh 或凭据，尚未验证本机可用）。
5. S3d 真机观察：压缩前后各观察一次注入行为（epoch 生效证据）。
6. M7.1 改进立项：规则激活最终确认权归用户；控制台不显示规则列表的 UI 问题。
7. m8 UI 整体改版（paused）：先出方案给用户审，再动手。

## 6. 环境与纪律（照旧）

- Node `C:/Program Files/nodejs/node.exe`（v24）＋ pnpm v11；测试跑法 `node --test "packages/<pkg>/test/*.test.js"`（目录参数会失败）。
- pwsh 勿用 `$HOME`（保留变量）；junction 先核 `LinkType/Target` 再摘。
- 永不提交：`docs/API key/`、`docs/operations/k8c17-v3-disposition.md`、`_tmp/**`、`dist/**`；不 `git add -A`；分笔 `git add -- <path>`。
- 真实库纪律：仅 fs 层 sha256/size/mtime sentinel 与共享读流快照；副本 query_only 诊断；真实写必先备份＋窗口快照＋隔离幂等验证＋回读，未得 kernel-reviewer 独立复核不执行。
- 团队：kernel-fixtures 实现、kernel-reviewer 独立复核（P0/P1=0 签收，自报不算）、lead 定稿监管提交；报告/证据落 `_tmp/<task>/` 与 `_tmp/<task>-review/`。
- 台账：新 P2 必先登记 `docs/operations/release-known-gaps.md`，由复核/lead 决定关闭或延期。

## 7. 证据与产物索引（落盘，未入 git）

- `_tmp/m7/survey/`：只读影响面盘点（54 文件/392 命中，F-01…F-09）。
- `_tmp/m7/impl/s1/`（含 3 轮修复＋oracle fixtures）、`s2a/`、`s3/`、`s4/`、`s4r/`（v2 权威）、`s5/`、`s6/`、`s7/`、`s4t/`（在途）。
- 复核报告：`_tmp/m7/{s1,s2a,s3,s4,s4r,s6,s7}-review/REPORT.md`。
- 台账 §7 事实更正、§8 P2 处置：`docs/operations/release-known-gaps.md`。

## 8. 术语速查

- L1/L2：规则认领两级（L1 自动生效；L2 条件规则入 draft 待审）。
- 四态：draft→active→superseded/retired（correct 走 supersede）。
- epoch：上下文纪元＝压缩计数；同纪元不重复注入，纪元前进允许重注。
- 四包：memory（事实＋偏好存储/召回）、rule（规矩认领/审核/按需召回）、experience（素材蒸馏）、skill（只检不跑）。

