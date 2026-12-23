# K9 隔离真实 Web 验收：主题、语言、Experience 表单、外部首选与 `/engram`

- 代码基线：`f347748`（上文实现/测试提交 `fc72024`、`890b0a9`、`b3a14ec`、`f347748` 及更早 `d507864/76e9423/f8f294f`）；全仓 `node --test "packages/**/*.test.js"` **838/838**。本文档提交只增加证据，不改运行代码。
- 环境：独立 `DSH_HOME`/profile `web`（默认 Web 模板，adapter 通过 workspace junction 登载），`dataRoot=<root>/data`、`autoSleep=false`；临时根 `%TEMP%/engram-k9-web-qp0qbI`，无真实凭据、无模型选择、未读写真实 `C:/Users/yh/.dsh/engram`。真实 profile 与回滚备份未动。通过真实无头 Edge + CDP `Input.insertText`/`Input.dispatchKeyEvent`、DOM、Network 与隔离 SQLite 只读取证。

## 1. Client locale 与主题在真实宿主生效

- 初始浏览器给出中文：真实 Engram 页签显示 星图/知识地图/沉淀台/技能管理/运行轨迹/控制台 与「已连接宿主的 Engram 工作台。」。见 [client-zh-light.png](assets/k8c8-k9/client-zh-light.png)。
- 在真实设置面板（账号菜单 → 设置 → 常规 → 语言）选择 **English** 后无需刷新：`document.documentElement.lang` 从中文变 `en`，Engram 六个页签与副标题立即变英文，设置页也同步英文。关闭设置后重新 navigate：语言仍为 `en`，证明 `preference: en` 已持久。
- 在相同设置页选择 **Dark**：`data-ds-theme-source` 从 `system` 变 `dark`；Engram root computed color `rgb(15,17,21)` → `rgb(249,250,251)`、root background `rgb(255,255,255)` → `rgb(21,21,23)`、panel background 深色 `rgb(35,35,36)`、panel border `rgba(0,0,0,0.1)` → `rgba(255,255,255,0.12)`；未选按钮文字/边框也随之切换。关闭并重载仍为 dark。见 [client-en-dark.png](assets/k8c8-k9/client-en-dark.png)。
- 这证明 K8c-8 的 `ctx.locale.register`+`bind`+`useSyncExternalStore` 及 K8c-9 的 `--dsw-alias-*` token 在真实宿主渲染、实时切换与原子持久设置中生效，而不只是 VM 夹具。证据是截图与计算样式；未做像素级视觉回归或无障碍审计。

## 2. Experience 真实表单：来源、证据、结果全通

种子（同一隔离数据库）：active `Browser Experience Lesson`（id `1cd9f184-f9d0-4a39-91b2-74d00c46ce6b`，revision 3，2 supports、1 helped）；candidate `Candidate Experience`；已有两来源。

| 用户在真实 DOM 的操作 | 观察到的 UI | 隔离数据库/HTTP 证据 |
|---|---|---|
| Inbox → 填 Add evidence source：kind=`conversation`，uri=`session://browser-k9-evidence`，title=`Browser K9 Evidence` → Add source | `Command accepted: experience.addSource`，表单清空，来源下拉新增该 title，View JSON 含新来源 | `governance_sources.id=d9e2fde1-004f-4ef4-9d8b-b34bf8ac2d2e`、kind/uri/title 一致、created_at `2026-12-23T12:30:50.421Z` |
| 对 active 经验点 Add evidence，选择刚建来源，stance=`supports`，excerpt=`Observed working in the real Web form`，independenceKey=`web-k9-independent`，actor=`browser-k9` → Attach evidence | accepted，表单关闭，counts 从 `2 evidence · 1 outcomes` 变 `3 evidence · 1 outcomes`；View 中出现 3 evidence 但不含 excerpt | `governance_evidence.id=16d8f5b9-b886-498a-9595-88c070cf8be1`，node/source/stance/independence_key/excerpt/actor 均落库、created_at `12:31:00.433Z` |
| 对同一经验点 Record outcome，选择 `hurt`，note=`Real Web form reported a regression`，actor=`browser-k9` → 提交 | accepted，表单关闭，行变 `Browser Experience Lesson · weakened · Hurt`；counts `3 evidence · 2 outcomes`；View 不含 note，revision 由 3→4 | `governance_feedback.id=646e99cd-7d8c-44ce-9e12-b62705ac5e1f`，outcome=`hurt`、actor/note 匹配；`gam_nodes.state='weakened', revision=4`，created_at `12:31:10.064Z` |

- 捕获时真实 Inbox 视图见 [inbox-experience-dark.png](assets/k8c8-k9/inbox-experience-dark.png)。表单执行过程未输出任何凭据；仅使用隔离库。
- 覆盖：真实 React 受控 input/select/textarea 事件、后端 CommandApi 门禁与 ExperiencePack 规则、来源真实可引用、记录持久化、成功后 reload View 与状态变化；未在真实 Web 操作自管 skill draft/revise 表单。

## 3. 外部技能首选（真实 Skills 面板）

