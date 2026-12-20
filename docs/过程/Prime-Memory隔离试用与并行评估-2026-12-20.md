# Prime Memory 0.36.6 隔离可行性试用报告

- 代理：`prime-eval`（父代理 `lead`；tree `tree-976c0cf381ebfa0c`；分配 m00002）。时间：2026-12-20 17:27–17:37 +08:00。
- 仓库：`dsh-engram` HEAD `b41d9a01683f71bb58f402ed6814859bde366953`，分支 `dev`。本代理**未修改仓库文件、未 commit、未 push、未安装到真实 profile**。收尾只读 `git status --short --untracked-files=no` 显示 `client/93-composer-assist.js`、`kernel/rules/rule-service.js`、`ui/api-m4.js` 有改动；它们是同一工作区并行成员的改动，不是本代理产生。
- 结论：**有条件建议作为可选上游依赖做下一阶段小规模并跑试验；不建议现在整仓迁移、设为默认或立刻停用我们的记忆内核。** 安装、原生分词、sqlite-vec、真实 DSH 0.3.0-rc.4 装载及 Prime 自有 SQLite 的 L1 FTS/向量读写均有实证；但真实对话的 L0→L1→L2/L3、pre-step 实际注入、真实 embedding/LLM、双方同宿主并跑均未执行。

## 1. 可得性、体量与原生依赖

| 项目 | 实测 |
|---|---|
| registry / 版本 | npm registry（本次解析到华为镜像）`dsh-prime-memory@0.36.6`，MIT；tarball 大小 9,497,028 B，解包 17,313,702 B，715 个文件；shasum `128e35ec933a20a9c7bdadb175a6e76446396935`；integrity `sha512-dhcYKANDSf1SzJFv6+kDN/kjMV/GHYqX9VIaNecNqNVQsE+tp8+bILBP86sFH/qAkWgsokEQ1qfYAkyARgXcfQ==` |
| 声明 | `type:module`, `main:dist/index.js`；`engines.node >=22.16.0`，`engines.dsh >=0.1.0-rc.2 <0.4.0-0`；本机 DSH `0.3.0-rc.4` 在范围内，运行时 Node `24.22.3`，离线探测 Node `24.22.0` |
| 依赖 | `@deepseek-ai/schemastery ^3.18.4`、`@node-rs/jieba ^2.0.2`、`dsh-reference-session-collector >=0.2.13 <0.3.0`、`sqlite-vec 0.1.9`、`undici ^7.29.0`；多个 `@deepseek-ai/*` 为 peer；无 install/postinstall 脚本 |
| npm 隔离安装 | 在 trial `install/` 用独立 package.json 执行 `npm install --omit=dev --no-audit --no-fund --foreground-scripts --loglevel=http`，exit 0（约 20.3 s），added 12 packages；整个 `install/` 实测 39,447,828 B |
| 实际落地版本 | `dsh-prime-memory 0.36.6`、`@node-rs/jieba 2.0.4` + `jieba-win32-x64-msvc 2.0.4`、`sqlite-vec 0.1.9` + `sqlite-vec-windows-x64 0.1.9`、`@huggingface/tokenizers 0.1.3`、`dsh-reference-session-collector 0.2.28`、`undici 7.30.5`、`@deepseek-ai/cordis 4.2.1`、`schemastery 3.20.1`、`cosmokit 1.10.1`、`@standard-schema/spec 1.1.0` |
| 原生文件 | 预编译 `jieba.win32-x64-msvc.node` 1,172,480 B（附带中文词典 5,071,843 B）；`vec0.dll` 289,280 B。无需本地编译。离线 Node 24.22.0 可加载分词并对中文实际切词；`vec0 v0.1.9` 在 `node:sqlite` 的 `DatabaseSync(...,{allowExtension:true})` 下实际加载、建表并做余弦距离计算。 |
| 真实 DSH 安装 | 用 `DSH_HOME=trial\dsh-home` 和已安装 CLI：先从自带 `web` 模板创建隔离 profile `prime-trial`（exit 0），再 `dsh plugin --profile prime-trial add dsh-prime-memory@0.36.6`，exit 0；pnpm 显示 `Packages: +11`、`dsh-prime-memory 0.36.6`。随后 `--dump-config` exit 0，出现 `# == dsh-prime-memory` / `- id: dsh-memory` / `name: dsh-prime-memory`。 |
| peer 警告 | 该 pnpm 安装记录 `[WARN] Issues with peer dependencies found. Run "pnpm peers check" to list them.`；未展开具体 peer 清单，属未解决细节。独立 npm 结果不包含完整宿主 peer；真实 DSH 装载成功说明本宿主已有主要运行服务，但不等于所有 peer 完全满足。 |

