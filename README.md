<div align="center">

# 忆痕 Engram · v5

**DeepSeek Harness 的本地记忆、经验与技能插件**

</div>

忆痕 v5 是在确认的 [重构总图 v5](docs/architecture/blueprint-v5.md) 上从空树重建的活动实现：自持内核、可替换的领域包、Server/Client 两个薄适配器，共享一张可追溯的 GAM 图谱。它不再沿用 0.61.1 的目录、数据模型与代码。

## 当前状态

- **实现与验收**：K0–K8 基础重建已落地，后续 M0–M6 与 S4-1/S4-2 已签收提交；全仓 **1176/1176** 测试通过（2026-12-26，`node --test "packages/**/*.test.js"`；M6-3 最终功能门禁后的文档与 pack 复查不新增产品代码）。当前 `v5/main` 是私有开发线。
- **里程碑分组**：K0 自持内核；K1 契约、SQLite 与内容仓；K2 schema/registry、GAM 图谱与 write-gate；**K3 `feature-switch-hub` 功能开关清单与 `governance` 来源/证据/评审/运行审计**；K4 三个领域包；K5 检索与披露；K6 睡后整理；K7 View API/UI Shell；K8 Server/Client 适配器与 DSH 外壳。后续 M0 宿主能力实测与 M1 索引自动同步；M2 自动生产、冷治理与持久后台任务；M3–M4 语义卡、预算账本、跨会话检索过滤与重放；M5 调度、默认装配与旧消费者收尾；M6 查询规划、shadow 校准、保守 tokenizer、宿主 semantic-card 接线与 delivered/adopted 记账。逐项证据与边界以对应包 README、[发布硬化记录](docs/operations/m6-4-release-hardening.md) 和 [已知缺口台账](docs/operations/release-known-gaps.md) 为准。
- **真实集成**：在隔离 DSH 0.24 环境中完成真实 headless 会话的工具调用、外部技能 T2→T3 披露，以及真实 Web Client 的结构化六工作台/双语/theme token、Experience 表单、外部技能首选与审批命令验收；其后 M0 补充隔离宿主 hook 实测，M6-3 S4 在隔离的已安装 DSH `0.3.0-rc.5` headless 进程里，用无凭据、无网络的脚本化 adapter 验证了 semantic-card 注入、持久交付与主循环请求进入点。真实 desktop 已确认六页签、控制台与模板填充；随后补强视觉层（`604e78d`），K8c-12 将默认入口改为轻量沉淀台并修复内部滚动（`785b6a7`），其默认沉淀台与滚动部分在真机签收。K8c-13（`18fde53`）的上下分层重写保留为备选；用户判定它仍不是旧版渲染风格后，K8c-14（`13d31b3`、`29c5465`）直接移植旧版 `main:client.js` 的星海渲染与交互（深空渐变、星尘、中央恒星、热核、多面体、能量流线、旧标签、拖拽惯性、锚点滚轮、自动适配），默认恢复旧版「星海」，上下分层保留为备选。隔离真实 Web 亮/暗截图与交互已验证；用户自行刷新真实 desktop 后确认「渲染风格回到旧版了」。旧版关系图外围功能仍未全迁。
- **交付物形态**：这是私有工作区工程（根包 `private:true`，25 个 workspace 包均 `private:true`、MIT；适配器包版本 `0.1.0-k8.0`），尚未发布到 npm 或正式 v5 Release。M6-4 裁定不升版本、不 tag/push/publish、不改 GitHub；实际发布版本与产物边界留待用户发起发布时裁定。真实 desktop profile 的安装由用户授权单独执行，最初保持未启用，之后由用户明确启用；当前通过工作区 junction 加载，未把真实数据迁移到 v5。
- **验证边界**：无模型选择的草稿页中 `/engram show` 成功结果未在 DOM 显示；自管技能的创建提交/修订与部分外部技能按钮仍只有单测证据；星图开启文字时密集节点标签会重叠/截断；旧版关系图外围仍未迁移；未做 v4→v5 数据迁移。M6-4 的 S4 **只证明脚本化本地 adapter 的请求进入点**：真实 provider/model 是否收到或语义采纳、真实 tokenizer/计费、真实浏览器交互与部分历史真机路径仍是 **UNPROVEN**；已接受的代码级 P2 与证据边界统一登记在 [release-known-gaps.md](docs/operations/release-known-gaps.md)。历史工作台证据见 [工作台验收](docs/operations/k8c10-real-workbench-ui.md)、[旧版星海直移](docs/operations/k8c14-legacy-star-sea-port.md) 与 [项目信息](项目信息.md)。

## 它做什么

