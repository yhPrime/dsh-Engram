# M3-reranker-stage3 残余错误守卫分析（m3-relevance-guard-v0.1 原型，默认关闭）

- 日期：2026-12-20。
- 范围：仅只读复算已归档真实结果，新增默认关闭的纯函数守卫原型、自有测试、评估脚本与开发集报告；不接入生产、不提交。
- 授权依据：Lead m03799 / m03830 / m03859。m03859 同意只做额外 dense 绝对下限 0.70 原型，保留原 policy 输出可审计；以已见 calibration + sealed 为开发数据，不称稳健校准或泛化。

## 1. 结论（先看）

1. **这不是对两项残余错误的解决。** 在默认 `enabled:false` 的旁路对照之外，启用原型且仅设额外 `minDenseCosine=0.70`：两开发集合计，错误注入查询数从 **2** 降到 **1**，错误选中槽从 **2** 降到 **1**，正确选中槽保持 **46**，slot precision 从 **95.83%** 升到 **97.87%**；代价是选中槽总数从 48 降到 47（全部来自拒选，不新增召回）。
2. **唯一被守卫扣留的是 `sealed/HN05`**：policy 选中了无关项 `h20`，denseCosine `0.645195` 低于 0.70，守卫的终态为 `abstain / below-dense-support-floor`，不改写 policy 的原始输出。
3. **`sealed/HL05` 仍然错误。** policy 与守卫均选中 `ht05`，而预期为 `h15`；它的 denseCosine `0.755433`、rawLogit `5.456816`、marginToNext `1.685887`、lexicalCoverage `0.857143`，在原选中项中 raw/dense/lex 排名均为 1。0.70 不放行下损失任何已正确选中项，但同时不触及 HL05；把阈值升到能拒绝它，会损失大量正确选中。详见 §6。
4. **阈值是看完两个开发集的 post-hoc 选择，不是可信校准结果或泛化估计。** 0.70 仅比开发集正确选中项中的最小 denseCosine 高 **0.006466**（`sealed/HP02` 为 `0.706466`）；扫描中 0.7065 已损失 `sealed/HP02`。两集合此前均已被分析，不能称 sealed 为未见；本轮没有新冻结集、没有新留出集、没有真实模型或网络调用。
5. 守卫只做保守拒选：不从其余候选中补选、不恢复漏召、不改变排序/阈值/policy/profile/生产接线。基线漏召的 6/52 个正例查询在守卫后仍为 6/52（helpful 46 → 46）。

## 2. 交付物与完整性

| 交付物 | 行数 | 字节 | SHA-256 |
|---|---:|---:|---|
| `kernel/continuity/m3-relevance-guard.js` | 255 | 12671 | `e6a0077afaa1336aec180a3de34f39232afb910e289af63e55f02a15ac31e65d` |
| `kernel/tests/m3-relevance-guard.test.mjs` | 280 | 14467 | `97aa3521d8e0877b5610227c3fb05b54ab5b9831d9737b42511843dc50f6499b` |
| `tools/m3-relevance-guard-eval.mjs` | 461 | 30149 | `3ad569d4513f5c86944d7a01eeda33ad20dd6e2f5e3509bd4823ad3c182bbe0c` |
| `docs/过程/evidence/m3-relevance-guard-development-2026-12-20.json` | 3974 | 108172 | `b19b7c24565c35c0921b701f1d3604b1585a2794bba07c223fec0f02b2083c0e` |

- 上述四个文件均为本任务新增的未跟踪文件；`git diff --name-only` 为空、`git diff --check` 退出 0。未修改 `relevance-reranker-policy.js`、`relevance-calibration.js`、`memory-retrieval.js`、`plugin-runtime.js`、settings、真实 `.exp`/profile。未 commit。
- 工作区还有其它 owner 的未跟踪文档/工具/结果；不属于本交付，未改动。
- 证据 JSON 由评估器 `--out` 写出，只含 id、布尔/计数/数值特征与告警，不含 query 原文或候选段落文本。其 `generatedAt` 为运行时刻；重新生成会改变该字段及文件哈希。
- 归档输入：`docs/过程/M3-reranker-stage3-真实结果-2026-12-20.json`，2,249,275 字节，SHA-256 `b65dd078c40397792035efdd13cad0c0fc076816f4c928a357a8ad24eb131c4c`；评估器先核对这个完整哈希，不符即拒绝运行。未修改该输入。

## 3. 方法与独立复算

