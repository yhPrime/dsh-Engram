# K8c-2 验收记录（首切片）：dsh-engram DSH Host 入口实际加载

- 日期：2026-12-23；基线 HEAD 2743563，全仓 793/793。**仅在隔离临时 DSH_HOME 的 sdk profile 上验证；未改真实 desktop profile。**
- 结论：`dsh-engram` 现在有可被 DSH loader 实际加载的 Host export 与 bundle patch；`plugin.js` 使用 DSH 0.3.0-rc.4 的 `defineTool`/`createUserMessage`，在 apply 中注册 5 个工具与 pre-step 监听，退出 0，无 fatal。Client UI、routes、session source、官方 skill 替换仍未完成。

## 1. 新增内容

- package.json：新增 `exports["./plugin"]="./plugin.js"`、`dsh.bundle.patch="./cordis.patch.yml"`；files 新增 `plugin.js` 与 `cordis.patch.yml`。root 导出仍为 host-agnostic core。
- plugin.js：DSH 专属薄层；同步 `apply(ctx,config)` 中用 `ctx.effect` 注册 runtime 生命周期（异步 runtime 在 effect 内启动，卸载时 dispose）。使用 DSH runtime 可解析的 `@deepseek-ai/dsh-tools` `defineTool`，通过 lazily await runtime 的 `callTool` 注册 5 个工具；注册 `agent/pre-step`，T0 原 decision，T1 仅追加 `createUserMessage` 生成的 `engram-disclosure` source 消息，按 agent WeakMap 去重同一最后用户消息，propose 错误只记日志不改 decision。
- cordis.patch.yml：`insert` row id `dsh-engram-v5`, name `dsh-engram/plugin`, config dataRoot via `!!js dshHomePath('engram')`。
- 已同步 K8c1 包边界测试（新 exports/files/dsh.bundle/pack allowlist 与 README needle）。后续抽取纯 `host-hooks.js` 并新增 5 条单测（T0 不改、T1 追加/source 形状、同 agent 同 last user 去重、reject/无 user、propose 错误/无 runtime）；**全仓 798/798 pass**，dsh-engram 包内 23/23。

## 2. 真实隔离验证证据

1. 创建 `%TEMP%\engram-k8c2-dsh-*` 临时 DSH_HOME，执行 `dsh --profile k8c2 --from-default-profile sdk --dump-config`；只生成隔离 profiles，未写真实 desktop profile。
2. 在隔离 profile 的 node_modules 建 junction 指向 workspace 的 packages/adapters/dsh-engram；用 `--patch <workspace>/packages/adapters/dsh-engram/cordis.patch.yml` 让 CLI 组合该 row；dump-config 能看到 `id: dsh-engram-v5`、`name: dsh-engram/plugin` 与 dataRoot。
3. 第一次 `dsh --profile k8c2 --patch ... --help`：DSH 已载入 plugin，但 async apply 在 await 后调用 ctx.effect → `INACTIVE_EFFECT` fatal。修复为同步注册 effect 包装异步 runtime。
4. 第二次/带 tools+pre-step 版本：退出码 0，输出 SDK help 无 fatal；隔离 `DSH_HOME/engram/engram.db` 生成 221184 bytes（runtime 成功组合/初始化）。tool definitions 被真实 `ctx.tools.register` 接受，pre-step handler 已注册。
5. 全仓测试（包含 K8c1 边界快照更新）**793/793 pass**；包内 dsh-engram 18/18。

## 3. 观察与未验证

- 验证启动用 sdk profile 的 `--help`，没有真实模型轮次，因此 **pre-step 的 T1 注入/去重/错误行为未在真实会话中端到端验证**；只有注册与隔离加载证据。
- 未通过真实 npm pack 安装到隔离 profile；当前是隔离 node_modules junction + `--patch` overlay。bundle 自安装/卸载/重载未验。
- 未验证工具在真实调用上下文执行（仅加载注册）。
- K8c-2 Client 最小壳：新增 client.js（sidebar.panellist + main keyed slot 注册、六工作台 tab 骨架）、manifest dsh.client 与 ./client；vm 注册/Tab 结构测试 1 条。**未在真实浏览器/Web client 加载，也无数据绑定**；全仓 799/799。
- 仍缺：DSH Client bundle/client.js/slots/locale/theme、routes、会话完成 source、官方 skill 替换/直接 `ctx.skills.registerProvider` 与 /name、真实 profile 安装（未授权）。
- 误用 PowerShell `$home` 曾误建 `C:\Users\yh\profiles\k8c2`（非真实 DSH profile）；已核验其为本轮仅含 junction+空目录的产物并完全移除，误建路径已不存在；之后使用临时 DSH_HOME 完成验证。

## 4. 下一步

- 真实会话级 hook/T1 验证（需要可控 stub model 或授权模型调用）、隔离 profile 安装/卸载/重载。
- Client 界面与 route 绑定；官方 skill 停挂与 provider 替换；最后再做 K9 全系统验收。
## 5. K8c-2 红队补丁（round 21）

- 红队确认：host-hooks 曾在 getAdapter()/propose() 成功之前写入 seen，导致 runtime 未就绪、propose 抛错或 T0 后同一用户消息重试时永久不再尝试 T1。
- 修复：seen 仅在成功构造 T1 注入消息之后写入；新增 1 条三子场景重试单测（未就绪→就绪、propose 错→成功、T0→T1），并保留成功后同消息去重。
- 全仓 **800/800 pass**；dsh-engram 包内 25/25。仍缺真实模型会话端到端 T1 与真实 Web client 加载。
## 6. host wiring 真实内核假 ctx 测试（round 23）