关键包元数据、npm 安装日志、DSH 插件安装日志分别保存在 `out/npm-view-0.36.6.json`、`out/install.log`、`out/dsh-plugin-install.log`。

## 2. 实际验证层级（强证据与边界分开）

| 层级 | 状态 | 证据 |
|---|---|---|
| 包下载、校验、隔离解包 | **完成** | npm metadata integrity 与下载记录；装树已随后清理 |
| 纯 Node import 整个插件入口 | **预期失败，非产品缺陷** | 沙箱只有包依赖、没有宿主 peer；首行 `Cannot find package '@deepseek-ai/dsh-home-paths' imported from ...\node_modules\dsh-prime-memory\dist\config.js`，见 `native-offline-probe.json` |
| 原生分词与 sqlite-vec 离线函数 | **完成** | `native-probe2.json`：`Jieba.withDict(dict)` 切分“隔离试用记忆蒸馏，验证分词器。”得 8 个词/标点；Prime 自己的 `dist/util/tokenizer.js` 的 `jiebaCut('隔离试用记忆蒸馏')` 得 `隔离/试用/记忆/蒸馏` 4 词；`vec_version=v0.1.9`、`ddl=true`、self cosine distance `0` |
| Prime 自有存储模块离线装载 | **完成** | 从落地包直接 import `dist/store/sqlite.js`，得到 `{MemoryDb,isZeroVector,vecToBuffer}`；无宿主 peer 阻塞；仅打开 trial 下 `out/probe-db` 合成 SQLite |
| Prime L1：FTS 写入/检索 | **完成** | `MemoryDb(db,0).init(null)`：degraded=false、ftsSearch=true、vectorSearch=false；写入合成中文 L1 `probe-l1-0001` 成功，`countL1=1`；FTS 查询返回同一 id/content。见 `prime-store-offline-probe2.json` |
| Prime L1：向量写入/检索 | **完成（合成 4 维向量，不是 embedding 模型）** | `MemoryDb(db,4).init({provider:'synthetic-probe',model:'constant-4d',dimensions:4})`：vecLoaded=true、vecTablesReady=true、vectorSearch=true；`Float32Array([1,0,0,0])` upsert 成功，`countL1=1,countL1Vec=1`；同向量查询返回 id `probe-l1-0001`, score `1` |
| 真实隔离 DSH 启动与插件激活 | **完成（最小真实宿主装载）** | 后台启动 `dsh prime-trial --no-open --port 0 --host 127.0.0.1`，约 9 s 后得到临时回环地址；观测到日志后终止 job，端口已关闭 |
| DSH 宿主内 tokenizer / SQLite / 工具 / 状态 API | **启动期完成** | 实际运行时日志见 `prime-runtime-memory.log`（22 行）：分词器 jieba+CJK 二元组；图谱表就绪；数据目录为 trial `dsh-home\memory`；`检索: FTS=true 向量=false`（embedding 未启用，自动回退 BM25）；注册 memory_search/conversation_search/memory_read_scene/memory_receipts/图谱工具及高权限工具；状态 API `POST /dsh-memory/rpc/<method>`；日志称“L0~L3 分层蒸馏记忆插件就绪（L1 记忆 0 条 …）”。这是**初始化就绪**，不是流程跑通。 |
| 真实渲染的一轮对话：L0 捕获→L1 抽取/蒸馏→L2/L3 | **未验证** | 没有任何真实 conversation/turn；日志仅表明服务初始化，L1 为 0 条。离线探针只直接调用 `upsertL1/searchL1*`，没有走捕获、抽取、脱敏、蒸馏、worker 队列或模型路由 |
| pre-step 真注入 / 双插件并跑 / token 统计 | **未验证运行时；仅静态源码结论** | 只装并启动 Prime，本代理没有把 dsh-engram 装进隔离 profile。两侧 hook 的存在与注入形态来自落地 dist/仓库源码 |
| 真实官方模型调用、真实 embedding、成本/质量 | **未验证；真实模型调用 0 次** | 未读取/使用 repo `key.txt`，未复制真实凭据。启动日志默认蒸馏路由 `deepseek-official/deepseek-flash`，但没有触发蒸馏 |