1. 评估器只读归档 JSON 的 `rawCaptures.{calibration,sealed}.records`（各 36 条），用归档的 profile、模型键与原始 `rerank.rows` 对每条重放真实 `applyRerankerPolicy`，再与归档的 `evaluation.perQuery[].rerankerPolicyV1.selectedIds` 逐条核对。结果：**72/72 匹配，0 不一致**。同时将归档的 policy 选中集经默认关闭守卫旁路，再核对一次，**旁路偏差 0**。
2. 基线 headline 不是从旧报告摘抄：重放得到的 `helpfulCleanQueries / wrongInjectionQueries / cleanZeroOnNoRelevant / totalSelectedSlots / relevantSlots / wrongSlots / missedRelevant` 与归档 `evaluation.arms.rerankerPolicyV1` 的对应字段（含 `outcomes.helpfulClean`）逐项核对一致。
3. 将受控的启用原型（floor 0.70）应用于重放后的 policy 结果与原始候选的 dense 证据；输出只认守卫自己的 `selectedIds`，并保留 `policySelectedIds` 供审计。每个 case 记录 policy/guarded outcome、动作/原因、数值证据；`--out` 留完整可复核结构。
4. 评估指标口径（每集合 36 查询，其中 26 个有正例、10 个无相关项；两集合共 72 查询、52 正例查询、20 负例查询）：
   - helpful：正例查询中，唯一选中项属预期相关集（quality 记为 helpfulClean；若还同时错误注入则为 helpfulWithWrong）。missed：正例查询中未选中任何预期相关项；其中又分 cleanZero 与 wrongInjected（missedWithWrong）。
   - wrong 查询数：至少错误注入一个非预期项的查询数；wrong slots：所有错误选中槽数；slot precision = relevantSlots / totalSelectedSlots。
   - cleanZeroOnNoRelevant：无相关项的负例查询中保持零选中的数量；对应错误状态为 negativeWrongInjected。
   - 所有守卫后的数字都是**同一开发数据上的 post-hoc 诊断**，不是独立验证、不是概率校准、不是生产收益承诺。

## 4. 开发集结果（floor=0.70，守卫显式启用）

| 集合/配置 | helpful | missed | wrong 查询 | 选中槽 | 相关槽 | 错误槽 | slot precision | 负例 cleanZero |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| calibration 基线 | 23/26 | 3 | 0 | 23 | 23 | 0 | 100% | 10/10（100%） |
| calibration 守卫启用 | 23/26 | 3 | 0 | 23 | 23 | 0 | 100% | 10/10（100%） |
| sealed 基线 | 23/26 | 3 | 2 | 25 | 23 | 2 | 92.00% | 9/10（90%） |
| sealed 守卫启用 | 23/26 | 3 | 1 | 24 | 23 | 1 | 95.83% | 10/10（100%） |
| 合计基线 | 46/52 | 6 | 2 | 48 | 46 | 2 | 95.83% | 19/20（95%） |
| 合计守卫启用 | 46/52 | 6 | 1 | 47 | 46 | 1 | 97.87% | 20/20（100%） |

合计六类 outcome（基线 → 守卫启用）：

| outcome | 基线 | 守卫启用 |
|---|---:|---:|
| helpfulClean | 46 | 46 |
| helpfulWithWrong | 0 | 0 |
| missedCleanZero | 5 | 5 |
| missedWithWrong | 1 | 1 |
| negativeCleanZero | 19 | 20 |
| negativeWrongInjected | 1 | 0 |

- 相对基线的变化：helpful 0、有效相关槽 0、漏召 0；错误查询 −1、错误槽 −1、选中槽 −1、负例 cleanZero +1。helpful 未增加，不能说改善了召回；missedWithWrong 仍为 1（HL05）。
- 守卫动作计数：pass 47；abstain(below-dense-support-floor) 1；policy 本已 abstained 24；默认 off 时整组 bypass 72。注意默认关闭时 72 条全旁路，不应用 floor。
- 唯一变化 case（直接从证据 JSON）：
  - `sealed/HN05`，category `no_relevant`，expected `[]`；policy 选中 `h20`，rawLogit `-4.611732482910156`，denseCosine `0.6451948682425112`，低于 0.70 的 clearance `-0.0548051317574888`；guarded 选中 `[]`，action `abstain`，reason `below-dense-support-floor`，outcome `negativeWrongInjected → negativeCleanZero`。
- 仍错误 case：`sealed/HL05`，category `lexical_trap`，expected `["h15"]`，policy/guarded 均选中 `["ht05"]`，outcome 保持 `missedWithWrong`。选中项记录：rawLogit `5.456815719604492`、marginToNext `1.6858866214752197`、rawFloorClearance `10.306815719604492`、denseCosine `0.7554326386485143`、lexicalCoverage `0.8571428571428571`、denseRank `1`、lexicalRank `1`、denseTopGap `0.017787905050653863`。

