# K7c 实施计划：写命令 API（K7 收口第一步）

- 日期：2026-12-23；状态：已执行（command-api 完成；验收见 `docs/operations/k7c-command-api-acceptance.md`）。起点 v5/main `973fac7`，683/683；最终 703/703。K7d 面板/本地 UI 仍待办。
- 范围：新增独立 `command-api`，UI 的写操作与只读 view-api 分离；其他工作面的 DOM 面板、本地 UI 外壳留 K7d。

## 1. 契约与服务

- 新包 `packages/system/command-api`（engram-command-api 0.1.0-k7.0），契约 `engram.command.api`，2 方法 `listActions, execute`。`K7_CONTRACTS` 增补 COMMAND_API_CONTRACT；contracts 导出/包边界/workspace 同步。
- `execute(action,input)`：action 必须精确存在；input plain 快照一次。返回领域包结果原样（不吞错误）；未知/缺失字段/非法 action→CommandApiError `COMMAND_UNKNOWN`/`COMMAND_INVALID`；`COMMAND_FEATURE_DISABLED`（已注册的 ui.shell 或对应 UI workbench 开关关闭）。
- 动作：memory.promote/reject/retire；experience.verify/activate/retire；skill.activate/deprecate/retire/restore/revise；controls.setEnabled/clearOverride。前三个组映射 ui.inbox / ui.skill-manager / ui.controls，master ui.shell 同检；若 UI 开关未注册（纯域测试）不拦，但默认装配有 ui-shell。
- listActions() 返回冻结描述的副本：action/title/group/uiSwitch/required[]；11 个领域动作只检查 required 字段存在，不重写领域包校验（reviewer/expectedRevision 等由包/网关自行拒绝）。controls 动作外壳校验 id/enabled 类型并拒绝多余字段（COMMAND_INVALID），未知 switch id 仍透传 SWITCH_UNKNOWN。
- 所有写操作通过现有 memoryPack/experiencePack/skillPack 业务方法（write-gate/schema/review/governance/开关校验）；command-api 不直接访问 SQLite 或 GAM；开关写用 featureSwitchHub.setEnabled/clearOverride，返回刷新后的 descriptor。
- 控制台动作须注意 'ui.shell' 关闭可能导致 controls 自己也被 master 拦；提供可经已有方法重新开启吗？若 ui.shell 关，所有 UI view 都停；command-api 直接调 controls.setEnabled 会按 master gate 禁止 → 需要保留外部/管理员通道：由于控制台是 UI 内恢复开关的窗口，master 关闭后无法通过 UI command 重开。K7d UI 需能通过 host/显式管理入口或直接 hub 方法恢复；本切片文档注明 master off 时 UI command 一律拒。

## 2. 验收

- 正常：每组各动作 delegate 到真实 pack/hub；状态/review/evidence 前置错误原样（如 exp.verify 无 evidence→EXPERIENCE_EVIDENCE_REQUIRED）；reviewer 必填；controls.setEnabled 真改 hub/clearOverride。
- 边界：未知 action/原型名、非 plain input、缺失 required、getter 首读、input 不改原对象、未知字段交给 pack 校验、UI 开关 off 拒且不调用 pack、master off、未注册 UI 开关不拦。
- 独立对抗/红队、真实 npm pack、workspace、contracts/K7_CONTRACTS（3 项）、全量。