- **同一张 GAM 图谱**：`memory.fact@1`、`experience.lesson@1`、`skill.entry@1` 共享主题、类型化节点、边、修订和 outbox；写入必须经过 `write-gate`，历史不覆盖。
- **睡后整理**：从宿主会话完成批次提取候选，默认调用宿主当前模型，可在配置中自定义或关闭；只产候选/草案，不自动批准，失败不推进游标。
- **检索与渐进披露**：本地向量/词法混合检索；模型默认只看到主题摘要（T0/T1），显式检索打开 T2 元数据，显式 read 才给 T3 正文或文件。技能 required 章节必须整节提供，预算不足整次拒绝；外部源只读并使用 digest 复核。
- **经验证据与反馈**：来源登记、可独立计数的支持/反证/上下文证据、真实 helped/hurt/neutral 结果；达标才可 verify/activate，active 经验收到 hurt 可在同一事务中弱化。
- **自管与外部技能**：草案、修订、激活、弃用、退役、恢复，外部技能的只读扫描、同名遮蔽与显式首选、忽略/恢复、禁用/启用、changed 接受、把主 SKILL.md 复制为自管草案；`/engram` 与工具走同一披露闸门。
- **真实宿主 UI**：`packages/adapters/dsh-engram/client.js` 是 DSH Client 唯一真实渲染器。六个工作台（星图、知识地图、沉淀台、技能管理、运行轨迹、控制台）经真实 slots 挂载为结构化界面；星图默认直接使用旧版 `main:client.js` 的「星海」渲染器（3D 透视、星尘/中央恒星/热核/多面体/能量流线、拖拽旋转/惯性、锚点滚轮、旧标签与六类显示开关），「上下分层」作为备选保留；不再输出 raw JSON。英文/中文由 Client locale 服务实时切换，外围界面颜色引用 `--dsw-alias-*` token，星图 Canvas 沿用旧版 codex 深空调色板；写操作走带功能开关门禁的 Command API。`engram-ui-shell` 的星图/面板函数仍是独立纯模型与本地页参考，不自动接入 DSH Client。

## 包结构

```text
.release/                 旧版历史发布工作树（不属 v5）
packages/
  engram-kernel/           自持内核：Context/DI、Fiber、能力槽、契约与开关清单
  contracts/               v5 公共契约与端口定义
  system/                  sqlite-store、content-fs、schema-registry、gam-graph、write-gate、
                           feature-switch-hub、governance、embedding-local、index-engine、
                           disclosure-gate、sleep-runtime、auto-production、graph-organize、
                           background-jobs、view-api、command-api
  packs/                   memory、experience、skill 三个默认领域包
  adapters/                server-adapter、client-adapter、dsh-engram 外壳
  ui/                      ui-shell：纯星图/工作台模型与本地参考页（未自动接入 DSH Client）
docs/                      架构、决策、实施计划与分阶段验收证据
```

共 **25 个 workspace 包**。`createEngramRuntime()` 的默认清单是 **21 个 runtime 插件**（上列 16 个 system 中除显式 opt-in 的 `sleep-runtime`，加三个 packs、两个 adapters、ui-shell；不含作为基础库的 `engram-kernel`/`engram-contracts` 与宿主壳 `dsh-engram` 本身）。各包 README 的 M6 记录是行为细节的权威来源；版本仍为开发态，不把测试数或本清单当作发布承诺。

`packages/adapters/dsh-engram` 是唯一宿主外壳：提供 `engram_*` 工具、会话完成 hooks、鉴权 View/Command HTTP 路由、真实 slot 的 Client bundle 与 `/engram` 命令；其下所有内核与领域逻辑仍通过契约/能力槽隔离。

## 开始验证

需要 Node.js 24+。在仓库根目录运行：

```powershell
npm test
```

当前基线为 **1176/1176**（2026-12-26 最终功能门禁实测，所有 affected/full 测试 exit 0）。真实宿主安装应使用 DSH 的项目/插件管理入口，而不是把仓库文件直接复制进 profile；启用、重启与真实数据变更必须另行取得用户授权。

## 文档索引