## 5. 原型接口与安全边界（默认 off，未接生产）

模块 `kernel/continuity/m3-relevance-guard.js` 只读输入、纯函数式判定，不访问文件、DB、模型或网络，不写记忆、不改变 policy，无生产模块 import 它。

- 版本常量：`M3_RELEVANCE_GUARD_VERSION = "m3-relevance-guard-v0.1"`，`SUPPORTED_POLICY_VERSION = "m3-reranker-policy-v1"`，`DEFAULT_POLICY = { minDenseCosine: 0.70 }`。
- `createM3RelevanceGuard(options)`：仅接受白名单 `enabled`（默认 `false`，须布尔）与 `minDenseCosine`（默认 0.70，须有限数且在 [-1,1]）；未知/非法抛 `M3RelevanceGuardError`，code `M3_RELEVANCE_GUARD_INVALID_OPTIONS`。返回冻结对象 `{ version, schemaVersion, enabled, policy, evaluate(input) }`。也导出便捷 `applyM3RelevanceGuard(input, options)`。
- 输入形状 `{ policyResult, candidates }`；`policyResult` 是现有 `applyRerankerPolicy` 的冻结算法输出，`candidates` 是含 `itemId/rawLogit/denseCosine` 的原始候选证据。
- **enabled=false（默认）**：原样旁路 policy 的合法 `selectedIds`，`action:"bypass"`、`reason:"guard-disabled"`、`decisions:[]`；不读取候选 dense 证据、不应用阈值、不消耗任何分数。即使候选缺失也与 policy 原结果一致。输出做复制/冻结，不改输入。
- **enabled=true**：只可能把 policy 已选中的**恰好一个**槽保留或扣留；不会新增选中项、重排或回退到 dense/raw/lexical 注入。通过时 `action:"pass"`、`reason:"dense-support-accepted"`；不通过时 `action:"abstain"` 且 `selectedIds:[]`。输出包含 `policySelectedIds`（始终保留原选）、`selectedIds`、逐槽 `decisions[].evidence`（itemId、rawLogit、denseCosine、floor、clearance）和诊断计数。
- **fail closed（宁可不选）**：enabled 下遇到以下任一情形不选中并给结构化 reason，不“信任标签”放行：输入/候选形状坏（`invalid-guard-input`）；policy 版本不符、缺 decisions/ranking、selectedIds 非唯一合法非空字符串、选中的 decision 不是唯一 `select/raw-logit-accepted` 或排名特征不一致（`invalid-policy-result`）；多个选中（`multi-selection-unsupported`）；policy context 非 `trusted`（`policy-not-trusted`）；原始候选缺失/重复（`candidate-evidence-missing` / `candidate-evidence-ambiguous`）；候选与 policy 的 rawLogit/dense/rank 特征不一致（`policy-feature-mismatch`）；dense 证据非有限数/越界或缺失（`dense-support-unavailable`）。边界为含等号：`denseCosine >= floor` 才 pass，`< floor` 即 abstain。
- policy 本已 abstain（selectedIds 空）时输出 abstain / `policy-abstained`，不会自行找替代。
- 这是“额外 dense 绝对下限”原型，不是校准后的门控，不改变既有 policy 的 raw floor、margin、top-1 逻辑或冻结 profile。未来若接入生产，仍需单独评审接线、默认值和触发策略；本任务未做。

## 6. dense 下限敏感性与为什么 HL05 仍未修

下表为在开发集所有已通过 policy 的 48 个选中槽（46 正确、2 错误）上事后扫描“denseCosine < 阈值则拒选”的结果；`损失正确` 相对基线 46 个正确选中槽，`拦截错误` 相对基线 2 个错误选中槽。它是敏感性分析，不是推荐值或验证结果。

| floor 阈值 v | 保留正确槽 | 保留错误槽 | 损失正确槽 | 拦截错误槽 | 被拦截项 |
|---:|---:|---:|---:|---:|---|
| ≤0.645（如 0.64） | 46 | 2 | 0 | 0 | 无 |
| 0.65–0.705（含 **0.70**） | 46 | 1 | 0 | 1 | 仅 sealed/HN05 |
| 0.7065 / 0.707 | 45 | 1 | 1 | 1 | + sealed/HP02 |
| 0.71 | 44 | 1 | 2 | 1 | + sealed/HM04、HP02 |
| 0.72 | 43 | 1 | 3 | 1 | + sealed/HM01、HM04、HP02 |
| 0.74 | 36 | 1 | 10 | 1 | 10 个正确项（见证据 JSON） |
| 0.7554 | 32 | 1 | 14 | 1 | 14 个正确项；HL05 为 0.7554326…，尚未被拒 |
| 0.76 | 30 | 0 | 16 | 2 | 才同时拦截 HN05 与 HL05 |
| 0.78 | 26 | 0 | 20 | 2 | 同上 |
| 0.80 | 19 | 0 | 27 | 2 | 同上 |

