# v5 全程交付路线（K2 之后）

- 日期：2026-12-22
- 状态：执行中（用户确认目标为整个 v5，不止 K2）
- 唯一范围依据：`docs/architecture/blueprint-v5.md`。当前提交：`4b3f2b4`，K0/K1/K2 完成、251/251。
- 交付原则：每步先落盘计划、先基线再测；独立对抗/红队；每功能有开关；全量测试、清理与本仓提交；不安装真实 profile、不 push、不发版、不改真实数据。

## 1. 还缺什么（按总图逐项）

1. **治理底座**：SQLite 还缺 sources 元数据、evidence、runs、reviews、feedback；还没有 feature-switch hub 来消费并强制各功能开关。
2. **默认领域包**：Memory / Experience / Skill 没有类型定义、候选→生效→争议/过期/退休流程、证据门槛、技能 revision 与回收。
3. **检索与披露**：没有 embedding-local、index-engine（FTS5/向量派生索引）、CandidateRef 检索，也还没有 disclosure-gate 的 T0–T3。
4. **睡后整理**：没有 sleep-runtime 的批次游标、单飞锁、幂等、门槛、草案与索引增量。
5. **View API 与 UI**：没有 view-api、ui-shell、星图/知识树/沉淀台/技能管理/运行轨迹/控制台及开关。
6. **薄适配器与外壳**：没有 Server Adapter、Client Adapter 与 `dsh-engram` 启动壳；官方 skill 消费者停挂是 P0 硬前置。
7. **整机验收**：缺全链路的开关/注入/T0/T1–T3/服务生命周期、包边界、安装隔离与文档验收。

## 2. 里程碑（可调整，按依赖顺序）

### K3 · 治理底座与开关枢纽

- 新 `feature-switch-hub`：登记/覆盖/默认值/依赖级联/持久化设置/变更事件；所有后续功能按 `isEnabled` 强制关闭（关闭是整条路径不执行）。
- 扩展 SQLite（全局迁移 v3+）：sources 元数据、evidence、reviews、feedback、runs（先提供最小可写读 API 与索引/外键），不提前造空内容。
- 源/证据/反馈服务 API 与契约；所有写仍经事务；敏感字段/限制明确。
- 验收：开关 off 不执行、on 的正常路径、依赖、持久化、非法输入；来源/证据/反馈的增读删策略与回滚。

### K4 · Memory / Experience / Skill 三个默认领域包

- 三个包各自注册 typeId+schemaVersion、states/transitions 与操作服务；默认安装、同契约可替换。
- Memory：候选→active→contested/superseded/expired→retired/rejected；候选不等于生效。
- Experience：candidate→verified→active→weakened/stale/superseded→retired；要求独立证据和真实成败。
- Skill：自管 draft→active→deprecated→retired，编辑是新 revision；草案永不自动 active；回收区可恢复；外部技能读取/状态边界（完整扫描可随 K8 适配器收口）。
- 验收：状态机、门槛、冲突不覆盖旧条、事件与 outbox、证据/反馈影响、跨包共用图。

### K5 · 索引、检索与 T0–T3 disclosure-gate

- `embedding-local`（可插本地 provider；模型/索引命名空间；缺失时暂停自动语义匹配并说明原因，不退回词面猜）。
- `index-engine`：SQLite FTS5 词法 + 向量派生索引可重建；只存 CandidateRef；沿 GAM 走一层；阈值校准；Node 测试。
- `disclosure-gate`：T0 零注入（不改 system prompt、无目录/数量/摘要）；T1 固定预算普通来源消息+临时引用；T2 open/find 只给索引元数据；T3 显式 read 才给正文，硬约束整节预算不足整次拒绝，脚本只列路径，使用反馈。
- 验收：零命中零额外内容、拒绝与降级、引用失效（禁用立即拒绝）、预算、无累积清单。

### K6 · sleep-runtime

- 会话静默/结束、定时、手动三种触发；只取游标后的完成批次；单飞锁；幂等；失败不丢游标；单条隔离；审计模型与花费；技能只产 draft。
- 先用可注入会话源测试，再与 Server Adapter 的完成会话事件接线。

### K7 · View API 与 UI 工作面

- `view-api` 只读/命令分离；UI 不直接读数据库。
- `ui-shell` + Client Adapter contribution registry：星图/知识地图（只读）、沉淀台、技能管理、运行轨迹、控制台。
- 主题色同主题；形状按类型（记忆八面体、经验立方体、技能二十面体、主题十二面体、根二十面体）；文字默认不绘；两种布局（星轨/3D 上下分层真实透视）；运动开关冻结；所有功能开关前端可见、后端执行。
- 先用纯本地可测的 ViewModel/渲染函数测试，再接入 DSH 实机 UI（安装仍另授权）。

### K8 · Server/Client 适配器、外壳与官方技能替换

- Server Adapter：唯一接触 DSH hooks/tools/routes/ctx；会话完成源、模型触发入口、provider 注册、显式 open/find/read；不把宿主结构透传内层。
- Client Adapter：唯一接触 DSH slots/locale/theme；向 UI 插件提供 contribution registry。
- `dsh-engram` 薄壳启动/卸载 kernel 与 plugins；配置数据根。
- 官方 skill consumer 停挂 P0 硬前置：按已安装 DSH 文档/源码查公开组合配置；验证可行后才做宿主替换接入，不能拦截 prompt 假装 T0。
- 验收：宿主 API 边界测试、真实组合读取（只读）、完整注入/披露/反馈闭环、官方 skill 不注入。

### K9 · 全系统验收

- 全量测试 + 分域独立对抗/只读红队；功能开关关闭矩阵；升级/损坏数据/重启/备份恢复；包边界真实 `npm pack`；临时产物复扫；交接体量。
- 安装真实 profile/重启/发版/push 仍需用户另行授权；本轮最多做隔离目录的安装验证。

## 3. 全程门禁

- 任何功能必须登记 Feature Switch Manifest 并同时有前端渲染开关、后端强制关闭点与测试；未登记或只能后端关起算未完成。
- 不提前伪造未来包、外部技能全量扫描或 UI 的占位空壳；每个里程碑只做自己的切片。
- 所有写操作走 write-gate；检索/索引/向量不进 GAM 追加图（可重建）。
- 用户偏好：及时清理 `_tmp` 与本轮 OS 临时目录；不积累临时文件；每轮报告实测数字。
- 如上下文跨轮：先读 `项目信息.md`、本路线、各 `docs/operations/k*.md` 与 timeline，再继续。