- [重构总图 v5](docs/architecture/blueprint-v5.md)：架构与产品边界的文字唯一源。
- [项目信息](项目信息.md)：最新交接、真实/隔离证据、部署状态与已知缺口。
- [v5 主题化工作台验收](docs/operations/k8c10-real-workbench-ui.md)：结构化六工作台、Canvas 星图/开关/布局/详情与主题截图。
- [v5 视觉层补强（对照旧版）](docs/operations/k8c11-visual-language-refinement.md)：旧版设计系统参照、已落地的视觉层与仍未迁移的功能深度。
- [K8c-12 默认轻载与滚动修复](docs/operations/k8c12-lazy-landing-scroll-star-map.md)：默认沉淀台零 Canvas、内部滚动与懒加载；其平面星图外观已被 K8c-13 取代（历史证据）。
- [K8c-13 真三维星图返工](docs/operations/k8c13-true-3d-star-map.md)：中间版真三维重写；已被 K8c-14 直移旧版取代默认，上下分层保留备选（该页外观为历史证据）。
- [K8c-14 旧版星图渲染器直移](docs/operations/k8c14-legacy-star-sea-port.md)：默认恢复旧版星海；直接移植旧版渲染核心、修复滚轮读数/重置、隔离截图与用户真机确认后的剩余边界。
- [K9 真实 Web 验收](docs/operations/k9-real-web-acceptance.md)：locale、theme、Experience 表单、Prefer this 与 `/engram` 命令层验收。
- [真实宿主外部技能 T2/T3](docs/operations/k8c7-real-host-external-e2e.md)：真实模型工具链与只读源验证。
- [Client locale 接入](docs/operations/k8c8-client-locale.md) · [Skills 新建/修订](docs/operations/k8c7-skill-draft-revise-ui.md) · [外部技能生命周期](docs/operations/k8c3-external-lifecycle.md) · [外部披露接线](docs/operations/k8c4-external-disclosure.md)。
- [清场与回滚账本](docs/operations/cleanup-ledger.md) · [v5 重建决定](docs/decisions/0000-reset-and-archive.md) · [GitHub 仓库 v5 呈现整理](docs/operations/github-v5-presentation.md)。
- [M6-4 发布硬化与 S4 pack 复查](docs/operations/m6-4-release-hardening.md) · [已知缺口与 P2 处置](docs/operations/release-known-gaps.md) · [CHANGELOG](CHANGELOG.md)：当前开发态、裁定边界与未验证项；尚未发布。

## 旧版本归档

v5 与旧实现历史不互通。旧 `main`/`dev` 分支保留为 `archive/pre-v5/main`、`archive/pre-v5/dev`；104 个旧版本标签的原对象已归档到 `archive/pre-v5/v*`。旧 GitHub Releases 保留正文与附件但转为草稿，并改挂归档标签，不再作为当前版本出现在默认仓库页。上面的文档路径均指 v5 活动树；需要回看 0.61.1 时请检出归档引用。

<a id="credits"></a>
## 借鉴与致谢（鸣谢）

忆痕不是凭空出现的。v5 的代码、目录和数据模型从空树重写，但问题意识、术语、交互和工程取舍来自长期的公开生态实践与前身 0.0–0.61.1 的迭代。这里保留这些来源，不让前人的工作被当成原创。

除明确标注为 v5 实际依赖的条目外，下表主要记录**前身借鉴、历史影响或方向对照**：不表示 v5 仍包含其代码、继续依赖或具备同名功能，更不等于原作者为 v5 背书。旧版完整声明可从 `archive/pre-v5/main` 查看；v5 代码直接内嵌的第三方部分及完整许可正文见 [engram-kernel THIRD_PARTY_NOTICES](packages/engram-kernel/THIRD_PARTY_NOTICES.md) 与 [PROVENANCE](packages/engram-kernel/PROVENANCE.md)。

### 直接内嵌的第三方代码

