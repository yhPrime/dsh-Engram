# K8c-4 外部技能的 T2/T3 披露接线

- 实现提交 `8bc85aa`，测试提交 `8ea6558`（HEAD）；全仓 **828/828** 通过（`node --test "packages/**/*.test.js"`）；工作树仅保留用户未跟踪的 `docs/API key/`。
- 本切片把已有的外部只读扫描接入 Engram disclosure gate 的签名引用路径；不复制、不写入外部源文件，T0 不新增任何外部内容或引用。

## 实现与边界

- `host-plugin-core.js` 导出 `createExternalDisclosurePort`，仅在显式配置非空 `externalSkillRoots` 时通过 `disclosureConfig.externalSkills` 注入；状态每次由 `externalStateFor` 现扫并套用持久 overlay/digest baseline，读取只回传条目 `sourcePath` 的 UTF-8 文本。未配置外部根时 gate 保持原图节点路径。
- `disclosure-gate` 构造器新增可选 `externalSkills = {state, read}`；插件入口透传。外部引用为短时 HMAC token，payload 绑定 `{id, digest, alias}`，与图节点引用相互独立；外部引用传给 feedback 等只接受图节点的路径会被拒绝。
- `find` 只在原有图索引结果之外追加状态 active 且 effective、未设 `disable-model-invocation`、具稳定 alias 的外部条目；按 query token 命中 name/description/whenToUse/tags/alias 评分排序，受 limit 限制。命中只返回 T2 元数据与 ref，不含正文；文件在验证中已不可信时不发 ref。
- `open` 对外部 ref 重验 gate 开关、skill.pack、当前索引状态、digest/alias、来源内容 SHA-256（若条目有 size 也核对）。返回 T2：来源、id、alias、name、description、分节 id/title/required 清单，resources 为空（当前只索引主 SKILL.md，绝不自动读取或执行脚本/参考）。
- `read` 对外部 ref 仅允许 `full:true`、`sections`、`file:"SKILL.md"` 三者之一。`full` 返回主文档去 frontmatter 正文；`sections` 返回选中章节并强制并入所有 required 章节；H2 默认 required，只有带 `<!-- engram:optional -->` 标注的章节可省略。整次读取超过 T3 预算返回 `DISCLOSURE_BUDGET_EXCEEDED`，不截断。
- 外部 ref 的失败语义：文件已变或当前条目 digest/alias 与签发 ref 不一致、成员读取失败/摘要不匹配返回 `DISCLOSURE_CONTENT_CHANGED`（details.changed=true）；被 disabled/ignored/shadowed/移除、skill.pack 关闭或外部索引不可用返回 `DISCLOSURE_REF_REVOKED`；无外部端口时旧外部 token 路径也拒绝。失败不返回正文。changed 条目需显式 `external.acceptChanges` 重建摘要基线，期间 find 不展示、provider 不列出。

## 验证

- 新增 `packages/system/disclosure-gate/test/disclosure-gate-external.test.js` 5 项：T0 无外部注入；显式 find/open 仅 T2 且不发 stale ref；状态/digest 变更或撤销的失败码；full/sections/required/SKILL.md 约束；T3 预算整次拒绝而 T2 仍可开。
- `packages/adapters/dsh-engram/test/host-wiring.test.js` 新增真实 `createHostPlugin` + 真实 runtime 接线用例：实际 `engram_find/open/read` 工具走外部端口，读到 T2/T3；源文件追加后 find 不再列出，旧 ref 的 open/read 都返回 `DISCLOSURE_CONTENT_CHANGED`。
- 执行：新增外部测试 5/5，host-wiring 4/4，全仓 828/828；`git diff --check` 通过。

## 仍未验 / 未做

- 本切片没有在隔离真实 DSH headless/Web 会话里配置外部根做端到端读取；证据为真实 adapter/runtime 的进程内接线测试，不冒充真实宿主 E2E。
- 仍未做：`/name` 全来源执行、shadowed 显式切回、外部 changed 自动重建（目前显式 acceptChanges）、真实 Edge 点击外部按钮、真实 desktop 自动 sleep 候选/Inbox 复验、完整主题/语言与 experience/skill/revise 表单、K9 全系统最终验收与清理交接。
