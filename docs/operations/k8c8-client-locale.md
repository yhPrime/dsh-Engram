# K8c-8 Client 工作台双语本地化

- 实现提交 `d507864`，测试提交 `76e9423`；全仓 `node --test "packages/**/*.test.js"` **834/834** 通过，client-shell 定向 8/8；工作树仅保留用户未跟踪的 `docs/API key/`（不读取、不提交）。
- 目标：工作台可见文案不再硬编码英文，改由 DSH Client 的 `@deepseek-ai/dsh-client-locale` 服务提供，并在用户切换 Settings → General → Language 时无需刷新即可更新。

## 接入方式

- Client bundle 的注入声明改为 `['slots', 'locale']`，由宿主保证服务可用。`apply(ctx)` 仅在 `ctx.effect` 内注册命名空间 `engram`，提供完整 `en`、`zh` 两份字典（各 45 个非空键、键集合一致）；`ctx.locale.register` 返回的 disposer 与 `bind` 得到的稳定翻译函数一起持有。
- `EngramPage` 调用 `React.useSyncExternalStore(localeRuntime.subscribe, () => localeRuntime.getSnapshot().revision)`：活动语言、语言包或字典 revision 变化都会触发重渲染；渲染时每次都调用绑定的实时翻译函数，因此不依赖固化在注册阶段的字符串。
- effect 清理先移除字典，再将运行态引用和 `tr` 还原为工厂内置的英文回退（仅在仍是自己设置的对象时还原）；同一模块重复 apply 不会重复注册冲突。回退只覆盖注册前/卸下后的生命周期，合法宿主上未匹配键由宿主按语言回退链处理，最终到英文。
- 覆盖范围：六个工作台页签与副标题、View 加载/失败状态、命令运行/成功/失败消息、复核人标签与占位/前置提示、Inbox 八个动作动词、Controls 的启用/禁用/清除覆盖、新建技能表单与辅助文案、修订表单与保存/取消、外部技能区标题及忽略/恢复/复制为草稿/优先/接受变更/启用禁用按钮。
- 有意不翻译：品牌名 `Engram`、后端动作 ID、节点状态枚举与 JSON 数据（协议字段，保持可核对与可复制），不与文案表混用。

## 验证

- client-shell 新用例注入模拟的 locale 服务，覆盖注册（revision 递增、en/zh 键集合及非空）、稳定 bind 身份、英文初始页签、切换到 `zh` 后的中文页签/副标题与占位符消息、切到无本插件字典的 `ja` 时英文回退、dispose 后回退、重复 apply 与幂等 dispose。测试夹具实现 `getSnapshot`（同一 revision 返回稳定对象）、`subscribe`、`register`、`bind`，不是仅存根。
- 原有 7 条 client-shell 行为断言全部继续通过；静态核对所有 `tr('literal')` 键存在于两份字典，动态 `verb.*` 覆盖 ViewApi 的 promote/reject/retire/verify/activate/deprecate/restore/revise，`skill.new.*` 覆盖 name/description/whenToUse/tags/body/aria/title/template/create。
- 难度与边界：没有在本轮用真实 Edge 切换设置并截图；没有在真实 profile 重新安装后验证 locale 服务注入。该部分留待 K9 真实浏览器验收，当前结论仅到实现静态检查与隔离单测。