补充：启动日志实际提示 `[warn] [memory] settings 服务无可用的 register/installSection API,记忆模式开关降级为恒开`；还提示 hybrid 需要向量能力时回退 keyword(FTS5 BM25)。因此本宿主上 Prime 的 default recall/capture/distill 为 true，且“设置里关开关”可能不可依赖，后续应验证通过 profile/config 禁用插件或关闭档位。

### 2.1 探针失败/API 使用注意事项（非产品缺陷证据）

- 首次用 `new DatabaseSync(':memory:').load(...)` 直接加载扩展报首行 `extension loading is not allowed`。按 Prime 自己的加载方式，在 `allowExtension:true` 下 `enableLoadExtension(true)` → `sqliteVec.load(db)` → 关闭后成功。真实 `MemoryDb` 内部采用该模式。
- 首次向量探针错误地把普通 JS `number[]` 当向量传入，收到日志警告首行 `L1 upsert 失败(非致命)id=probe-l1-0001: The first argument must be of type string or an instance of Buffer, ArrayBuffer, or Array or an Array-like Object. Received undefined`；随后向量检索也因同因返回空。根因是包的 `vecToBuffer` 期望 typed array/Float32Array；生产 embedder 输出 Float32Array。改为 `new Float32Array([1,0,0,0])` 后写入/检索通过。首次原始结果保留在 `prime-store-offline-probe.json`，成功重跑为 `prime-store-offline-probe2.json`。
- 试错中 `@node-rs/jieba` 的默认导入形式/不带词典的调用并非其可用 API；`Jieba.withDict(dict).cut(...,true)` 验证成功。Prime 自带 tokenizer 模块封装可直接工作。
- 隔离 DSH 启动时 `.credentials.yaml` 仅由宿主生成于 trial `dsh-home`；未读取、未复制，随目录删除。原始启动日志含临时 access token，仅保存脱敏后的 `dsh-boot-sanitized.txt`（`dsh web: http://127.0.0.1:56501/?[REDACTED]`），原始日志已删。没有真实 profile 凭据被读取或复制。

## 3. 与当前 dsh-engram continuity/recall 若要并跑的具体冲突点

