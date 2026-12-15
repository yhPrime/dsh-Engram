# P3 可信治理评测基线（固定种子合成基准）

- 基准种子：20261215；固定评测时钟：2026-12-15T06:00:00.000Z
- 工作区（假路径）：C:/synthetic/ws-alpha、C:/synthetic/ws-beta；另有 global 条目
- 数据源：全部由脚本在临时目录用现有写 API 生成；不读取真实 .exp，不调用模型或网络
- 标签：合成 gold labels（人工构造的相关性真值），仅用于验证指标口径
- 路径：基线产物中的随机临时目录已替换为 <temp-data-dir>，便于复跑比对

# 可信治理评测报告（governance-eval 1.0.0）

- 只读：是；生成时间：2026-12-15T06:00:00.000Z
- 数据目录：<temp-data-dir>
- 标签来源：<temp-data-dir>/labels.gold.json；k=3
- 证据等级（evidenceLevel）：**sufficient**
- 说明：本工具只输出指标与建议，不修改任何配置，不自动切换默认；合成基线不代表真实效果。

## E 默认切换准入门（只建议）

门限：标注注入条数 ≥ 30，最大重复率 0.1，最大泄漏条数 0，完整性必须为 ok。

| flag | 建议 | blockers |
|---|---|---|
| trustGovernance | on | — |
| scopeIsolation | on | — |

警示（不阻断，仅提示 shadow 统计）：shadow-obsolete-leak:3（仅警示，不计入实注泄漏硬门）；shadow-would-leak:exp_old_pref_A,exp_deleted_beta,exp_expired_alpha

## A 记录完整性

| 项 | 值 |
|---|---|
| 状态 / integrity | ok / ok |
| 页面 pages | 11 页，损坏 0；最新页 2026-12-15T06:00:00.000Z |
| 缓冲 buffers | 0 条待刷，0 bytes，损坏文件 0 |
| 队列 queue | active backlog 0；pending=0 retry=0 complete=0 quarantine=0；最老活跃 job n/a |
| 图 graph | 节点记录 14（唯一 14）；链校验 ok（errors=0）；最新写入 2026-12-15T06:00:00.000Z；落后最新页 0 小时 |
| 捕获完整性（应采/实采、末条答复落盘、捕获延迟） | n/a：离线评测不探测会话源，需单独跑会话探针 |

## B 注入质量

标签：12 条事件级标注命中（共 12 条、未命中 0）；已标注注入事件 12，未标注有效注入事件 1；已标注注入条目 36（前 k=3 内 36）。

| 指标 | 值 |
|---|---|
| precision@3（micro，相关已注入/已注入） | 0.9167 |
| precision@3（macro 按事件均值） | 0.9167 |
| precision（全部已标注注入条目） | 0.9167 |
| 误注入率（1 - precision） | 8.33% |
| 已标注注入中的作废/过期泄漏 | 0（0%） |
| 跨工作区泄漏（有 workspaceKey 标签的事件） | 0 |

运营统计（不依赖标签）：

| 指标 | 值 |
|---|---|
| 有效注入事件 / shadow 行 / skipped | 13 / 4 / 1 |
| 已注入条目 | 36 |
| 重复注入次数（同 session 同 id 再次出现） | 1；重复注入率 2.78%；含重复的行 1 |
| 实际注入作废/过期泄漏 | 0（0%） |
| 空注入 | 1 / 13（7.69%） |
| shadow 作废泄漏（仅警示） | 3：exp_old_pref_A, exp_deleted_beta, exp_expired_alpha |
| 带 governance 的注入行 / 无 governance 旧行 | 12 / 1 |
| 经验候选分布 trusted / candidate / context / legacy | 11 / 16 / 0 / 2（candidate 55.17%，trusted 37.93%，legacy 6.9%） |
| 记忆候选分布 trusted / candidate / context / legacy | 2 / 3 / 2 / 0 |
| wouldFilter 估计 | 19（来源：usage-governance.wouldFilter） |
| shadow skipped（空注入等） | 1；skipped 原因：{"low-score":1} |

## C 可信供给

| 来源 | 总数 | trusted | candidate | context | legacy | candidate 占比 | 缺 governance（计入 legacy） |
|---|---|---|---|---|---|---|---|
| 经验行 | 11 | 2 | 8 | 0 | 1 | 72.73% | 1 |
| 图记忆节点（非经验投影） | 3 | 1 | 1 | 1 | 0 | 33.33% | 0 |
| 图经验节点投影（仅参考，不重复计入） | 11 | 2 | 8 | 0 | 1 | 72.73% | 1 |

