# K8c-2 / v5 剩余差距登记（K8 阶段，未完成）

- 日期：2026-12-23；基线 v5/main 9e85033，全仓 793/793。本文件是**未完成项与授权边界**，不是完成声明。
- 已完成且可证：K0–K7 + K8a Server Adapter 操作核心 + K8b Client Adapter 核心 + K8c-1 dsh-engram 默认总装壳（真实临时 dataRoot boot 19 插件/19 服务，100% 壳源码覆盖）。
- 本轮没有新代码/测试；仅登记差距与只读证据，避免把 “host-agnostic 核心” 误报为已接入 DSH 实机。

## 1. K8 还缺的 DSH 接线（必须先做后验）

1. **Host plugin apply**：dsh-engram 目前没有可被 DSH loader 加载的 Host export；没有 `export function apply(ctx, config)`、没有 ctx.effect/on 生命周期与清理。需要接入当前 DSH 0.3.0-rc.4 的公开插件 API。
2. **模型侧工具**：server-adapter 只产 5 个 `defineTool` 定义并可被测试 stub 调用；尚没有在真实 `ctx.tools.register` 注册、scope 限制、工具可见性/权限验证。已有安装态真实 `defineTool` 接受 5 个定义的局部探针证据，不等于已挂载。
3. **自动注入/hook**：T1 propose 结果没有接入真实 per-session/per-turn hook；T0 零注入只在自管 disclose 方法级验证，不是 DSH 会话级。不得用拦截官方 prompt 的方式伪装。
4. **Routes**：没有已注册的 DSH HTTP/view route，也没有在真实客户端消费本地页；renderLocalPage 只有单元/适配器级输出。
5. **会话完成 source**：sleepRuntime 的 source 是注入接口；没有 DSH 会话完成事件适配器/timer。没有真实完成批入账，不能声称睡后整理已自动运行。
6. **Host bundle manifest**：dsh-engram 的 package.json 至今没有 `dsh.bundle.patch` 与 `cordis.patch.yml`；没有 locale/en/zh meta、icon、detail 文档、exports 子路径。不是可交付的 DSH 插件包。
7. **Client bundle**：没有 `dsh.client`、`client.js` 的 `window.__ModuleLoader__.load` 工厂、`ctx.slots.inject/register`、`ctx.locale`、theme token。没有真实 slots/locale/theme 对象；client-adapter 的贡献列表与本地页未挂到任一 DSH slot。没有真实浏览器/桌面 UI 证据。
8. **官方 skill 替换 P0**：未停挂官方 dsh-tool-skill / dsh-skill-filesystem（当前 profile 仍 active 在 base 组合中），没有 Engram 的 DSH skill provider/`ctx.skills.registerProvider`、没有 Engram /name 显式入口；无法宣称官方技能不再全量注入。只读证据见 k8a-skill-consumer-precheck.md。没有引擎 provider，任何 profile opt-in patch 都不能单独使用（会只剩停源、无替代）。
9. **外部技能管理/overlay 等蓝图 §7 项**：本次 K8 的差距登记未覆盖全部外部技能来源扫描、自定义 roots、disabled overlay、trash 恢复、alias/冲突遮蔽、只读外部变更重建；K9 全系统验收前需逐条对照蓝图确认是否另缺。不要把 self-managed skill pack 当成全套外部技能管理完成。

## 2. 为什么本轮不直接接线

- 运行环境没有 cordis_inspect；只能读安装文档/源码，不能取得 live slots/schemas 的确证。
- 未经用户另行授权，禁止安装真实 profile、重启、改真实数据、push/发版；本轮严格只读与仓库内变更。
- 宿主 bundle/client API 依赖真实 ctx、模块解析、slot 树与 theme token；在未安装、未验组合下硬写 manifest/client 会造成“看似可装、实际无法激活”的风险。按团队准则：未验证硬前置不得宣称生效。

## 3. 获得后续授权后的最小验证顺序（建议）

1. 在一个隔离测试 profile（非真实当前 desktop）读取公开组合，确认 skill 消费者/provider 可停挂且`ctx.skills.registerProvider`可用；先用 opt-in patch 验证 T0 零注入。
2. 实现/激活 Host apply + ctx.tools 注册（5 工具）+ per-session propose hook + session-complete source；对真实 DSH 做只读 context 验证和工具可见性测试。
3. 添加 client manifest/client.js 与 slot/localization/theme；用真实 slot 树和 light/dark 截图评审；失败则记录原因不得称成功。
4. 全仓回归 + 真 pack（含 manifest/locale/icon/README细节）+ 隔离安装/卸载/重载验证；清理临时数据。
5. 与 K9 蓝图逐节 gap audit；再评估 goal 完成。

## 4. 授权边界

- 需要用户另行授权：修改真实 profile/启用新 bundle、安装到真实 DSH、重启/热重载、真实数据根上的读写、push/发版。
- 未获授权前，v5 goal 继续 active；当前可用交付仍是自管内核 + 操作核心 + 默认总装壳，不应标 complete。
