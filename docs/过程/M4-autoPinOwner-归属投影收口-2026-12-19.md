# M4 autoPinOwner 归属投影收口验证（2026-12-19）

树：`tree-976c0cf381ebfa0c`；任务：`m4-autopin-owner`（lead `m02943`）。范围仅限本人 M4 源码、自有测试及本短报告；未改 `kernel/continuity/plugin-runtime.js`、schema 或真实库，未 git 提交，未安装、推送或重启。

## 结论

通过本轮真实 runtime E2E：`createContinuityPluginRuntime` 返回的固定本地 principal（`local-desktop-user`）服务能看见、纠正并显式解除指定用户的私有模型自动保护记忆；模型参数携带 `autoPinOwnerUserId`、`ownerUserId`、`authority`、`metadata` 时整次提名被拒，不产生 memory/pin，也不把 owner 写入审计；固定服务冒用其他 `userId` 被拒，另一 principal 的独立可信适配器在同一条单写者 M4 上读不到、改不到、释放不了该记忆。

## 本轮新增测试

- `kernel/tests/m4-autopin-owner-runtime.test.mjs`：新增一条 `M4-AUTOPIN-RUNTIME-01`，真实 `createContinuityPluginRuntime` / `openEngramRuntime` / SQLite 写者，先用注册的 `agent/pre-step` 产生已落盘用户事件并确认 canonical workspace `c:/Work/M4OwnerRuntime`；再由 runtime 的 `getNominationService()` 执行模型提名，经 `getM4Dependencies().memoryService/readService` 与同一 `runtime.m4` 断言。未使用模型/网络。
- 断言链：`auto_pinned`；原始 memory 仍是 `authority=model_recorded`、`origin=model_inferred`、`createdBy=model:<callId>`，无 `verified/userConfirmed`；唯一 pin 是 `model_auto/model_nominate/model:<callId>`；`metadata.autoPinOwner` 与 `memory.auto_pin` 审计都是 `{version:1,userId:'local-desktop-user',ref:'user:local-desktop-user',source:'trusted_runtime_auto_pin_owner_v1'}`。视图的 `createdBy` 仍如实为模型，所有者只是可信可见性投影，不是用户确认。
- 伪造提名被拒后：memory id 列表、全部 pin id 列表不变，新 candidate `outcome=rejected`，拒绝审计 actor 为 `model:<callId>` 且 `detail.autoPinOwner` 不存在。直接携带伪造 `userId:'bob'` 调用 runtime 服务 `get/list/update/releasePin` 全部 `M4_MEMORY_FORBIDDEN`；该 runtime 的独立 Bob 可信适配器 `get=null`、`list` 不包含、`update/releasePin` 均 `M4_MEMORY_NOT_FOUND`，随后 owner 视图仍为 revision 1/原正文/仍 pinned，pin 仍唯一 active。
- owner 成功纠正为 revision 2：`authority=user`、`origin=user_manual`、`createdBy=user:local-desktop-user`，pin 保留且 pinId 不变、`pinClass=model_auto`，owner metadata 继承；随后显式 `confirm:true` 解除：revision 2、仍可见、pin 同一行 `active=false`、`releaseVia=user_unpin_confirm`、`releasedBy=user:local-desktop-user`、`pinClass=model_auto`。此测试只证明显式解除，不声称解除即隐藏或删除；隐藏/召回排除由已有 M4-MEMSVC-10 验。
- 文件 SHA-256（大写）：`A252D425E6B98EEBE4C3394973F0834A01C0ED03387DAB736E97325C8268EB4C`。

## 生产实现落点（本轮核对其哈希与任务前一致，未漂移）