- 经验候选原因码：{"auto-recorded":3,"negative-feedback":1,"review-expired":1,"lifecycle-deleted":1,"lifecycle-superseded":1,"evidence-incomplete":1}。
- 经验潜在可提升候选：1（feedback-qualified=0，evidence-incomplete=1，被生命周期/负反馈阻断=4）；缺失证据字段计数：{"appliesTo":8,"notApplicable":8,"reviewNote":7,"reviewAfter":7}。
- 潜在可提升候选合计：1（占候选 11.11%）；真实候选→可信提升率：n/a（原因：no-history-in-snapshot；快照没有历史版本/时间序列，不能观测真实提升率）。

## D 成本

usage.jsonl（分账：字符不是精确 token；estimatedTokens 只取账本已有字段）：

| 范围 | 行数 | chars 合计 | chars 均值 | estimatedTokens 合计 | estimatedTokens 均值 | costEstimate 合计（USD） | 缺 estimatedTokens 行 | 缺费率行 |
|---|---|---|---|---|---|---|---|---|
| 实际注入（有效 inject） | 13 | 1027 | 79 | 365 | 30.4167 | 0.000145 | 1 | 2 |
| shadow | 4 | 298 | 74.5 | 108 | 27 | 0.000031 | 0 | 0 |
| 全部行 | 18 | 1378 | 76.5556 | 490 | 28.8235 | 0.000181 | 1 | 2 |

说明：costEstimate 合计只汇总带费率的行；缺费率行数 = 该范围总行数 - 带 costEstimate 的行数。tokenEstimateMethod 分布（实际注入）：{"text-heuristic":12}。

LLM 账本（llm-usage.jsonl）：

调用 5 次；inputTokens=3830，outputTokens=832，totalTokens=4662（token 缺失调用 0）；耗时合计 3380 ms，均值 676 ms；降级 1（20%）；预算命中 1（20%）。

| 分组维度 | key | 调用 | inputTokens | outputTokens | totalTokens | token 缺失调用 | 耗时合计 ms | 耗时均值 ms | 降级率 | 预算命中率 |
|---|---|---|---|---|---|---|---|---|---|---|
| 用途 usage | classify | 2 | 230 | 32 | 262 | 0 | 340 | 170 | 0% | 50% |
| 用途 usage | consolidate | 2 | 2700 | 400 | 3100 | 0 | 1840 | 920 | 50% | 0% |
| 用途 usage | summarize | 1 | 900 | 400 | 1300 | 0 | 1200 | 1200 | 0% | 0% |
| provider | bench-llm | 5 | 3830 | 832 | 4662 | 0 | 3380 | 676 | 20% | 20% |
| model | flash | 3 | 2790 | 412 | 3202 | 0 | 1950 | 650 | 33.33% | 0% |
| model | pro | 2 | 1040 | 420 | 1460 | 0 | 1430 | 715 | 0% | 50% |
| provider/model | bench-llm/flash | 3 | 2790 | 412 | 3202 | 0 | 1950 | 650 | 33.33% | 0% |
| provider/model | bench-llm/pro | 2 | 1040 | 420 | 1460 | 0 | 1430 | 715 | 0% | 50% |

## 口径与边界

- A 复用 gam-health 的只读 buildHealthReport（probeSessions:false）；无 gam 目录返回 unavailable；integrity=warn 表示可用但有积压/隔离/图落后/缓冲待刷，仍不满足建议 on 的保守条件。
- B 有效注入 = event=inject 且 skipped 为空，或无 event 的旧式 passive-recall/inject 行且 skipped 为空；event=shadow 不是实际注入，其泄漏只作警示。
- B 相关性只来自人工/半自动 gold labels（事件级 relevantIds/obsoleteIds 或全局 itemVerdicts）；无标签或无命中事件时 status=n/a，不输出 precision。
- C 中图经验节点是经验行的治理投影，单列不计入 overall；潜在可提升候选是纯规则估计，不等于已发生提升。
- 报告不含会话应采/实采、末条助手答复落盘、捕获延迟等需要会话源对照的指标；这些需另跑会话探针，不能由离线 health 推断。

