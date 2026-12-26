# engram-memory-pack · 记忆包

Engram 的长期记忆。它只负责保存与取出**事实**和**偏好**，不替规则包判断一句话是不是规矩，也不替经验包总结做法。

## 它记住什么

`memory.fact@1` 保存用户明确表达的事实与偏好，例如「用户喜欢简洁的回答」「项目使用 Node.js 24」。一条记忆可以带标题、主题、标签、适用范围、环境、有效时间和置信度；没有主题时归入未分类。

```js
import { memoryPackPlugin } from 'engram-memory-pack';

const memory = kernel.ctx.get('memoryPack');
const candidate = memory.capture({
  title: '回答风格',
  text: '用户喜欢先给结论、再给依据的回答。',
  kind: 'preference',
  theme: '协作',
});
// 人工复核后激活；expectedRevision 防止基于旧版本误改。
const active = memory.promote({ nodeId: candidate.id, expectedRevision: 1, reviewer: 'alice' });
```

**新内容只接受 `fact` 与 `preference`。** 规矩属于规则包，不写入记忆。

## 生命周期

```text
candidate ──promote──▶ active ──contest──▶ contested ──resolveContest──▶ active
    │                     │                    │
    ├─reject▶ rejected    ├─supersede▶ superseded │
    └────────retire───────┴─expire▶ expired──────┴────retire──▶ retired
```

- **capture**：创建 `candidate` 草案，尚不参与自动召回。
- **promote／reject**：审核草案；必须提供非空 `reviewer`，审核记录与状态迁移在同一事务完成。
- **correct** 可走通用纠错路径；显式稳定的 `canonicalKey` 才允许自动生效，系统自动派生的哈希不会获得人工纠错待遇。
- **forget／retire**：按稳定标识退役；不物理删除历史，旧版本和来源保留以便追溯。
- **supersede**：只取代自己的记忆节点，并留下 `superseded-by` 关系；被取代或被遗忘的记忆不再作为有效内容召回。
- **有效期**：`validFrom`／`validUntil` 使用带时区的 ISO 时间；窗口左闭右开，到期后索引与召回按有效时间过滤。

每次写入都需要 `expectedRevision`；版本过期会返回冲突而不是静默覆盖。读接口不受写开关影响。

## 服务接口

```js
memory.capture({ text, title?, theme?, tags?, scope?, kind?, confidence?, environment?, validFrom?, validUntil? })
memory.get(nodeId)
memory.list({ state?, theme?, kind?, limit? })
memory.promote({ nodeId, expectedRevision, reviewer, note? })
memory.reject({ nodeId, expectedRevision, reviewer, note? })
memory.contest({ nodeId, expectedRevision, actor?, reason? })
memory.resolveContest({ nodeId, expectedRevision, reviewer, note? })
memory.supersede({ nodeId, expectedRevision, byNodeId, actor?, reason? })
memory.expire({ nodeId, expectedRevision, actor?, reason? })
memory.retire({ nodeId, expectedRevision, actor?, reason? })
memory.attachEvidence({ nodeId, sourceId, stance?, independenceKey?, excerpt? })
memory.recordFeedback({ nodeId, outcome, actor?, note? })
```

服务名 `memoryPack`；插件注册 `memory.fact@1` 定义与功能开关。字段与代码字符串遵守 `engram-memory-pack` 的类型契约，未知字段会被拒绝。

## 写入闸门

`memoryPack.assessGate(candidate)` 是只读的 `memory-gate-v1` 判定：

- 只有明确标注的 `preference` 记忆在 `remember` 且内容结构有效时得到 `active`（`explicit-remember-preference`）。
- `fact` 等普通内容保留为 `dormant` 草案，由用户或经验提炼流程决定是否使用；不会自动生效。
- `rule`、`procedure`、缺失或非法字段直接 `reject`；规则由 [规则包](../rule/README.md) 负责。
- 显式纠错键、显式遗忘键按各自受控工具操作判定；无效输入一律 fail-closed。

直接调用底层 `writeGate.submit` 是受信任的较低级接口，不运行记忆包的审核与业务校验；产品代码应使用 `memoryPack` 方法。底层 `governance`、文件系统同样只供内部服务使用。

**技术契约（兼容说明）**：`engram.memory` 与 `MEMORY_PACK_METHODS` 的公开表保持稳定；`assessGate` 目前是每个实例上的只读 own property，属于 `frozen-period transition shape`，原型与根导出不增加该方法，契约滞后（Contract lag）在功能开关与接口层面保持兼容，后续契约版本化时再迁移为正式端口。

## 开关与依赖

默认全开、均依赖 `memory.pack`：`memory.pack`、`memory.capture`、`memory.review`、`memory.lifecycle`、`memory.evidence`、`memory.feedback`。关闭写开关会在任何写入前抛出 `MEMORY_FEATURE_DISABLED`。

只依赖仓库内的内核、契约与系统服务；数据保存在配置的本地 `dataRoot`。本包不负责自动提取、规则认领、技能执行或界面展示。

## 技术契约

- 类型：`memory.fact@1`，字段 `text`（必填，1–4000 码点）、`title`、`theme`、`tags`、`scope`、`kind: 'fact' | 'preference'`、`confidence`、`environment`、`validFrom`、`validUntil`；`additionalProperties: false`。
- 服务：`memoryPack`，主开关 `memory.pack`，写操作要求 `expectedRevision` 与对应内建开关。
- 校验失败、审核缺失、状态非法、类型不符与版本冲突均以 `MemoryPackError` 或底层网关的具名错误返回，永不静默降级为成功。