- `kernel/m4/memory-service.js:148-168`：`trustedAutoPinOwnerMatches` 只允许未改写的 `model_recorded/model_inferred/model:<call>` 且 metadata 恰含四键、版本/来源/principal/ref 全部一致；`isOwnedByUser` 用该投影或真实用户 authored 版本归属。`kernel/m4/memory-service.js:23-25` 定义内部来源常量。SHA-256 `83BE66627F57705330248528E802347D9B98FD078D806C62187821CBB5248519`。
- `kernel/m4/nominate-service.js:51-61,135-136,187`：仅 factory 的可信配置 `autoPinOwnerUserId` 经规范化后作为独立顶层字段传后端，绝不从 rawArgs/hostContext 取值。SHA-256 `137F69CFD13A7371DFB4161B9DE78DFA0411FD40BCC179181C687E1916852A99`。
- `kernel/persistence/m4-repository.js:23-30,151-153,187-189`：后端仅接受规范裸 principal 的独立顶层字段；只有通过全部门禁、`mode=on`、kind 获准且 scope 为 `user` 的真 auto pin 才写 owner metadata 与审计投影。拒绝、shadow、rule、重复、限流、未 pin 均不获得 owner；不从 `rawArgs/validation.normalized` 推导归属。SHA-256 `8B12F9E7EE78D39C122DCD7997B7EAE50925EF4DEA068AC18D2FEE82E928BE08`。
- 上一轮已扩充的自有 `kernel/tests/m4-memory-service.test.mjs` 11 条仍全过；SHA-256 `6DF2FBD417327259495124EEE6D63ACEC607C7F86F33F6E1F42FA089199FA976`。四个既有文件的 `git diff --stat` 合计仍为 `+170/-4`。

## 实跑证据

PowerShell 每次先 `. 'D:\DSH-data\bin\use-d-data.ps1'`（Node v24.22.0；`os.tmpdir()` 指向 `D:\DSH-data\tmp`）。

```text
node --test kernel/tests/m4-autopin-owner-runtime.test.mjs kernel/tests/m4-memory-service.test.mjs kernel/tests/m4-nomination.test.mjs kernel/tests/m4-user-memory-store.test.mjs
```

退出码 0：`tests 31 / pass 31 / fail 0`，`duration_ms 12080.578`。其中 runtime E2E 1、memory-service 11（M4-MEMSVC-01..11）、nomination 14（M4-NOM-01..14）、真实后端 USERMEM 5（USERMEM-01..05）。

测试后 `D:\DSH-data\tmp` 中 `engram-m4-autopin-runtime-*`、`dsh-engram-m4-memsvc-*` 残留为 0；测试注册的 `after` 先关 runtime 再删隔离根。没有后台任务或临时探针脚本。

## 边界与环境观察

- 生产接线仍是 lead 已落盘的固定本地 console principal；本任务只补 E2E 证明，没有新增通用认证、HTTP/UI 接线或用户切换能力。范围仍仅普通 memory 的非 rule 私有 `user` scope；共享 workspace/project 不写 owner；规则仅 pending；不自动完成、不写 verified。
- 未运行真实 DSH 进程、真实 `.exp`/用户 profile、模型调用、安装或重启；不等同整仓回归或最终验收。
- 追加跑了四条邻近套件：`node --test kernel/tests/m4-visible-recall.test.mjs kernel/tests/m4-runtime-visible-recall.test.mjs kernel/tests/m4-lifecycle-sqlite.test.mjs kernel/tests/m4-accept-state-and-http.test.mjs`，结果 13 通过 / 1 失败（14 总）。失败是 `M4-LIFE-SQL-01` 第一次 `l0.putPage` 的 `EISDIR ... fs.linkSync(tmp, full)`，与 owner 改动无调用链关系；隔离重跑也同处失败。原因是本轮指定的 `D:\DSH-data\tmp` 位于 **exFAT** 卷：最小独立探针仅 `fs.linkSync` 两新文件也返回 `EISDIR`，探针根已清理；`kernel/persistence/l0-store.js:121-130` 当前回退清单没有 `EISDIR`。因此这次 13/14 不作为本任务的通过声明；其余 13 条（可见召回、runtime 召回组合、lifecycle 幂等、state/HTTP 四条）均通过。
