# K7d 验收记录：HTML 面板与本地 UI（K7 完成）

- 日期：2026-12-23。起点 fec87e4（K7c 完成，703/703）；计划 419f77e；基线 fb3788f；修复 004980e；对抗/包边界 554cd9e；本文档随后提交。
- 状态：**K7d 完成，K7（View API 与 UI 工作面）完成，v5-ui 可标记 done**。下一步 K8：Server/Client 适配器、dsh-engram 外壳与官方 skill 状态检查；K9 整机验收。

## 1. 交付

- packages/ui/ui-shell/src/panels.js：纯字符串 HTML 面板导出 escapeHtml, renderKnowledgeTree, renderInbox, renderSkillManager, renderRuntimeTrace, renderControls, renderStarMapPanel, renderWorkbench。无 DOM/Node 依赖，所有 DTO 文本/属性都走五字符转义。
  - knowledge-tree：theme→type→node 嵌套 details、计数、状态、空态。
  - inbox：卡片 + 真按钮 data-command / nodeId / revision / requires-reviewer；需要 reviewer 的命令（memory.promote/reject、skill.activate）每卡一个 reviewer input；动作按 type 白名单过滤（unknown/原型 verb 丢弃），actionLabel 用 Map；无动作显示说明。
  - skill-manager：名称/描述/状态/tags/revHash/文件数 + 动作按钮（activate 带 reviewer input、revise 标 data-needs-form）；不渲染 body。
  - runtime-trace：runs / outbox 语义表格，payload 不展开；空态。
  - controls：每 switch 一行，checkbox checked 紧跟 enabled，data-switch-id / owner / default / override / disabled 文本可见。
  - star-map：focusable canvas shell（data-engram-star-map、width/height/layout、role=img、aria-label）+ themeColor 图例；真正绘制仍由 K7b renderer 在客户端绑定。
- packages/ui/ui-shell/src/local-app.js：normalizeLocalRequest(url) 用 URLSearchParams 解析 ?view=（默认 star-map，忽略 fragment）；renderLocalPage({uiShell, active='star-map', options={}}) 用 bootstrap() + getView() 输出完整独立 HTML（内联 CSS、nav tabs、enabled/disabled/shell-disabled/unknown 四态、switch 计数、no script、no 外部资源、所有值转义）；参数 getter 一次快照。无 HTTP server/host slot。
- packages/ui/ui-shell/src/errors.js：无依赖 UiShellError 共享模块；panels/local-app 不再经 ui-shell→engram-contracts 间接引入 Node:path/os，浏览器式 ESM loader 可加载。ui-shell 仍 re-export 同一 class（identity 不变）。index 总导出 23 个。
- 新增 HTML 面板只声明命令（K7c command-api 是执行层）；复选框/按钮事件、Canvas 实际绘制与 setCurrent route 由 K8 Client Adapter 接线。

## 2. 测试与覆盖率

- 全仓 **732/732 pass**（703 → 732，新增 29 = panel-ui 基础 6、对抗 16、K7d 包边界 7）。ui-shell 包内 75/75；三轮一致由对抗方执行（包内 75/75、全仓 732/732）。
- 覆盖率：panels.js 100% 行 / 91.78% 分支 / 100% 函数；local-app.js 100% / 93.85% / 100%；errors.js 100% / 100%；star-map.js 100% / 92.92%；ui-shell.js 100% / 98.65%；全仓 94.95% 行 / 92.69% 分支。
- 对抗/红队覆盖：97 DTO 叶子×22 攻击Payload 全 renderer 转义、属性/标签/实体回环结构扫描 0 注入；真实 kernel 14 按钮与 view actions 完全一致；真实 kernel 6 视图/开关状态；getter 首读；local page 四态/nav；normalizeLocalRequest 19 例；npm pack 10 路径 bytes 一致 + 解包 import 冒烟；浏览器式 ESM loader 无 Node 内置。

## 3. 确认缺陷与修复

- inbox/skill-manager 不筛动作（对抗+红队确认）：actions ['promote','explode'] 会生成 memory.explode action button；__proto__/constructor 经对象原型 actionLabel 出 [object Object]/native 函数文本。改 TYPE_ACTIONS / SKILL_ACTIONS whitelist、ACTION_LABELS Map；未知 verb 丢弃。
- renderLocalPage 参数 getter 读两次（确认）：active 第一次 inbox 第二次 controls，页面实际用第二次。入口 const a={...args} 一次快照；非对象参数回退空对象→统一 renderLocalPage needs uiShell UI_INVALID；uiShell=1/active=1/options=1。
- 传递 Node 依赖（疑似→已修）：panels/local-app → ui-shell → engram-contracts → node:path/os，浏览器 ESM loader 下失败；抽 errors.js 后 K7d 图仅 panels/star-map/errors，browser-like loader 全部通过；ui-shell 主模块仍使用 contracts（Node 侧）。
- disabled 文案读错字段（观察→已修）：原 entry.uiSwitch 为空，改 entry.switchId ?? entry.uiSwitch ?? ''，真实 UiShell 显示 ui.inbox。
- 对抗测试 2 个 [DEFECT] 已改 [REGRESSION] 全绿；红队最终按 33BC6621/181F4D7F/9774DC59/6C61BF6E 复验 75/75，无新确认缺陷。

## 4. 观察与未做

- 观察：panel 函数对 DTO 字段 getter 非单读快照（DTO 来自 View API 普通 JSON，计划只承诺 local page 参数快照）；renderStarMapPanel(dto,null)/options null 抛 TypeError（仅 undefined 默认）；canvas role=img 但图例在折叠 details 内；a11y 未做真实浏览器/无障碍树验证；lang=zh-CN 但文案英文；shell-disabled 且 entry 存在仍调用 getView（返回 disabled 不触达 View API）。
- 未做（K8）：HTTP/DSH 路由、Client Adapter slots/theme/locale、真实浏览器事件绑定、可拖动/选中详情/实时刷新、Server Adapter 完成源、官方 skill 停挂检查、dsh-engram 薄壳；未安装/未推送/未发版。
- K7 全量完成：view-api（只读 8 方法） + ui-shell（13 开关/6 贡献/gate） + K7b Canvas 星图 + K7c command-api（13 写动作） + K7d 五面板与本地 HTML 页。