- 抽取 host-plugin-core.js（注入 defineTool/createUserMessage），plugin.js 只做 DSH 导入接线。
- 新增 host-wiring.test.js：fake ctx 捕获 effect/tools.register/on；真实 createEngramRuntime 在临时 dataRoot 启动，写入并 promote 一条 memory 后重建 index；apply 后注册 5 工具，pre-step 对匹配消息产生 1 条 T1（含 v1 token），第二次同消息不重复；用注册的 engram_find→engram_open→engram_read 得到 T2→T3 正文；dispose 后目录可删。
- 这是真实内核+真实 disclosure gate 的接线级闭环，不等于真实 DSH 会话已端到端（DSH createUserMessage/事件分发仍由真实加载/单测验部分）。全仓 **801/801 pass**。
## 7. 更正（round 24）：真正的 sdk 激活证据与 activation 修复

- 之前以 dsh --help exit 0 判断 Host 加载成功不可靠：实际启动 sdk stdio（空 stdin）时出现 warning：1 entry did not activate，plugin.js 静态 import @deepseek-ai/dsh-tools 时 ERR_MODULE_NOT_FOUND（隔离 junction 的 workspace 包解析不到 DSH 的 node_modules）；当时看到的 engram.db 是首次失败前残留。旧“help exit 0 已加载”结论作废。
- 修复 1：plugin.js 改为从 DSH_INSTALL_DIR 的兄弟包 lib 入口动态 import defineTool/createUserMessage。
- 修复 2：Host 插件导出 inject=['tools']，否则 apply 访问 ctx.tools 抛 cannot get property tools without inject。
- 修复后隔离 sdk profile 通过临时 profile bundles 列表（不是 --patch）加载 dsh-engram，空 stdin 启动 sdk：exit 0、无 warning/fatal、隔离 engram/engram.db 生成 221184 B。
- 仍没有真实模型会话，因此 pre-step T1 request 级行为未验；host-wiring 假 ctx 测试为真实 kernel 的 T1→T2→T3。
## 8. Engram DSH skill provider（round 27）

- 新增 host-skill-provider.js：provider name=engram；list 读真实 skillPack.list({state:'active'})（skill.pack 关闭返回空），将名称映射为 DSH kebab alias（不合法/中文名用 engram-<nodeId>），候选带 provider/engram/rank/locator/metadata/invocation。get 重新读 active 列表与 revHash，再读 SKILL.md 并去除 frontmatter；失效/变更候选返回 undefined。
- host-plugin-core 改 inject=['tools','skills']，在 apply 中同步注册 ctx.skills.registerProvider；host-wiring 假 ctx + 真实 kernel 测试增加一个 active skill，验证 provider list/get 返回正文。
- 隔离 sdk bundle 空 stdin 启动：exit 0、无 warning/fatal、隔离 engram.db 生成，未在真实 profile 安装。仍缺：停挂官方 dsh-skill-filesystem/dsh-tool-skill 后的 T0/T1–T3 与 /name 闭环；当前 provider 注册只是被加载并能在假 ctx 单测被调用，真实 DSH skill registry 是否消费未在会话中验证；别名/碰撞规则仍需红队。
- provider 独立单测（round 28 补）：4 条（kebab/唯一别名与中文派生、invocation/whenToUse、frontmatter 剥离与 revHash/移除失效、skill.pack off 与无 frontmatter），包内 30/30、全仓 805/805。
## 9. round29 安全闸门更正

- 新增 config.replaceOfficialSkills，默认 false：ctx.skills.registerProvider 仅在显式为 true 时注册。原因：官方 dsh-tool-skill 仍在时，共享 registry 的 Engram 候选会被官方全目录/全文加载，绕过 T0–T3；现有 host-wiring 测试改为传 replaceOfficialSkills:true。隔离 P0 停挂后需同时在 opt-in config 显式打开此项才进行替换闭环验证（尚未做）。
## 10. round31：真实 DSH ctx.skills 消费 Engram provider 证据

- 隔离 sdk profile + --patch：disabled tool-skill、skill-filesystem；insert dsh-engram-v5 config dataRoot=!!js dshHomePath('engram')、replaceOfficialSkills true；insert skill-probe (临时探针插件，inject=['skills'])；新建隔离 dataRoot 并 seed 一条 active skill Probe Skill。
- 以 dsh.cmd 正确工作目录启动 sdk，3 秒后关闭 stdin，exit=0, stderr 空。
- 探针 ctx.skills.list({}) 返回 names 含 probe-skill，providers 对应 engram；ctx.skills.get('probe-skill', {}) 返回 provider engram，content 为 '\nPROBE BODY\n'（已剥离 frontmatter）。
- 同一 list 还包含其他内置 provider：dsh-windows-acl、dsh-office、dsh-official-plugins、dsh-personalized-pages。因此仅证明官方 tool-skill 与 skill-filesystem 在本隔离组合被 disabled；并未替换所有技能来源，不能宣称整个平台 T0 已成立。
- 未做真实模型请求：未验证官方 dsh-tool-skill 停挂后的会话级 T0 零注入或 /name。
## 11. round33 redteam fixes

- 红队 confirmed：provider 未接 SkillProviderControl.invalidate() 导致 DSH registry 缓存不刷新；已接 control.invalidate 并在 pre-step 开头调用（fake ctx 断言 invalidation）。
- 红队 confirmed：别名依赖 active 集合排序会漂移；改为稳定 `<base>-<idKey>` / `engram-<idKey>`，不再使用跨节点去重集合。测试验证移除其他节点后旧候选名/get 仍稳定。
- 仍未改：rank=500 跨 provider 碰撞时遮蔽行为为观察；未做真实模型会话/P0 全闭环。
