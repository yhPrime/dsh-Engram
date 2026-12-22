# K7c 验收记录：command-api 写命令（K7 收口第二步）

- 日期：2026-12-23。起点 `973fac7`（K7b 完成，683/683）；计划 `07ea102`；基线 `9caa0ee`；收紧修复 `2d40407`；对抗/边界 `6e7b81e`；本文档随后提交。
- 状态：**K7c 完成；v5-ui 仍 pending**。剩余 K7d：知识树/沉淀台/技能管理/运行轨迹/控制台 DOM 面板、本地 UI 外壳与贡献接线。

## 1. 交付

- 新包 `packages/system/command-api`（0.1.0-k7.0）：服务 `commandApi`，契约 `engram.command.api`（2 方法 `listActions, execute`），`K7_CONTRACTS` 增至 3 项（view-api、ui-shell、command-api）。
- 13 个 UI 写动作：memory.promote/reject/retire；experience.verify/activate/retire；skill.activate/deprecate/retire/restore/revise；controls.setEnabled/clearOverride。`listActions()` 给 `{action,title,group,uiSwitch,required}` 冻结描述副本。
- `execute(action,input)` 只透传现有 memoryPack/experiencePack/skillPack 方法；不直接读写 SQLite/GAM，不重实现 review/evidence/lifecycle 规则。领域错误 name/code/details 原样传播。成功命令不额外写 command audit；与直接 pack 调用产生的行完全一致。
- UI 开关：先按 actionMap 解析（原型名/未知/非字符串→COMMAND_UNKNOWN），再检查已注册的 `ui.shell` 与该组 `ui.inbox/ui.skill-manager/ui.controls`，再校验 input；关闭→COMMAND_FEATURE_DISABLED（details.action/switchId），不读 input、不调用 pack。未注册 UI 开关则放行。master off 不能通过 UI command 重开（显式边界）。
- input plain 浅快照一次（getter 每 own enumerable 字段恰读一次）；required 必须是 own 且非 undefined；其余字段交领域包（未知字段由领域包拒）。controls 外壳严格校验：setEnabled 仅 `id`(非空 string)+`enabled`(boolean)，clearOverride 仅 `id`；类型/额外字段→COMMAND_INVALID，未知 switch id 仍 SWITCH_UNKNOWN。
- `#hasSwitch` 仅把 `SWITCH_UNKNOWN` 当“未注册”；其他 hub 故障原样抛出，不 fail-open。controls 返回 hub 刷新后的 descriptor（setEnabled/clearOverride 的返回值）。

## 2. 测试与覆盖率

- 全仓 **703/703 pass**（K7b 683 → 703，新增 20 = command-api 基础 5、对抗 10、K7c 包边界 5）。
- command-api 包内 20/20；全仓 703/703（三轮一致由对抗执行：20/20、703/703）。
- 覆盖率：`command-api.js` 98.65% 行 / 98.90% 分支 / 100% 函数；全仓 94.82% 行 / 92.66% 分支。
- 对抗覆盖：13 动作矩阵/真实成功路径/领域错误透传/事务回滚行数；required 13×字段矩阵与非 plain 矩阵；getter 单读与首读快照；UI 门控全矩阵（master 优先、组开关、未注册、disabled 0 getter/0 delegate/0 行）；controls descriptor/override/cascade/未知 id；任意 sentinel 异常保持引用；无 audit 行；contract/workspace/node_modules、真实 npm pack 6 文件、解包 import+execute、插件 apply。

## 3. 确认发现与修复/加固

- 最终源码 3519FF7E… 上 **无 [DEFECT]**；红队确认门控顺序、快照、领域错误/返回值透传、controls、contracts/workspace/pack 边界均符合契约。
- 红队观察并已加固：controls 的 id/enabled 类型校验与额外字段原先不规范 → 改外壳严格校验并同步 README/plan；`#hasSwitch` 原 catch-all 会把 hub 异常当未注册 fail-open → 只 catch SWITCH_UNKNOWN，其他异常原样抛；README 说明 controls 校验例外；“11 领域动作原样透传”口径修正。
- plan 错误码示例 EXP... 改为实际 `EXPERIENCE_EVIDENCE_REQUIRED`；测试 EOF 空行已清理，`git diff --check` 干净。

## 4. 观察与未做

- 未做（K7d）：五个工作面的实际 DOM/HTML 渲染/交互面板、本地 UI 外壳、把渲染器/贡献挂到 Client Adapter、DSH 实机 UI。command-api 已可供 K7d 面板按钮/表单调用。
- 观察：new CommandApi()/null 无参解构 TypeError（与 ViewApi 同惯例，{} / 成员缺失为 COMMAND_INVALID）；listActions 外层数组未冻结（descriptor/required 冻结且 fresh）；controls 额外字段仅检查 Object.keys，Symbol 键/不可枚举 ignored（与各 pack 的 Object.keys 口径一致）；input 浅快照；#hasSwitch 按 error.code 判断（SWITCH_UNKNOWN 任意同码异常视未注册）；非字符串 action 现在 COMMAND_UNKNOWN；master/self gate 关闭后 UI command 无恢复通道，须 host/hub。
