# K8c-6 shadowed 外部技能的显式切回

- 实现提交 `f047fd9`，测试提交 `25d9ec4`；全仓 **831/831** 通过（`node --test "packages/**/*.test.js"`）；定向 11/11；工作树仅保留用户未跟踪的 `docs/API key/`。
- 范围：当两个只读外部技能同名而被扫描器标为 `shadowed` 时，允许用户显式选择其中一项生效；不复制、不改写任何外部源文件，不改变扫描器保守的同名遮蔽判定。

## 行为与持久化

- `<dataRoot>/external-skill-state.json` 保持 `v:1`，新增可选 `preferred: string[]`；读取旧状态缺少该字段时归一化为空数组，其他已有 `digests`/`ignored`/`disabled` 记录保持兼容。
- 新增 `external.prefer {id}` 命令。只接受当前 `shadowed` 项；已经处于首选、已是有效 `active` 时返回 `changed:false`；`disabled`、`changed`、`ignored` 等非 shadowed 状态返回 `EXTERNAL_SKILL_NOT_ACTIVE`，不得借此绕过摘要变化或用户禁用。额外字段返回 `EXTERNAL_SKILL_INVALID`。
- 激活时把同一显示名（大小写不敏感、trim 后）组的旧首选移除，只保留所选项；重新扫描时被选中的项提升为 `active/effective`，原胜者转为 `shadowed`，其余同组 shadowed 项的 `shadowedBy` 同步指向新胜者。计算结果仍由同一扫描状态派生，不写回源技能目录。
- `acceptChanges` 重建摘要时保留首选；若被选源随后发生变化，该源转为 `changed`，不因曾首选而继续生效；接受变更后重新按首选归位。
- `external.prefer` 加入适配器命令目录，受既有 `ui.shell`/`ui.skill-manager` 后端门禁；Skills 面板中 `shadowed` 条目新增 `Prefer this` 按钮，POST `engram-api/command`，成功后重载 View。

## 验证

- `external-skill-manager.test.js`：跨 roots 同名组中选择第三项，断言状态与全部 `shadowedBy` 指针、持久化 `preferred`；修改首选源后变为 `changed` 且不可再 prefer，接受变更后恢复首选；拒绝未知字段；读取缺少 `preferred` 的旧状态。
- `client-shell.test.js`：Skills 面板渲染 `Prefer this` 按钮并发送 `external.prefer`。
- 未做：真实 Edge 点击该按钮与真实 DSH 宿主外部根端到端；这两项仍属于 K8c-2 的剩余验收，不将单测视作真机通过。
