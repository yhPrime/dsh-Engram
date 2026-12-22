# K5b 实施计划：disclosure-gate T0–T3（完成 K5）

- 日期：2026-12-23；状态：已执行（K5b disclosure-gate 完成，K5 收口；验收见 `docs/operations/k5b-disclosure-acceptance.md`）。起点 v5/main `65b241f`，516/516；K5a embedding/index 已交付。
- 范围：只做 disclosure-gate 和 K5 收口；K6 睡后不做。

## 1. 包/契约/开关

- 新包 `packages/system/disclosure-gate`（engram-disclosure-gate 0.1.0-k5.0），服务 `disclosureGate`，契约 `engram.disclosure`，方法 6：`status`, `propose`, `open`, `find`, `read`, `feedback`。
- 依赖注入 `featureSwitches, gamGraph, indexEngine, governance, contentFs`；注册 `retrieval.disclosure`（default true）。所有公开操作先过本开关。K5_CONTRACTS = [embedding, index, disclosure]。
- 无持久会话目录、无累积清单；引用为 HMAC 签名短期 token（v1.payload.sig；payload 含 nodeId+exp，默认 TTL 5min，HMAC secret 每实例随机），TTL 失效/签名错/节点消失/类型不符/非 active/pack 主开关关闭 -> 失效。

## 2. T0–T3

- **T0**：`propose({query,...})` 调 index.search 零命中 -> `{tier:0,injected:false,messages:[],refs:[]}`。若 index 返回 paused，则 tier0 + status paused + reason，仍不注入；不改 system prompt。
- **T1**：命中后只返回一条普通来源消息（role user / channel source），内容只有固定提示和最多 `t1MaxRefs`（默认3）个短期 ref token；总长度≤`t1MaxChars`（默认600），不得含 name/slug/title/摘要/正文/score/type。返回 refs 数组。refs 由 index.search 候选生成；不调用主模型。
- **T2**：`open({ref})` 校验后返回纯元数据，无正文：
  - memory.fact：theme + 同主题 active 数量（不给 title/text）。
  - experience.lesson：conditions/tags 条件标签（不给 title/text）。
  - skill.entry：name、description、H2 章节 {id,title,required}、resources（manifest 除 SKILL.md 外的路径）；不读正文给调用方。
- `find({intent,...})` 是显式检索：调 index.search，将最多结果转为 T2 metadata（每个带新 ref）；paused 返回 status paused 无结果。
- **T3**：`read({ref, full:true|sections:[ids]|file:'scripts/...'})` 才返回正文/资源内容。memory/experience 隐式节 body。
  - 预算 `t3MaxChars`（默认4000，按 Unicode 码点计数）不足 -> 整次 `DISCLOSURE_BUDGET_EXCEEDED`，绝不截断；
  - skill 默认所有节 required（硬约束）；章节标题里显式 `<!-- engram:optional -->` 才是可选节。sections 请求自动并入全部 required 节；未知节报错；full 给整篇正文；`file` 只按 manifest 显式读取且校验 sha256。
  - skill 读时校验 manifest 中的 SKILL.md/脚本摘要；T2 后文件变了 -> `DISCLOSURE_CONTENT_CHANGED`，要求重建索引。脚本内容只在显式 `read({file})` 返回。
  - 返回 `{tier:3, ref, kind, content,..., truncated:false}`。
- 使用反馈：`feedback({ref,outcome,note?,actor?})` 校验 ref 后调 governance.recordFeedback；不自动改状态；outcome 由 governance 验证。

## 3. 错误与安全

- `DISCLOSURE_FEATURE_DISABLED`, `DISCLOSURE_INVALID`, `DISCLOSURE_REF_INVALID`, `DISCLOSURE_REF_EXPIRED`, `DISCLOSURE_REF_REVOKED`, `DISCLOSURE_SECTION_UNKNOWN`, `DISCLOSURE_BUDGET_EXCEEDED`, `DISCLOSURE_CONTENT_CHANGED`, `DISCLOSURE_FILE_NOT_FOUND`, `DISCLOSURE_SCHEMA_CONFLICT`(if schema) — 实际错误码以 README 为准。
- ref 每次 open/find/read/feedback 重新验签+查当前节点状态和 pack 主开关 -> 禁用立即拒绝（不缓存授权）。读链只读；不要持久化 token。
- 输入入口浅快照；status/预算读数不做可变状态累积。
- 预算/配置常量可注入构造参数（now/secret/ttl/t1MaxRefs/t1MaxChars/t3MaxChars），便于单元测试；插件可用 config 覆盖。

## 4. 验收

- T0 无命中 messages/refs=[], 不调用 system prompt；paused 不注入不 fallback；T1 内容仅 ref token+固定提示，无标题/正文/score/slug/type；预算限 ref 数/字符。
- T2 三种类型 metadata 精确禁正文；open 不改状态；TTL 过期/签名错/跨实例/节点 retire/技能禁用/开关关 均立即拒绝；find paused/no hit 处理；无累积列表。
- T3 full/sections/file、可选标记、required 自动并入、预算等值通过/越1拒整次、skill 变更摘要拒绝、脚本只经显式 file；memory/experience 正文；feedback 入 governance。
- 包边界 / 真实 npm pack / workspace lock / contracts 方法表 / 开关矩阵 / 重挂 / getter 快照；独立对抗 + 只读红队；全量 516→新计数；文档/项目信息/提交/清理。