- 临时 profile 配置 `externalSkillRoots=[<root>/external-alpha,<root>/external-beta]`，两处目录各有 `guide/SKILL.md`，同名 `K9 Shared Guide`，正文分别含 `ALPHA-K9-MARKER`、`BETA-K9-MARKER`。Alpha digest `e093416b0294e2c640e22235370e542cfa1e704df2eb6544672f78652211d824`；Beta digest `fa284c33a018d7b7578075570ab301a49f6d86ee32edf50de86c74a31dd8237d`。
- 第一次真实 Skills 视图：`0:guide` active，按钮 Ignore/Disable/Fork draft；`1:guide` shadowed，按钮 Ignore/Disable/Prefer this。见 [skills-before-prefer.png](assets/k8c8-k9/skills-before-prefer.png)。
- 真实点击 `1:guide` 的 `Prefer this`：UI accepted `external.prefer` 并重载 View；`0:guide` 变 shadowed（出现 Prefer this），`1:guide` 变 active（出现 Fork draft）。见 [skills-after-prefer.png](assets/k8c8-k9/skills-after-prefer.png)。
- 隔离 `<root>/data/external-skill-state.json` 持久 `{"v":1,"digests":{...},"ignored":[],"disabled":[],"preferred":["1:guide"]}`；digest 与两源内容一致。没有真实点击其他外部按钮；没有做源码变更/写外部文件的尝试。

## 4. `/engram show` 真实 Web 命令层：handler 成功，但结果未在草稿 DOM 渲染

- 在新会话真实 composer（contenteditable，`Input.insertText`）键入 `/engram` 后，真实候选菜单显示 `engram — List or show Engram skills, or search Engram memory/experience/skill metadata`。
- 键入 `/engram show k9-shared-guide-1guide` 后按真实 Enter，CDP Network 观察到 `POST http://127.0.0.1:57359/api/commands/execute`，请求 `agentId=session-3481e345-b58f-453c-8c8b-5222012392b1`、`line=/engram show k9-shared-guide-1guide`。HTTP **200**，响应 `value.commandId=cmd-49402ab9-2`、`result.kind=success`，`result.text` 为 `Engram skill K9 Shared Guide [engram-external]:` 后接 Beta 完整 Markdown（含 `BETA-K9-MARKER`，不含 Alpha 标记）。这证实命令登记、偏好后的 active 外部源选择、source 标签与正文由真实宿主 handler 返回。
- **未确认 UI 呈现**：命令提交后 composer 清空、页面仍是 `New Session` 草稿，`document.body.innerText` 不含 `BETA-K9-MARKER`/`ALPHA-K9-MARKER`/`engram-external`；高频轮询 6 秒与等待后均未捕捉到 notice，无 console 异常、无 toast。见 [command-executed-draft.png](assets/k8c8-k9/command-executed-draft.png)。此隔离会话没有 API key/模型选择，无法判断是 DSH 草稿态限制还是我们 handler 返回与 UI 呈现的兼容缺口。因此只声明命令层执行已验，不声明用户可见输出已验；headless 的单句提示此前也不计为证据。

## 5. 截图与清理

截图均为隔离实验结果原样归档（1280×900，真实 Edge CDP `Page.captureScreenshot`）；`sha256` 供核对：

- `client-zh-light.png` 38956 B：`f4ca7e0b184e14f4c891888ca5efba4ce1721f3091d8802ee6ba1ea3e4d63f2e`。
- `client-en-dark.png` 40975 B：`0fd91e35ee9024efc8ec43a68a9da119c77eea7afc504d9f596b7b5011226830`。
- `inbox-experience-dark.png` 54282 B：`5cb7379e88fadec9bea3d26729bbfbc6bb34393f1f1bac9d31f2646825580807`。
- `skills-before-prefer.png` 51710 B：`15910de8ca44438a85092fb10e94aa3d9ed78259c68f85e28a7a1fa32b8de091`；`skills-after-prefer.png` 52468 B：`72bb13f2d8f16c85b53299faf4811d8223e2bbb38081ce40ba2e688b120a3f74`。
- `command-executed-draft.png` 40008 B：`457f2d8b37bbb6d98b9c5d9a70c84c757d02d29b8d41263d1851b0c21c2b237f`。

- 结束：CDP `Browser.close`（Edge 进程清 0）、`job_kill` 隔离 DSH 服务（任务 killed）；确认端口 61350/57359 仅 TimeWait。只读扫描临时根发现唯一 junction `dsh-home/profiles/web/node_modules/dsh-engram → 工作区 packages/adapters/dsh-engram`；`cmd /c rmdir` 退出 0，源包文件仍在，随后 `rmSync` 删除 `%TEMP%/engram-k9-web-qp0qbI`，`exists=false`。保留真实回滚备份 `%TEMP%/engram-real-profile-backup-9bbeAm`。

## 6. 剩余边界

- `/engram show` 的真实用户可见响应、`ctx.skills.list()` 的独立运行态目录快照、未选择模型/无凭据的普通会话呈现仍未验；不能以 HTTP 响应代替页面显示。
- 真实 desktop profile 在本轮只保留既有安装，未重新安装最终代码；真实 desktop 自动 sleep 是否有新候选仍未重验（上轮只读观察仍 items=0；隔离 headless 已有候选证据）。
- `externalSkillStateFile` 不是已实现配置键（固定 `<dataRoot>/external-skill-state.json`）；没有新增该键。未做 v4→v5 迁移、推送或发版。
