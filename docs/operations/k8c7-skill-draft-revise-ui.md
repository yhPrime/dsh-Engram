# K8c-7 Skills 新建草案、模板与修订表单

- 实现提交 `7a8534a`（CommandApi `skill.draft`）与 `449850f`（适配器客户端表单）；测试提交 `4797914`；全仓 **833/833** 通过（`node --test "packages/**/*.test.js"`），CommandApi 定向 20/20、client-shell 定向 7/7；工作树仅保留用户未跟踪的 `docs/API key/`。
- 目标：补齐蓝图 §7 的自管技能“增/改”入口；此前 Skills 面板的 `revise` 按钮只发送 `nodeId/expectedRevision`，服务端必然因缺少新版本内容而拒绝。

## 新建与模板

- `CommandApi` 新增 `skill.draft`，描述符 `required: [name, description, body]`，可选 `whenToUse/tags/disableModelInvocation/userInvocable` 等由 `SkillPack.draft` 原样校验；构造函数要求 `skillPack.draft`。与其他 UI 命令相同，先过 `ui.shell` 与 `ui.skill-manager`，控制命令仍严格校验字段，其余交给领域包；不写数据库、不绕过功能开关。
- Skills 面板新增 New skill draft 表单：name、description、whenToUse、tags（逗号分隔）、body；必填内容为空时 Create draft 禁用。提交成功清空表单并重载 View，新草案出现在列表，需再经 reviewer-gated `skill.activate` 才生效。
- Fill template 只在浏览器端预填一份可编辑的技能示例（My workflow / ## Purpose / ## Steps），不调用后台也不创建节点；模板是便于新建的起点，不是额外领域规则。

## 修订

- active/deprecated 技能不再直接发送不完整 `skill.revise`。点击 revise 打开条目内编辑器，预填当前 name/description/tags，正文必须重新输入完整替换内容；未满足三项必填时 Save revision 禁用。
- Save revision 发送 `{nodeId, expectedRevision, name, description, body, tags?}`；成功清空编辑器并重载 View（状态由 SkillPack 转回 draft，旧版本与治理审计仍由领域包维护），失败保留输入以修正；Cancel 仅关闭编辑器，不写任何数据。

## 验证与剩余

- 测试更新：CommandApi 真实栈用 `skill.draft` 创建后走完整生命周期；对抗矩阵从 13 扩到 14（新增必需字段、开关门禁、委托、包边界与真实 npm pack 烟测），README 契约同步。client-shell 新增两例覆盖修订表单、草案模板、类型化 POST 与成功清理。
- 仍未做：真实 Edge 点击这两张表单与真实浏览器布局验收；Skills JSON 导入与睡后新技能草案未单独做 UI；theme/locale、experience 证据/结果录入表单仍是 K9 前缺口。
