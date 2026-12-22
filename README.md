<div align="center">

# 忆痕 Engram · v5

</div>

DSH 的一个本地记忆、经验与技能插件。当前活动线按已确认的 **忆痕重构总图 v5** 重建，不再沿用 0.61.1 的目录和代码。

## 现在的状态

- 架构与边界：[docs/architecture/blueprint-v5.md](docs/architecture/blueprint-v5.md)（文字唯一源）。
- 当前阶段：K0–K7 已完成；**K8a/K8b 适配器核心 + K8c-1 dsh-engram 默认总装壳完成**（19 服务真实 boot、T0 零注入、dispose/失败回滚），全仓 **793/793** 测试通过（待评审；未安装）。K8c-2 真实 DSH 接线/manifest/client 是下一步。
- 入口：内核 [README](packages/engram-kernel/README.md) · [K0 深验](docs/operations/k0-deep-acceptance.md) · [K1 验收](docs/operations/k1-acceptance.md) · [K2 验收](docs/operations/k2-acceptance.md) · [K3 验收](docs/operations/k3-acceptance.md) · [K4a 验收](docs/operations/k4a-memory-acceptance.md) · [K4b 验收](docs/operations/k4b-experience-acceptance.md) · [K4c 验收](docs/operations/k4c-skill-acceptance.md) · [K5a 验收](docs/operations/k5a-retrieval-acceptance.md) · [K5b 验收](docs/operations/k5b-disclosure-acceptance.md) · [K6 验收](docs/operations/k6-sleep-acceptance.md) · [K7a 验收](docs/operations/k7a-view-api-ui-shell-acceptance.md) · [K7b 验收](docs/operations/k7b-star-map-renderer-acceptance.md) · [K7c 验收](docs/operations/k7c-command-api-acceptance.md) · [K7d 验收](docs/operations/k7d-ui-panels-acceptance.md) · [K8a 验收](docs/operations/k8a-server-adapter-acceptance.md) · [K8b 验收](docs/operations/k8b-client-adapter-acceptance.md) · [K8c-1 验收](docs/operations/k8c1-dsh-engram-shell-acceptance.md) · [K8a skill P0 预检](docs/operations/k8a-skill-consumer-precheck.md)。
- 包结构：`packages/engram-kernel`、`packages/contracts`、系统插件（sqlite-store、content-fs、schema-registry、gam-graph、write-gate、feature-switch-hub、governance、embedding-local、index-engine、disclosure-gate、sleep-runtime、view-api；ui-shell）与默认领域包 `packages/packs/memory`、`packages/packs/experience`、`packages/packs/skill`；adapters 与剩余 UI 是后续里程碑。
- 旧 0.61.1 的实现、计划、工具与证据不留在活动树，固定在 tag `archive/pre-v5-0.61.1`；回读见 [docs/decisions/0000-reset-and-archive.md](docs/decisions/0000-reset-and-archive.md)。

## 核心理念

自持 `engram-kernel`，只有 Server Adapter 与 Client Adapter 接触 DSH；系统插件、领域包、UI 功能插件、未来包都按契约和能力槽拼装。记忆、经验、技能共享一张 GAM 图，写入走 `write-gate`，模型入口走 `disclosure-gate`，披露只有 T0–T3 四档。

## 边界

当前没有安装、发布、推送或切换真实 profile/数据；这些动作需要另行授权。工作区清理和回滚见 [docs/operations/cleanup-ledger.md](docs/operations/cleanup-ledger.md)。