- [@deepseek-ai/cordis](https://github.com/deepseek-ai) `4.2.1` 与 `@deepseek-ai/cosmokit` `1.10.1`（Copyright © 2021-present Shigma，MIT）：v5 `engram-kernel` 的 `src/vendor/cordis-core.js` 等保留来源说明、修改摘要、MIT 许可全文与 provenance；这是代码复用，不只是思想借鉴。
- [DeepSeek Harness](https://github.com/deepseek-ai) 的公开插件 SDK 与文档：v5 的 Host/Client 双半结构、`dsh.client` bundle、slots、locale 服务、`--dsw-alias-*` theme token、DSH skill provider 契约与真实隔离宿主验收直接建立在其接口上。

### 设计、方法与交互来源

| 来源 | 借鉴了什么 | 与 v5 的关系 |
|---|---|---|
| [asdfd3/3d-memory-sea](https://github.com/asdfd3/3d-memory-sea) | 星海式关系图：球面簇布局、三维透视、轨道旋转/滚轮推拉、深度遮挡、流光与景深 | 前身 0.9.0 起的图谱可视化启发；v5 星图重新实现，不是复制源码 |
| [Yuuyuko-uu/dsh-xingxi](https://github.com/Yuuyuko-uu/dsh-xingxi) | 悬停只亮邻居、越新越亮的新近度表达、镜头自动适配 | 前身 0.10.0 起的交互参考；v5 重新设计可视化，不宣称照搬其实现 |
| dsh-superAgent-yh（同作者） | 控制台顶部品牌行、浮动横向页签及留白体系 | 前身 0.48.0 起的外壳样式来源；v5 工作台按 DSH slots 与运行时主题重新实现 |
| [omdsh-dev/dsh-mnemon](https://github.com/omdsh-dev/dsh-mnemon) | 早年作为其记忆空间 Provider 的经历；分类型、按簇召回、经验与技能分层的早期思路 | 前身沿革；v0.11 起解耦、v5 不依赖它，且数据模型不兼容 |
| [libiwolve/dsh-experience-library](https://github.com/libiwolve/dsh-experience-library) | 程序性经验与陈述性记忆的区分；清单可见→触发读取→抽样验证的三层检验；空闲派活仅作调研 | v5 将经验独立为领域包并建立证据门槛，不表示实现了空闲派活 |
| [creativedswork/dsh-expmem](https://github.com/creativedswork/dsh-expmem) | 信任状态、取代关系只追加不改写；新近/重要/相关三因子讨论 | v5 以 GAM 修订、治理证据和状态迁移延续这些原则；未采用其打分实现 |
| [pk14742952-AD/dsh-host-rsi](https://github.com/pk14742952-AD/dsh-host-rsi) | L1/L2/L3 信号阶梯、未验证内容先隔离的取舍 | 前身反馈分层参考；v5 使用独立证据、stance 与 helped/hurt/neutral 结果，不沿用其分级实现 |
| [GIT121995/dsh-memory-gate](https://github.com/GIT121995/dsh-memory-gate) | “检索到 ≠ 注入”；用后反馈修正可信度 | v5 的 T0–T3 渐进披露、显式 open/read 与经验结果反馈的方向来源 |
| [superSizzzz/dsh-pitfalls](https://github.com/superSizzzz/dsh-pitfalls) | 现象/根因/解法的失败经验结构；“宁可空手也不给错答案”的阈值立场 | 前身失败经验与检索克制的参考；v5 以预算拒绝、证据与披露门槛表达同类立场 |
| [zilliztech/memsearch](https://github.com/zilliztech/memsearch) | memory → skill 自进化路线对照 | v5 睡后整理产候选/草案、不自动批准的方向参照，并非 v5 依赖 |
| [EvoMap/evolver-dsh-plugin](https://github.com/EvoMap/evolver-dsh-plugin) | 按证据级别评估策略，保留 outcome 与用后反馈 | v5 独立证据计数、真实结果与生命周期门控的概念来源之一 |
| [babushkai/jitrl-skill](https://github.com/babushkai/jitrl-skill) | JitRL 在 Claude Code 侧的形态说明：双索引、episode 加权、动态阈值、近似 logit 调整 | 前身召回研究的对照；v5 检索为独立实现，不宣称采用该算法 |
| [Phant0Meow/dsh-meow-memory](https://github.com/Phant0Meow/dsh-meow-memory) | 多层记忆与 lesson 分层、dream 整理调度思路 | 前身分层与睡后整理的启发；v5 的会话完成来源、候选隔离与独立领域包是重新实现 |
| [bugtakue/dsh-ronge-adaptive-skill-archive](https://github.com/bugtakue/dsh-ronge-adaptive-skill-archive) | 技能推荐、经验权重学习与探索配额的方向对照 | 方向参考；v5 技能管理是显式生命周期与来源披露，不宣称具备自动推荐或探索配额 |
| JitRL：Just-in-Time Reinforcement Learning | 状态抽象、折扣回报、非参数 critic、Â = Q̂ − V̂（[arXiv:2601.18510](https://arxiv.org/abs/2601.18510)） | 旧 `kernel.js` 排序的数学参考；v5 不再沿用旧 kernel、`engram_recall` 或其排序公式 |
| 前身 `dsh-exp-lib-provider`（同作者） | `exp-lib.json` 存储格式、反馈学习率、退休/取代语义的早期实践 | 历史沿革；v5 是全新 GAM/SQLite 数据底座，不提供旧格式兼容路径，也不做自动迁移 |

表中旧能力只作历史说明，不是当前能力宣称；v5 的实际能力、依赖与验证边界以本 README 上半部和验收文档为准。

### 历史沿革

1. `dsh-exp-lib-provider`：作为 dsh-mnemon 的记忆空间 Provider，只提供数据面。
2. `dsh-engram` 0.1–0.10：独立成引擎与控制台外壳两个插件。
3. `dsh-engram` 0.11 起：合并为单插件，与 dsh-mnemon 解耦。
4. `dsh-engram` v5：按重构总图在独立 `v5/main` 从空树重建，旧实现保留在 `archive/pre-v5/*` 与归档标签中。

## License

MIT。v5 内嵌第三方代码的许可全文与修改说明见 [engram-kernel THIRD_PARTY_NOTICES](packages/engram-kernel/THIRD_PARTY_NOTICES.md)、[PROVENANCE](packages/engram-kernel/PROVENANCE.md) 及 [engram-kernel 的说明](packages/engram-kernel/README.md)；仓库整体许可见 [LICENSE](LICENSE)。
