# v5 就绪度审计（round 55）

- HEAD 4bfd28e（写本文档前）；全仓 811/811。
- 工作树除用户未跟踪 docs/API key 外 clean。

## 已有关键能力（按真实层级）

- Core: K0-K7 测试覆盖，全仓基线；真实独立 dataRoot 19-service boot 已验。
- DSH host: 5 tools + pre-step 注册；真实隔离 headless T0/T1 + engram_find/engram_read + 正文；provider 真实 ctx.skills list/get；缓存失效+稳定 alias；P0 consumer disable 隔离。
- Viewer: Web client module discovery（包根行修复）；无头 Edge 渲染 sidebar；CDP 点击六工作台；View HTTP 带 auth 返回真实 JSON；Controls 开关 UI 与真实 Inbox promote。
- Command: POST /engram-api/command auth required；真实 401/405/400/200；Inbox/Skills 动态 buttons with reviewer gating；memory.promote 真机通过。
- External skill: read-only scanner (nested directories/flat, strict frontmatter, symlink skip), alias/overlay/changed/missing pure classification, skill-manager View external field；真实隔离 Web external disabled overlay 生效。
- Session source: 仅 createDshSessionCompletionSource 纯模块；未接 runtime，无 extractor。

## 仍失败 complete 的主要缺口

1. §7 external persistence/overlay store, conflict shadow, trash/fork, changed rebuild, external read/use/T2-T3 integration, /name; scanner is transient only.
2. §8 own /name and full provider replacement not built; other built-in skill providers remain.
3. Sleep auto: no default extractor, no source wiring/auto trigger; source slice unused by default.
4. UI: mostly raw JSON; only controls switches and Inbox/Skills action buttons partial; theme/locale not verified, skill/experience writes/revise forms not fully exercised.
5. Bundle lifecycle not tested via DSH installer; only isolated profile bundle list + junction + patch.
6. K9 full-system acceptance and final cleanup/handoff not complete.

## 结论

- 不能 complete。目标保持 active。下一步优先：默认 extractor + session source 接入，或 §7 持久 overlay/changed 检索耦合。
