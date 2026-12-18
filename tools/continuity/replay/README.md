# 连续性回放基线（M0）

这里只做**隔离取证与回归基线**，不改变任何生产召回行为。目标会话在仓库里只以脱敏短夹具存在（`session-1802…`）；真实会话日志、usage、`.exp` 和桌面 profile 均不在此目录。标准回放与测试**只读仓库夹具及其临时副本**，不访问真实库、不联网、不启动插件。

## 文件

- `replay-core.mjs`：回放核心。`createIsolatedCopy(sourceDir)` 在系统临时目录建可丢弃副本（只复制 manifest/类型注册/`library`/`gam/graph`/`gam/pages`）；`replayTurn` / `replayConversation` 用冻结的 `turn.at`、当前 `ENGINE_CONFIG_DEFAULTS` 依次调用现行被动召回只读函数（候选 → 记忆选择 → 经验渲染），并返回与 usage 可对账的读数；`diagnosticReplay` 仅用于诊断候选，不是基线口径。
- `extract-fixture.mjs`：仅在人工重新取证时使用的来源脚本，不被测试/回放调用，也没有任何隐式真实库默认路径。把本地会话日志的真人 turn、被动召回注入/usage 首条观测、工具与 Token 计数、runtime-context 的稀疏 Timeline 状态转成 `session-baseline.json`；从显式传入库的**临时副本**按精确集合裁剪出 `mini-exp`（52 条经验记录、28 个图节点、10 条边），图用公开写入 API 重建哈希链并 `verify()`。来源路径只读，脚本不写来源 `.exp`/日志/profile。
- `kernel/tests/continuity-replay-baseline.test.mjs`：可重复测试，共 7 项；自带全部断言，只读仓库夹具与自身临时副本。
- `kernel/tests/fixtures/continuity/replay/session-baseline.json`：脱敏观测快照（不含原始 session UUID、用户路径、RPC ID、latency/query 原始行）。第一条真人请求全文保留用于回放；第二、三条只保留短请求与其 `extraTexts`。
- `kernel/tests/fixtures/continuity/replay/mini-exp/`：可独立读写的 Engram 数据目录，含 52 条经验与重建图；不依赖本机真实库。

## 运行基线测试

在仓库根目录执行（已登记在 `tools/test-suites.json` 的 `current.kernel`）：

```powershell
node --test kernel/tests/continuity-replay-baseline.test.mjs
# 或经统一 runner 校验登记，或只跑本文件所在 area：
node tools/run-tests.mjs --check
node tools/run-tests.mjs --area kernel
```

断言覆盖：三 turn 的变体数/分数/选中 ID/字符数/拒绝总数、与历史 usage 首条观测逐字段一致、两条实际注入正文的 SHA-256 逐字一致、图哈希链通过、夹具脱敏扫描、1102 个事件观测、工具与 Token 汇总，以及 `createIsolatedCopy` 临时副本重放两次结果完全一致且源夹具哈希不变。

## 重新生成夹具（仅在需要从只读观测重取证时）

**常规测试不需要本节。** 只有需要从只读观测重新取证时才运行；`--session-id`、`--sessions-root`、`--exp-source`、`--usage-file` 都必填，脚本不含真实库默认路径。来源库只交给 `createIsolatedCopy` 读临时副本，不写来源库。分配任务的目标会话 ID 为 `session-1802…`（完整 ID 见 lead 的只读任务说明；不写进夹具）。

```powershell
node tools/continuity/replay/extract-fixture.mjs `
  --session-id <assigned-observed-session-id> `
  --sessions-root <local-readonly-sessions-root> `
  --exp-source <local-readonly-exp-root> `
  --usage-file <local-readonly-rotated-usage.jsonl.1>
```

可选 `--out <target-fixture-dir>`；默认写回本目录对应的仓库夹具位置。脚本只替换 `<out>/mini-exp` 与 `<out>/session-baseline.json`，不删 `README.md`。重新生成时 store manifest 的 `updated_at` 可能变化，但重放读数与三 turn 对账应一致；失败会以非零退出并打印差异。不要对来源库目录执行任何写命令。

## 夹具为什么够用

- 被动经验召回对每个经验独立打分；旧基线三 turn 的所有 query 变体 top-16 邻居并集为 52 条（源库 466 条、可见 450 条），保留这 52 条即可精确保留分数、Â 排序与渲染文本。
- 图只保留三 turn 检索到的主题/候选节点（28 个）及其 path 边（10 条）；节点原始 `updatedAt` 与插边时间保留，`verify()` 全链通过。三 turn 的注入正文与 usage 读数均已对账一致。
- 脱敏：经验记录去掉 `sessionId`、`cwd`；图属性去掉 `jobKey` 等不透明元数据，`sessionId`/`pageId` 换成 `session-fixture`/`page-fixture`（保留“非空”行为契约，记忆卡才能被识别）；`experienceId` 保留为不透明分类 ID。夹具不含 `gam/pages`，记忆摘要来自节点文本，两份实际注入正文哈希与原始一致。

## 口径与限制

- 这是被动召回注入的旧链路基线，不是完整模型行为回放；不重放模型生成、其他 hook 或工具执行。
- 配置固定为 `ENGINE_CONFIG_DEFAULTS`，时间固定在每 turn 的观测时刻；生产默认配置或排序逻辑若变化，测试红是预期的回归信号。
- 更多实际数字、缺口和建议见 `docs/过程/M0-回放基线与夹具-2026-12-18.md`。