1. **双注入 owner（默认就可能发生）。** Prime `dist/hooks/recall.js` 注册 `agent/pre-step` 并带 `{prepend:true}`：`await next()` 后若决定未被 reject、启用 recall、且决策消息中存在真实 `source.kind==='user'`，就查询并构造 `<relevant-memories>` 的 user-role 合成消息，`source:{kind:'plugin:memory',form:'recall'}`，最终把该消息前置到 `decision.messages`。我们的 `kernel/passive-recall.js:699` 同样 await next()，随后由 `applyPassiveMessage`（:660-666）`decision.messages.push(message)` 将 `source.kind='engram-passive-recall', form='inject'` 的 user-role 返回合成消息**追加**在末尾。双方默认：Prime 启动日志 recall=true；我们 settings 默认 `passiveRecall:'on'`、`passiveRecallMemory:'on'`。因此同一新用户步可能同时收到 Prime 前置的 `<relevant-memories>` 与我们末尾的召回消息，各自命中同一事实时会重复注入、膨胀上下文/成本并可能给模型冲突指令。
2. **去重不互通。** Prime 只按自己的注入 id/source 去重，我们按 `source.kind==='engram-passive-recall'` 与自身 fingerprint/seen-id 去重；不会识别对方消息。两边都在 `await next()` 后从 `payload.messages` 取查询（不是从对方返回的 decision）所以静态上未见立即互递归；但真实 hook 顺序、宿主合并 `{prepend:true}` 与追加的结果必须运行时验证。
3. **更多注入面重叠。** Prime 还有其他 pre-step hooks：`slot-recall.js:69`、`skill-recall.js:75`、`obsolete-notice.js:41`，并注册 `memory:profile` systemPrompt.context（order 510）。我们注册 `exp-lib` prompt.section（order 160，renderHint），skill catalog 也走 pre-step；我们的 continuity 默认关，若启用会在 `kernel/continuity/assembler.js:493/:758/:793/:820` 追加 rules/memory/associations/clarifications 多条消息。双方同时打开则记忆、技能/槽位与系统级稳定档可能同时占用 prompt。名称/order 不同，未证实覆盖或因同名抛错，倾向“共存但双份”。
4. **捕获/蒸馏与后台模型成本重叠。** Prime 默认 capture/distill=true，有自己的后台 worker、模型路由 `deepseek-official/deepseek-flash`；我们默认也有自动记录（agent/turn-stopping）、GAM consolidation（以及可选的 continuity assembly）。若都留默认，会话内容可能被两套系统分别捕获/整理并都调用 LLM：成本、延迟、配额、数据保留/删除边界不一致；两侧召回来源不同还可能造成检索结果冲突。真实调用的成本/质量本次未测。
5. **工具命名不同但心智竞争。** Prime 注册约 24 个 `memory_*` 工具（如 memory_search/conversation_search/memory_read_scene/memory_graph*/memory_ruminate*/memory_receipts/conflicts 等及技能/槽位工具）；我们为 `engram_*`。没有名称冲突，但模型面对两套检索/写入 API，可能混用、重复写入或选错权威来源。
6. **数据目录独立，不等于单一记忆源。** Prime 运行时实测默认 `$DSH_HOME\memory`（`memory.db`、`memory.log`、`records/`、`scenes/`）；我们设置 `$DSH_HOME\engram\settings.json`，默认数据 `$DSH_HOME\.exp`（可由 config.dataDir / ENGRAM_DATA_DIR 覆盖）。无共享表/schema，短期数据不会互相污染；但同一 DSH_HOME 有两个凭据无关库需分别备份、迁移、清理与授权删除。模型在同会话同时看到两库结果时需明确哪个是权威、不可互相声称已同步。
7. **宿主依赖/启用条件不对称。** Prime `dist/index.js` 硬 `inject=['llm','tools','systemPrompt','connection','webServer']`，并要求可用 LLM 与（默认）后台 worker；我们的 UI/webServer 部分是可选的 `ctx.inject(['webServer'])`，且核心可离线降级。Prime 在无 webServer/connection/llm 的 headless 或精简宿主可能根本不激活；本次只在自带 `web` 模板的隔离 profile 验证了启动。其 `dsh.bundle.patch` 自动插入 `id: dsh-memory,name:dsh-prime-memory`；配置覆盖用顶层同名 patch，键整体替换非深度合并，错误嵌套/重复 id 可能加载失败，后续不能与我们的 `cordis.patch.yml` 随意手工合并且假设并存。宿主版本虽满足声明范围，启动仍出现 settings API 降级 warning。
8. **运行环境/ABI/peer。** DSH 0.3.0-rc.4 内置 Node 24.22.3；离线探针 Node 24.22.0。Prime 声明 Node>=22.16；我们仓库 engines 要求 `>=24.22.0 <25`，二者在本机兼容。Prime 的 jieba 预编译在真实宿主启动时已加载；sqlite-vec 只在独立 Node 探针加载，真实宿主因 embedding 未启用没有加载向量扩展，不能宣称宿主内 vec0 ABI 已验证。DSH pnpm 报 peer 警告，宿主自带 @deepseek-ai 包与隔离 profile 内 cordis/schemastery 副本是否版本错配未详查。

## 4. 建议：可选依赖试点，而非立刻换内核

**Go（有界、可选、默认关闭）**：把 Prime 0.36.6 当作独立可选 bundle/上游依赖做隔离并跑评估；采用 npm 依赖+锁定 integrity，不 vendor 其巨大源码树。理由：在真实目标 DSH 版本能装载、原生依赖能工作、存储层中文 FTS 与向量实测可用；它提供成体系的自动记忆，补足我们目前被动召回/continuity 的潜力。

**No-Go（当前）**：直接全仓迁入 Prime、把它设为所有用户默认、删除我们的记忆实现。依据仅到“能启动+底层可写读”，端到端捕获/抽取/注入/真实模型质量/成本/双方并跑均空白；而且默认双注入、双 LLM、双存储会立即产生可预见重复。

