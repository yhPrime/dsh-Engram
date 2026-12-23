<div align="center">

# 忆痕 Engram · v5

**DeepSeek Harness 的本地记忆、经验与技能插件**

</div>

忆痕 v5 是在确认的 [重构总图 v5](docs/architecture/blueprint-v5.md) 上从空树重建的活动实现：自持内核、可替换的领域包、Server/Client 两个薄适配器，共享一张可追溯的 GAM 图谱。它不再沿用 0.61.1 的目录、数据模型与代码。

## 当前状态

- **实现与验收**：K0–K8 已落地，全仓 **838/838** 测试通过（2026-12-23，`node --test "packages/**/*.test.js"`）。当前 `v5/main` 是公开仓库的默认开发线。
- **真实集成**：在隔离 DSH 0.24 环境中完成真实 headless 会话的工具调用、外部技能 T2→T3 披露，以及真实 Web Client 的工作台、双语/local theme、Experience 表单、外部技能首选与审批命令验收。证据见下方文档索引。
- **交付物形态**：这是私有工作区工程（根包 `private:true`；适配器包版本 `0.1.0-k8.0`），尚未发布到 npm 或正式 v5 Release。真实 desktop profile 的安装/启用由用户授权单独执行；本次交付安装保持未启用。
- **验证边界**：无模型选择的草稿页中 `/engram show` 成功结果未在 DOM 显示；真实 desktop 最近自动 sleep 候选未复核；部分 Skills/外部技能按钮仍是隔离单测；未做 v4→v5 数据迁移。详见 [真实 Web 验收](docs/operations/k9-real-web-acceptance.md) 与 [项目信息](项目信息.md)，不把待验证项标为完成。

## 它做什么

- **同一张 GAM 图谱**：`memory.fact@1`、`experience.lesson@1`、`skill.entry@1` 共享主题、类型化节点、边、修订和 outbox；写入必须经过 `write-gate`，历史不覆盖。
- **睡后整理**：从宿主会话完成批次提取候选，默认调用宿主当前模型，可在配置中自定义或关闭；只产候选/草案，不自动批准，失败不推进游标。
- **检索与渐进披露**：本地向量/词法混合检索；模型默认只看到主题摘要（T0/T1），显式检索打开 T2 元数据，显式 read 才给 T3 正文或文件。技能 required 章节必须整节提供，预算不足整次拒绝；外部源只读并使用 digest 复核。
- **经验证据与反馈**：来源登记、可独立计数的支持/反证/上下文证据、真实 helped/hurt/neutral 结果；达标才可 verify/activate，active 经验收到 hurt 可在同一事务中弱化。
- **自管与外部技能**：草案、修订、激活、弃用、退役、恢复，外部技能的只读扫描、同名遮蔽与显式首选、忽略/恢复、禁用/启用、changed 接受、把主 SKILL.md 复制为自管草案；`/engram` 与工具走同一披露闸门。
- **真实宿主 UI**：六个工作台（星图、知识地图、沉淀台、技能管理、运行轨迹、控制台）经真实 DSH slots 挂载；英文/中文由 Client locale 服务实时切换，界面颜色只引用 `--dsw-alias-*` token；写操作走带功能开关门禁的 Command API。

## 包结构

```text
.release/                 旧版历史发布工作树（不属 v5）
packages/
  engram-kernel/           自持内核：Context/DI、Fiber、能力槽、契约与开关清单
  contracts/               v5 公共契约与端口定义
  system/                  sqlite-store、content-fs、schema-registry、gam-graph、write-gate、
                           feature-switch-hub、governance、embedding-local、index-engine、
                           disclosure-gate、sleep-runtime、view-api
  packs/                   memory、experience、skill 三个默认领域包
  adapters/                server-adapter、client-adapter、dsh-engram 外壳
  ui/                      ui-shell：星图渲染、工作台模型与本地页
docs/                      架构、决策、实施计划与分阶段验收证据
```

`packages/adapters/dsh-engram` 是唯一宿主外壳：提供 `engram_*` 工具、会话完成 hooks、鉴权 View/Command HTTP 路由、真实 slot 的 Client bundle 与 `/engram` 命令；其下所有内核与领域逻辑仍通过契约/能力槽隔离。

## 开始验证

需要 Node.js 24+。在仓库根目录运行：

```powershell
npm test
```

当前基线为 **838/838**。真实宿主安装应使用 DSH 的项目/插件管理入口，而不是把仓库文件直接复制进 profile；启用、重启与真实数据变更必须另行取得用户授权。

## 文档索引

- [重构总图 v5](docs/architecture/blueprint-v5.md)：架构与产品边界的文字唯一源。
- [项目信息](项目信息.md)：最新交接、真实/隔离证据、部署状态与已知缺口。
- [K9 真实 Web 验收](docs/operations/k9-real-web-acceptance.md)：locale、theme、Experience 表单、Prefer this 与 `/engram` 命令层验收。
- [真实宿主外部技能 T2/T3](docs/operations/k8c7-real-host-external-e2e.md)：真实模型工具链与只读源验证。
- [Client locale 接入](docs/operations/k8c8-client-locale.md) · [Skills 新建/修订](docs/operations/k8c7-skill-draft-revise-ui.md) · [外部技能生命周期](docs/operations/k8c3-external-lifecycle.md) · [外部披露接线](docs/operations/k8c4-external-disclosure.md)。
- [清场与回滚账本](docs/operations/cleanup-ledger.md) · [v5 重建决定](docs/decisions/0000-reset-and-archive.md) · [GitHub 仓库 v5 呈现整理](docs/operations/github-v5-presentation.md)。

## 旧版本归档

v5 与旧实现历史不互通。旧 `main`/`dev` 分支保留为 `archive/pre-v5/main`、`archive/pre-v5/dev`；104 个旧版本标签的原对象已归档到 `archive/pre-v5/v*`。旧 GitHub Releases 保留正文与附件但转为草稿，并改挂归档标签，不再作为当前版本出现在默认仓库页。上面的文档路径均指 v5 活动树；需要回看 0.61.1 时请检出归档引用。

## License

MIT。旧 Cordis 蓝本的归属与许可见 [engram-kernel 的说明](packages/engram-kernel/README.md) 与仓库 LICENSE。
