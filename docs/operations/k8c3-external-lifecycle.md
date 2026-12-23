# K8c-3 外部技能生命周期：持久 overlay、显式切回与 fork 草稿

- 实现提交 `7cb564d`，追加配置禁用优先断言后 HEAD `6ad66b1`；全仓 **822/822** 通过（`node --test "packages/**/*.test.js"`）；工作树仅用户未跟踪 `docs/API key/`。
- 本切片在适配器新增 `packages/adapters/dsh-engram/external-skill-manager.js`；外部源文件只读，不写入、不删除、不改名。

## 持久状态

- `<dataRoot>/external-skill-state.json` 保持 `v:1` 兼容，字段为 `{v:1,digests,ignored,disabled}`；缺失 `ignored/disabled` 的旧文件读为空列表。写盘用同目录 temp + rename，失败返回错误码不静默丢失。
- digest baseline、ignored、disabled 同一文件；`external.acceptChanges` 只重置 digest baseline，不清 ignored/disabled。
- 禁用集合 = 配置 `disabledExternalSkills` ∪ 持久 `disabled`；`external.enable` 只移除持久项，因此不能绕开配置禁用（覆盖层只能收紧，不能放开）。
- 状态优先级：invalid 保持诊断；disabled（配置或持久）优先于 changed；ignored 覆盖非 invalid 条目并退出索引与 provider；只有 active/effective 才进入 DSH provider。同级同名仍由既有 shadow 分类标记 loser 不生效。

## 命令与 UI

- 适配器 command 路由（需已认证 webServer 路由）支持：`external.ignore` / `external.restore`、`external.disable` / `external.enable`、`external.acceptChanges`、`external.fork`；输入仅允许 `id`（acceptChanges 无字段），多余或缺失字段返回 `EXTERNAL_SKILL_INVALID`，未知 id 返回 `EXTERNAL_SKILL_NOT_FOUND`。
- 外部命令与原生 CommandApi 同等受 `ui.shell` / `ui.skill-manager` 开关后端强制：关闭返回 409 `COMMAND_FEATURE_DISABLED`，测试验证关闭时状态不变。
- HTTP 映射：400 invalid/unknown，404 not found，409 not-active/changed/feature-disabled/state-unavailable，503 runtime unavailable。
- `external.fork` 仅 active/effective 可调用；再次核对源 digest 与解析后，只把主 SKILL.md 的元数据+正文转成自管 `skillPack.draft`（draft 状态，需另行 skill.activate 审核），不复制脚本/资源、不改源；源已改变返回 `EXTERNAL_SKILL_CHANGED`。
- skill-manager 前端新增外部操作区：disabled 显示 Enable/Ignore，active 显示 Disable/Ignore/Fork draft，changed 显示 Accept changes，ignored 显示 Restore。client-shell 测试验证状态→按钮集合、点击 Enable POST `{action:"external.enable",input:{id}}` 并重取 View。
- 自管技能的 trash/回收站语义仍由既有 SkillPack retire/restore（`skill.retire`/`skill.restore`，旧版本可 history 查）承担；外部不搬移源文件，以 ignored overlay 移出索引，可 restore。

## 验证与未验

- 定向 17 项通过（external manager、host-wiring、client-shell、k8c1 包边界）；全仓 822/822。
- 覆盖：跨调用持久 ignore/restore、disable/enable、配置禁用不可被 enable 放开、acceptChanges 不清 overlay、fork 不改源且生成自管 draft、非法输入无状态变更、HTTP 错误码与持久 View、UI 按钮/POST、包 files/test 清单与 tarball allowlist。
- 未验：本切片尚未 reload 真实 profile（见后续安装记录）；未在真实 Edge Web UI 点击新外部按钮；无 externalSkillRoots 的真实 profile 不会展示外部条目。
- 仍未做：外部技能接入 Engram disclosure T2/T3（显式按 ref 读分节/资源）、`/name` 全来源、shadowed 的显式切回策略、引擎内 changed 自动重建索引语义（当前 changed 需显式 acceptChanges）。