- 关键边界（归档证据全精度）：`sealed/HP02` denseCosine `0.706466` 为正确被选中项中的最小值；0.70 − 0.706466 = **0.006466** 的薄余量。`sealed/HN05` 为 `0.645195`，低于 0.70 约 0.054805；`sealed/HL05` 为 `0.755433`，高于 0.70 约 0.055433。0.65–0.705 区间在这 72 条开发样本上结果相同只说明区间内无额外样本边界，不能证明真实安全余量或泛化。
- 要让 HL05 被 dense floor 拒绝，阈值必须严格高于它的 denseCosine 0.7554326386485143（例如 0.7555/0.76）。升到 0.7554 尚未拦住它，正确保留仅 32/46；升到 0.76 虽错误槽为 0，但正确选中只剩 30/46（损失 16/46≈34.8%）。这不是可接受的“修复”。
- HL05 的 top rawLogit、margin、denseTopGap 也不低：denseTopGap 仅约 0.017788，但仍为 dense rank 1、lexical rank 1、raw top；其 lexicalCoverage 为 0.857143。它看起来像“高置信但错误”的广告/词面陷阱，三种已有标量信号都支持错误项；仅靠现有分数设全局阈值没有无损分离路径。要真正改善此类错误，需要更好的语义/证据质量信号或候选表示（可能涉及模型/离线数据），超出本默认 off 纯数值守卫权限，本轮不引入模型调用、不外传数据、不把事后规则硬编码成“修复”。

## 7. 已实测但否决的其他启发式（全部不实现）

以下均为同一 48 个已选中槽上的探索性单变量扫描，结果在证据 JSON `rejectedFeatureTradeoffs`；**没有一项写入模块**。`失去正确` 均相对基线 46 个正确槽。

| 探索特征/拒选条件 | 代表性阈值与结果 | 结论 |
|---|---|---|
| rawLogit 距 floor 的 clearance `< c` | c=0.1–0.2：损失1个正确（sealed/HM01），拦错0；c=0.2383–0.4：损失1正确并拦 HN05（1错）；c=0.5：损失2正确、拦1错 | 只会先伤正确项，拦不到 HL05 |
| marginToNext `< t` | t=1.1：损失 sealed/HL07，拦错0；t=1.3–1.5：损失4正确（M02、HL06、HL07、HM01），拦错0；t=1.686/1.7：损失5正确，才拦到 HL05（1错）；t=2：损失8正确，仍只拦 HL05 | 提高 margin 门不能用廉价代价修 HL05，且会伤害独立边界正确项 |
| rawLogit ≤ t（低 raw 支持拒选） | t=-3：损失3正确，拦 HN05；t=-2：损失5正确，拦 HN05；t=0：损失9；t=3.8：损失25；t=5.4568：损失33正确，仍未拦到 HL05；t=5.5：才同时拦 HN05+HL05，但损失33正确 | 低 rawLogit 只能提示 HN05 一侧；砍向高值会误杀几乎全部正确项 |
| lexicalCoverage ≥ t（高词面覆盖拒选） | t=0.75：损失7正确，拦 HL05；t=0.80/0.84：损失3正确（如 L03、H09、HL08 等），拦 HL05；t=0.857142857：损失2正确（calibration/L03、sealed/HL08），拦 HL05；t=0.87：损失2，拦错0 | 单独用高 lexical 会误伤词面匹配的真实答案，无法无损区分 |
| raw top 不是 dense rank 1 才拒选 | 只拒 calibration/HL06、HL07、HL08，损失3正确，拦错0 | 对 HL05（dense rank 1）完全无效 |
| **事后拟合**的 `lexicalCoverage >= 0.80 && rawLogit < 6.0` | 在开发集只拒 sealed/HL05，损失0正确、拦1错 | **明确不实现、不推荐**：为唯一观察到的 HL05 拟合的合取规则；邻近正确项包括 calibration/L03（raw 7.0305, lex .9412）、L08（7.1206, .7826）、sealed/H09（6.4102, .8421）、HL03（6.6546, .7826）、HL08（7.1718, .9565），边界只是偶然贴合。没有独立集不得宣称规律或采信。 |