若下一阶段试验确认 Prime 胜出，预计需要停用/让位的我们的代码面：
- **首先**：关闭我们的 `passiveRecall` 用户消息注入（`kernel/passive-recall.js`，含 memory 召回），否则与 Prime recall 双 owner。或者在配置中显式关闭 Prime recall，只留一边，不能两边默认 on。
- **捕获侧**：若 Prime capture+distill 接管，停用我们在 `agent/turn-stopping` 的自动记录与 GAM consolidation/相关后台抽取，避免双写双调用；先比对隐私脱敏、用户可撤销性和删除语义再决定长期切换。
- **提示面**：评估让出我们的 `exp-lib` prompt.section；continuity 的合成消息保持 off，若试 continuity 则需和 Prime 的 `memory:profile`/slot/skill/obsolete 注入统一预算、优先级和归属，不能简单全开。
- **可暂留**：我们的 `engram_*` 显式工具、项目规则/审计/我们的独特工作流保持；但需测模型在双工具集下的选择准确率，必要时隐藏重复的通用检索工具，只保留 Prime 无的能力。不要在没有 parity 数据前删除整个 dsh-engram。

下一阶段必须补的验证（建议同一隔离 trial、限制日志脱敏）：
1. 真正同宿主并跑（隔离 profile 同时装两边），合成种子数据分别放各自 DB，跑若干轮无敏感合成对话；抓 pre-step 决策结构、注入顺序/条数/token/重复率，验证 `{prepend:true}` 与 push 的先后和模型实际看到内容。
2. 验证 Prime 的 settings 恒开降级能否通过配置档位关掉；确认要停用哪方的 recall/capture/consolidation 以及如何切换/回滚。
3. 实际触发一轮 L0→L1（再 L2/L3），检查脱敏、worker、DeepSeek official route、耗时、token/成本与失败降级；若调用真实模型，只用明确授权的极短合成样本并隔离环境变量，不能落盘/记录 key。
4. 配置真实 embedding provider 后，在真实 DSH 宿主验证 sqlite-vec 扩展加载、维度、重嵌与向量/混合检索；本次只有合成 4 维探针。
5. `pnpm peers check` 明细、升级到 DSH 0.4 前兼容性、数据导出/删除/备份、性能与上下文预算。

## 5. 失败/偏差、清理与未清残留（必须披露）

- **范围偏差：DSH 插件安装用了默认全局 pnpm 内容寻址缓存。** 虽然 `DSH_HOME`、profile、数据库、TEMP 全在 trial，但 `dsh plugin add` 的 pnpm v11.28.5 写到 `C:\Users\yh\AppData\Local\pnpm\store\v11`（日志明示 store path；reused 6/downloaded 5）。收尾只读测量该 store 中 mtime 晚于 2026-12-20 17:31:00 的文件：383 个、这些文件大小合计 30,958,664 B；其中包含既有 `index.db`（22,003,712 B，只是被修改，并不代表新增这么多），其余为散列内容文件。此目录是共享全局 store，**未删除或篡改**，因为不能安全区分原有内容/其他 profile 依赖；属于本代理造成的未清理外部残留，可能与真实环境其他 pnpm 使用共享条目。下次应显式把 pnpm store 指向 trial（不要只设 TEMP/DSH_HOME）。独立 `npm install` 已强制 `npm_config_cache=trial\.npm-cache`，没有写全局 npm cache。
- **操作事故：一次 PowerShell 对只读自动变量 `$home`（大小写不敏感）赋值未生效。** 该检查命令误列了 `C:\Users\yh` 顶层名称并启动了递归只读文件枚举；发现后立即终止后台作业（`pwsh-2f81d2b93ee44741`, 状态 killed）。没有保存该输出到报告，没有打开/复制真实 `.dsh`、真实记忆或凭据，也没有任何向用户主目录的写入；但命令可能短暂看过用户主目录的项目名称，属超出授权范围的只读 listing，应如实告知。此后均用 `$trialDir`/`-LiteralPath` 限定 trial。
- 真实 profile `C:\Users\yh\.dsh` 未被本代理作为写入目标；模型调用 0，repo key 未读取。关闭 Prime worker/后台线程通过终止整个隔离 DSH 进程树完成，端口 56501 已无监听，DSH job `pwsh-de8284b0b3fb4917` 状态 killed；无本代理拥有的残留进程。
- 清理首次 PowerShell `Remove-Item -Recurse` 删 `.npm-cache` 时出现 `目录不是空的`；改用 .NET 递归删除成功。此为实现工具差异，不是包问题。最终 trial 顶层只剩 `out/`。
- 已删除大缓存/安装树：`install/`（39,447,828 B）、`pkg/`（解包+下载 tarball 约 26,810,730 B）、`.npm-cache/`（25,603,336 B）、`dsh-home/`（40,104,783 B，含隔离 profile node_modules、SQLite、宿主仅生成的隔离凭据文件）、`out/probe-db/`（966,656 B）；并删原始含 token 启动日志、原始 profile dump、大 pack 清单、空 stderr 日志。清理前 trial 各项大小合计约 131 MB，未接近 1.5 GB 上限。清理后 `out/` 共 47,977 B（含本报告前），无安装树/数据库/缓存/进程剩余。
- 未清理外部残留仅前述全局 pnpm store 的修改；未发现其他写外盘行为。

