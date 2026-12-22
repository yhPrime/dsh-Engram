# K8c-1 实施计划：dsh-engram 默认总装壳

- 日期：2026-12-23；状态：已执行（K8c-1 默认总装壳完成；验收见 `docs/operations/k8c1-dsh-engram-shell-acceptance.md`）。起点 v5/main `2f0417e`，775/775；最终 793/793。K8c-2 真实 DSH 接线仍待办。
- 范围：新增 `packages/adapters/dsh-engram`，只做默认启动/释放与 dataRoot 注入的宿主无关总装；真实 DSH manifest/client.js/hooks/tools/routes 与官方 skill opt-in patch 留 K8c-2。

## 1. 设计

- 导出 `createEngramRuntime({dataRoot, sleepConfig?, disclosureConfig?, embeddingConfig?})`；dataRoot 必填字符串（不默认碰真实 ~/.dsh），失败抛 `EngramShellError` `SHELL_INVALID_CONFIG`。
- 顺序装配：sqlite-store→content-fs(dataRoot)→schema-registry→gam-graph→write-gate→governance→feature-switch-hub→三个默认 pack(memory/experience/skill)→embedding-local→index-engine→disclosure-gate→sleep-runtime→view-api→ui-shell→command-api→server-adapter→client-adapter。全部 await whenReady；任一失败则 dispose kernel 后抛原错。
- 返回 `{kernel, services, dispose()}`；services 从 kernel.ctx.get 取现有 19 个服务（sqliteStore/contentFs/schemaRegistry/gamGraph/writeGate/governance/featureSwitches/memoryPack/experiencePack/skillPack/embeddingLocal/indexEngine/disclosureGate/sleepRuntime/viewApi/uiShell/commandApi/serverAdapter/clientAdapter）。不暴露宿主 ctx。dispose 幂等安全？由 kernel 负责，壳仅转发。
- 不写真实 profile、不做 DSH import、不启动 timer、不接 session source；sleep 只装已有 stub 入口可注入。

## 2. 验收

- 新临时 dataRoot 真实 boot 全栈成功；19 服务可用；T0零注入、贡献6个、serverAdapter/clientAdapter 存在；dispose 后内核清理并可删除 temp。
- 缺/空/非字符串 dataRoot→SHELL_INVALID_CONFIG 且不创建内核/不写盘；任一插件失败会 dispose 不泄漏；sleepConfig 注入 source/extractor；输入不 mutate；不触碰实际 data。
- 契约/导出/workspace/pack 边界、README/plan、对抗+红队；全量 775→新计数。