- HL05 邻近代价的直接统计（在 46 个被 policy 正确选中的槽中）：若按 rawLogit ≤ 5.456816 拒选，会同时失去 33 个正确项；按 marginToNext ≤ 1.685887 拒选会失去 5 个正确项；按 denseCosine ≤ 0.755433 拒选会失去 14 个正确项；按 lexicalCoverage ≥ 0.857143 拒选会失去 2 个正确项。其自身 rank 全为 1。因此不存在“既便宜又通用”的单标量阈值；保留此负结果为证据，不包装成已修。
- 评估器还发现原 policy 的漏召是既有门槛/排序结果，守卫只减不增，无法召回漏项；这不在本轮修复范围。

## 8. 测试与复现

在 PowerShell 先执行仓库约定环境：`. 'D:\DSH-data\bin\use-d-data.ps1'`（仅环境；未触碰真实 profile/.exp，未用 API key/网络）。本轮实际命令与结果：

```powershell
node --check kernel/continuity/m3-relevance-guard.js
node --check tools/m3-relevance-guard-eval.mjs
node --test --test-reporter=spec kernel/tests/m3-relevance-guard.test.mjs kernel/tests/m3-reranker-policy.test.mjs
# tests 16; pass 16; fail 0; exit 0（新增 m3 guard 8 项 + 既有 policy 回归 8 项）
node tools/m3-relevance-guard-eval.mjs
# exit 0；归档 policy 重放 72/72 匹配；旁路不一致 0
node tools/m3-relevance-guard-eval.mjs --out docs/过程/evidence/m3-relevance-guard-development-2026-12-20.json
git diff --check
# exit 0；git diff --name-only 为空
```

新增 `kernel/tests/m3-relevance-guard.test.mjs` 共 8 项（M3G-01..08），全部合成、确定性、无模型/DB/网络：

- 默认 off 直接旁路原 policy 的 selectedIds，即使候选 dense 缺失/阈值不启用也不改变 policy；
- 启用时等于/高于 floor 通过、低于 floor 只扣留并保留 `policySelectedIds` 审计；自定义 floor 显式生效；
- policy 本已 abstain 时不补选；
- dense 缺失、NaN/Inf、越界、ranking 不一致，候选缺失/重复，rawLogit/dense 特征不一致等均 fail closed 为不选；
- 非 trusted、多选、错误 policy 版本、伪造/坏 decisions 或 ranking 不信任；
- options 严格白名单拒绝未知/非法值；输入/输出冻结、无输入篡改。

既有 `m3-reranker-policy.test.mjs` 8 项同步复跑全部通过，证明本轮未改 policy 行为；其源码未修改。评估器只读归档输入并在 `--out` 时写证据 JSON；默认 stdout 是人类可读报告，`--json` 可输出机器可读结果；也支持 `--min-dense` 仅作探索（非默认推荐值）。

## 9. 局限、风险与后续

- **泛化风险最高**：两个 split 均已见过，0.70 是事后选择；阈值离正确样本最小 denseCosine 仅约 0.0065。不能把这个 prototype 的数字当真实线上收益、校准概率或未见过数据表现。
- **只改善1/2错误**：HL05 照旧被错误注入；如业务不能接受该类高词面陷阱，不应以本报告宣称质量门已解决，需更强语义/来源质量模型或人工/证据侧设计。任何新模型或新数据使用需另获授权，并注意不外传记忆内容。
- **召回损失**：守卫只能拒选不能补选；被扣留的 HN05 是正确行为，但未来若误扣相关项会变成漏召，换区间到 0.7065 即出现该风险。6 个漏召正例查询未改善。
- **生产边界**：模块未接任何生产 import，默认 off；原 policy、归档 profile、memory retrieval、assembler、runtime、settings 均未改。接线前需独立评审，不应通过改冻结 profile 或直接替换 archived policy 来偷偷启用。
- **验证建议**：由 m1-reviewer 独立冻结的新集（本轮未创建、未查看、未运行）经 Lead 审核后，可预先固定候选阈值再一次性评估；在独立数据证明前维持默认 off/研究态。若只看现有开发集，请只引用为 post-hoc 原型证据。
- 未做事项：未改真实 `.exp`/profile、未跑真实模型或真实 API、未读/写密钥、未 commit、未登记其它 owner 的测试清单、未更新共享项目文档。只新增本任务自己的模块、测试、评估器、证据与本报告。
