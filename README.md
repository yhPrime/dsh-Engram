<div align="center">

# 忆痕 Engram · v5

</div>

DSH 的一个本地记忆、经验与技能插件。当前活动线按已确认的 **忆痕重构总图 v5** 重建，不再沿用 0.61.1 的目录和代码。

## 现在的状态

- 架构与边界：[docs/architecture/blueprint-v5.md](docs/architecture/blueprint-v5.md)（文字唯一源）。
- 当前阶段：旧活动工作树已清场，`engram-kernel` K0 自持内核已完成并通过 **124/124** 测试（初验 24 + 多代理对抗复验；待评审；未安装）。
- 内核说明：[packages/engram-kernel/README.md](packages/engram-kernel/README.md)；验收：[初验](docs/operations/k0-acceptance.md) · [深度验收](docs/operations/k0-deep-acceptance.md)。
- 包目录约定：`packages/engram-kernel`（当前唯一内核实现）；`contracts`、`adapters`、`system`、`packs`、`ui` 是后续里程碑，不在 K0 里造空壳。
- 旧 0.61.1 的实现、计划、工具与证据不留在活动树，固定在 tag `archive/pre-v5-0.61.1`；回读见 [docs/decisions/0000-reset-and-archive.md](docs/decisions/0000-reset-and-archive.md)。

## 核心理念

自持 `engram-kernel`，只有 Server Adapter 与 Client Adapter 接触 DSH；系统插件、领域包、UI 功能插件、未来包都按契约和能力槽拼装。记忆、经验、技能共享一张 GAM 图，写入走 `write-gate`，模型入口走 `disclosure-gate`，披露只有 T0–T3 四档。

## 边界

当前没有安装、发布、推送或切换真实 profile/数据；这些动作需要另行授权。工作区清理和回滚见 [docs/operations/cleanup-ledger.md](docs/operations/cleanup-ledger.md)。