## 7. Lead 独立复核与归档（2026-12-20）

- 本报告是 prime-eval 的隔离试用交付；Lead 独立核对了归档中全部 12 个文件的名称、字节数和 SHA-256，与 `sha256.json` 一致；对脱敏输出做了常见密钥形态扫描，0 命中。复核时 trial 顶层只剩 `out/`，无本试用残留进程、56501 无监听，D 可用约 195.09 GiB。
- 结论按实绩收口：**完成的是隔离安装、真实宿主激活与存储层离线探针；未完成真实轮次端到端记忆功能，也未和 dsh-engram 同宿主并跑。** 因此保留为可选上游依赖候选，下一阶段须单独授权真实并跑、真实捕获/注入、成本与删除边界验证；不迁移整仓、不设为默认、不删除现内核。
- 必须一并保留的偏差：试用的 `dsh plugin add` 写入了共享全局 pnpm store（只读测得该时段 383 个文件、文件大小合计约 30.96 MB，其中既有索引只是被修改），未擅删共享缓存；一次误用 PowerShell `$home` 仅造成短时只读的主目录顶层/递归列举，无保存、无复制凭据、无写入，已终止并在此披露。后续隔离 profile 命令须同时重定向 pnpm store。

## 6. 脱敏证据文件（收尾 hash 见同目录 `sha256.json`）

| 文件（均在 `D:\DSH-data\tmp\lead-prime-trial\out\`） | 字节 | SHA-256 |
|---|---:|---|
| dsh-boot-sanitized.txt | 45 | f3ef6abf5b23989fa3f413041839aee01e97a6f57fcf09b8f0153eb8c2f5edec |
| dsh-plugin-install.log | 983 | 6adcf48c16c511fc8ef417db2b2f6f70824197e52f66ca594a0c47729975ba86 |
| install.log | 10273 | fb53bdd38e8527eb39f7aedb47d806b8de1ac28e3421b34b7b8563230e193020 |
| native-offline-probe.json | 2297 | 38c1275e62a37100fc4ff53d8d3ef7b19fcf65b10072bc1f535f69889b367fc5 |
| native-probe2.json | 840 | 0a24610aa46c1a402101545cdbf5301de35cf36e20f59ee3f66d7e5801d46f4d |
| npm-view-0.36.6.json | 21829 | ff14cc63fcb159bb10342d8e37a2fd27c691b8d269a3905066ab6d5968d21016 |
| prime-runtime-memory.log | 2735 | bbebcff6dda64d808b6c54d73bee1fca4ff773153b9858a928cedbe9256137e3 |
| prime-store-offline-probe.json | 4645 | 0bfc3b01f8d5015b065db9b30caba40988426a054169ba4df53b7a825823e23f |
| prime-store-offline-probe2.json | 4330 | d3c41f92c59bd31b9cd9e3459007a800e52aff493cf1776b7c518c2f300c066a |

说明：`native-offline-probe.json` 与 `prime-store-offline-probe.json` 保留首次/纠偏证据，不含真实凭据。`npm-view-0.36.6.json` 是公开 registry 元数据。未附带原始 DSH dump、原始带 token 启动日志、真实 profile、凭据、repo key。结构化同内容见 `summary.json`；收尾对全部保留文件重新计算的 SHA-256 在 `sha256.json`。
