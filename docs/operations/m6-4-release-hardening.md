# M6-4 发布硬化记录（task-48，文档与 pack 复查）

> **日期：** 2026-12-26。**性质：** 私有开发树上的发布硬化；仅改文档并在隔离 scratch 重打包。**未暂存、未提交、未升版本、未 tag/push/publish、未改 GitHub。** **基线 HEAD：** `16b39148b503d15680c07dece7f1019cfaa511a1`。

## 1. 用户授权与裁定

1. 版本不升、保持现状：根 `0.0.0`（private）；25 个 workspace 包为 22 个 `0.1.0-k*` ＋ 3 个 `0.1.0-m*`，均保持原值 dev；发布版本留待用户发起发布时定。
2. 发布边界保持 `private:true` 全 25 包；本轮不 tag、不 push、不 publish、不改 GitHub；不读取凭据、不碰真实 profile。
3. 契约缺口接受为文档声明并登记 [release-known-gaps.md](release-known-gaps.md)，不另开代码或契约版本。
4. P2：文档类立即修（README 的 retry 边界、≈29% 分母、prototype 冻结措辞，以及 M6-3 旧段落历史标记）；代码级全部登记台账延后，不伪称已修。
5. Release notes/changelog 明确 S5 真实 provider/model、真实 UI、计费/tokenizer 等为 **UNPROVEN**；本批不执行真实发布。

## 2. 写域与实际变更

仅以下 8 个请求路径；未改源码、测试、版本、lockfile、依赖、导出或既有验收历史快照。证据仅写 `_tmp/m6-4/`。

| 路径 | 变更摘要 | 最终 SHA-256（本报告自身除外） |
|---|---|---|
| [README.md](../../README.md) | 当前状态改为 1176/1176、K0–K8+M0–M6/S4；包树补全 16 system/25 workspace 与默认 21 runtime 的区分；更新真实集成、私有 dev 边界、UNPROVEN 与 M6-4 文档入口；保留致谢/历史事实。 | `2bd88923b6812082d9d0dc093ca1a8ce700c90c4e71cc106ce516700abef4082` |
| [项目信息.md](../../项目信息.md) | 顶部新增 M6-4 当前交接（基线/分母/默认装配/裁定/P2/工作树纪律）；旧“当前交接”标为 2026-12-24 历史快照；未删旧证据；复核后明确版本模式为 22 个 k*＋3 个 m*。 | `210f9e16f1073a6dbb6b7ef9c36acc65f869eb68cd979ddc8797b861aae91cfb` |
| [dsh-engram README](../../packages/adapters/dsh-engram/README.md) | K8c-2 段加历史注记、把 dirty/unfreeze 与 propose 流标历史；同步 hot capture 已接线；重写 retry 措辞与真实 gate 失败后已扣卡不可恢复边界；charged-LRU；真实 provider/UI 留 UNPROVEN。保留 K8c-1 测试针脚。 | `5c58b61cd099f900ee8ca02a605de41c9ee2bc0d51a46c6e26a5b6e09833f516` |
| [disclosure-gate README](../../packages/system/disclosure-gate/README.md) | 旧 M3b/M3c “host wiring 仍 deferred/blocked”标历史并指向 M6-3；denominator 写明 5/17 vs 5/22；signed-ref 标点边界；prototype 非冻结的精确措辞；charged-LRU 与 deferred 边界链接。 | `225722e46b7fb9e16c86623f491b73b8fd35e726fdc34794939791590e4dec09` |
| [server-adapter README](../../packages/adapters/server-adapter/README.md) | 顶部阅读注记 + 同步旧 arity/默认 21-plugin/dirty shim 表述；保留 K8a 历史契约与全部测试针脚；指向 M6-3 的 out-of-band read 与 UNPROVEN。 | `9539a928b3a1b37cf51c8dc46c7b159d0c67fff149d16175c40538bd9e2f3b7f` |
| [CHANGELOG.md](../../CHANGELOG.md)（新） | 根级 `[Unreleased]` 开发态 changelog：Added/Changed/Fixed/Security/Documentation/Compatibility；无虚假版本号、日期发布或已发布宣称；复核后版本清单按实际 22 个 k*＋3 个 m*。 | `5767e4f3040dd97f162034492dcd1d98124c1943e929ac30284cb301e6ede57e` |
| [release-known-gaps.md](release-known-gaps.md)（新） | 权威裁定 + 文档已修 DOC-1…7 + 代码级延后 DEF-1…16 + 契约/导出/原型 CON-1…4 + 已闭合历史项 + UNPROVEN + 维护规则；复核后版本模式、根/workspace LICENSE 与 lockfile 显式/解析口径改为实测。 | `331c0734aaf710b720ebc94add031f5ca5858324a34095a36dbf4be274c45b25` |
| [m6-4-release-hardening.md](m6-4-release-hardening.md)（新，本文件） | 裁定、变更、只读核查事实、测试分母、pack 证据、边界。 | 自哈希不入正文；见 `_tmp/m6-4/logs/final-hashes.txt`。 |

受影响的 K8c-1 README 精确历史针脚仍全部存在；验证时第一次 `dsh-engram` 套件因替换掉 `"Not installed to the real desktop profile"` 字样而 1 fail。修复仅恢复该历史原文（未改测试），重跑 154/154、root 1176/1176。此项为文档校验已闭合，无遗留失败。

## 3. 只读核查要点

- [dsh-engram/src/index.js](../../packages/adapters/dsh-engram/src/index.js) `MANIFEST_ENTRIES` 恰 21 项，顺序与 dsh README Boot order 一致；`sleep-runtime` 为显式 opt-in。25 workspace = 这 21 项涉及的 runtime 包与其余基础/宿主包合计；`engram-kernel`、`engram-contracts`、`dsh-engram` 自身与 opt-in `sleep-runtime` 不计入默认 21。
- 25 manifests 全部 `private:true`、MIT，工作树均含 README/LICENSE。lockfile 的版本/license **25/25** 与 manifest 匹配，显式 name **23/25**（`engram-kernel`、`dsh-engram` 两项省略，按 workspace 路径解析后 25/25 一致）。静态 `files` allowlist 显式包含 README **25/25**、LICENSE **24/25**（唯一例外 `engram-kernel` 未列 LICENSE；其工作树 LICENSE 由 npm 自动打入实际 tarball，实际 25/25 含 LICENSE）。dsh-engram 的 `files` 为 10 项，npm 自动包含 package.json。无新增运行时/契约/依赖。
- [contracts/src/ports.js](../../packages/contracts/src/ports.js)：19 frozen descriptors、19 frozen method arrays；无 `auto-production`/`graph-organize`/`background-jobs` 行；`DISCLOSURE_GATE_CONTRACT` 仍 1.0.0、六方法。M6-3 四 own methods 是实例扩展，不在根公开导出/冻结原型成员表；已接受为文档声明（CON-1…3）。
- 静态源码搜索无 `Object.freeze(...prototype)`；M6-3 独立 review 已实测旧 prototype 方法默认 writable/configurable。真正冻结的是 contract descriptor/method arrays 与新增 own descriptors；本批只纠正文档，不改运行时对象。
- 未改 `.release/`、`备份/`、`origin` 远端、GitHub settings/releases、真实 `.dsh`/profile、凭据或旧版本 tags；`docs/API key/` 与 `docs/operations/k8c17-v3-disposition.md` 两项既有 untracked 未读取、未暂存。

## 4. 最终测试门禁

文档定稿后实际运行（Node v24.22.0；旧/新测试文件均未修改；命令退出码单独记录）：

| 套件 | 分母 | pass | fail | cancelled/skipped | exit |
|---|---:|---:|---:|---:|---:|
| disclosure-gate 全包 | 111 | 111 | 0 | 0 | 0 |
| server-adapter 全包 | 30 | 30 | 0 | 0 | 0 |
| dsh-engram 全包（含 K8c-1/K8a/K5b README boundary 等） | 154 | 154 | 0 | 0 | 0 |
| 根全量 `node --test "packages/**/*.test.js"` | **1176** | **1176** | **0** | **0** | **0** |

`git diff --check` exit 0（仅既有文件编码 CRLF 提示，无 whitespace error）；报告写入后复跑 8 个改动/新增文档的本地链接与行尾检查：**62 个本地 Markdown 链接、0 断链、0 尾随空白**。测试日志：`_tmp/m6-4/logs/{disclosure-full,server-adapter-full,dsh-engram-full,root-full}.log`。测试只写各自既有 mkdtemp/temp，不在仓库生成产物。

## 5. S4 npm pack / tarball 边界复查（仅 scratch）

运行环境：Node v24.22.0、npm 11.19.1。对自动枚举的 **25 个 workspace 包逐个在其显式目录**执行，绝不从根目录 pack，不触碰 `.release` 旧 tarball：

1. `npm pack --dry-run --ignore-scripts --json --pack-destination <repo>/_tmp/m6-4/pack`：25/25 exit 0；dry-run 后 `_tmp/m6-4/pack` 文件数 0，`packages/` 下 tgz 0，root tgz 0。
2. `npm pack --ignore-scripts --json --pack-destination <repo>/_tmp/m6-4/pack`：25/25 exit 0，仅 scratch 生成 25 个 tgz（之后对修正 README 的 dsh-engram 重新打包一次并重跑全部审计）。npm cache/log 全重定向 `_tmp/m6-4/npm-cache`，不使用网络/scripts。
3. 自写 `_tmp/m6-4/audit-pack.mjs`（仅 scratch 证据，不入库、不是发布物）对每包独立执行 `tar -tzf/-tvzf/-xzf`、byte hash 与元数据比对：
   - **25/25 PASS，`allIntegrityOk:true`，`failures:0`；** 总 tar 字节 **464,753**，总成员 **185**（含各包 package.json 与 npm 自动包含的 LICENSE/README，非仅 allowlist 预估）。
   - 每包成员实际集合 == `npm pack --json` 的 files，tarball 内均 `package/…`、正斜线、无绝对路径/`..`/重复条目、仅普通文件、无链接/越界；无 `test(s)`、`node_modules`、`.git`、`_tmp`、`.release`、`备份`、docs、日志、DB、map、jsonl、tgz、env、key、pem 或 API key 命中。
   - 每个 tarball 的 npm `shasum`（SHA-1）与 `integrity`（SHA-512）独立复算一致；解包后逐文件 SHA-256 与真实工作树对应文件一致。
   - 证据：`_tmp/m6-4/logs/pack-audit.log`、`pack-audit-result.json`（含每包 tar sha256、大小、成员与文件 hash）、`packed/*.log`。
4. **重点产物 `dsh-engram@0.1.0-k8.0`：** tar 127,632 bytes，SHA-256 `38ff566e722b180b75e1bff91bfa16036d036eea6c6c408212cf9e53bd7c8123`，11 成员：`LICENSE`, `README.md`, `package.json`, `plugin.js`, `host-plugin-core.js`, `host-hooks.js`, `host-skill-provider.js`, `external-skill-manager.js`, `client.js`, `cordis.patch.yml`, `src/index.js`。未含测试、内部 docs、`_tmp`、密钥、旧 `.release` 或 tarball；README 是本次更新后的版本。其余 24 包逐包哈希/成员见结果 JSON。
5. **临时闭包安装冒烟：**仅将上一步从 25 个实际 tarball 解包的 payload 复制到 `_tmp/m6-4/closure/node_modules/<name>`（无 workspace junction/symlink、不写全局 npm、不联网），用 `createRequire` 核对 25 个包全从该 closure 内解析；运行 `dsh-engram/core` 的 `createEngramRuntime({dataRoot: scratch})` exit 0：`packagesResolvedFromClosure:25, serviceCount:21, servicesFrozen:true, hasAutoProduction:true, hasBackgroundJobs:true, hasGraphOrganize:true, disclosureStatus:true`。这验证 tarball 闭包可启动自持内核；不等于真实 provider/S5，也不表示已安装到真实 DSH profile。证据 `_tmp/m6-4/logs/{closure-prepare,closure-smoke}.log`。
6. 收尾：仓库工作树没有新增 tgz/解包目录/测试残留；全部 25 tgz、解包副本、closure 与 npm cache 仅位于被忽略的 `_tmp/m6-4/`，不入库、不发布、由 lead 最终清理或留作证据。真实 `C:/Users/yh/profiles` 保持不存在；真实 `.dsh` 未被本任务写入。

## 6. 结论与未验证边界

- **本批 scope P0/P1：0。** 最终 affected/full/root 全绿、pack 复查与闭包冒烟通过；没有新增代码级产品缺陷被声称修复或引入。
- **已登记但未修：**代码级/覆盖/性能/输入边界的延后项按台账 DEF-1…16 保持 OPEN/DEFERRED；文档类 DOC-1…7 已在文档层面关闭；契约缺口 CON-1…4 接受为声明。本轮是发布硬化，不是代码修复批次。
- **未发布：**没有生成或提交 release tag、没有推送 commit、没有 npm publish、没有 GitHub Release/资产/设置变更，也没有读取或修改真实 profile/API key。`.release/` 旧版历史未触碰；版本号/lockfile 未改。
- **UNPROVEN：**S5 真实 provider/model/网络/凭据/计费/tokenizer 准确性与真实浏览器或 desktop 的每交互路径；S4 scripted adapter 仅证明隔离实时宿主进程的注入、持久消息、主循环请求进入点与元数据观察，不是外部收款/语义采用证据。也未知其他 OS/Node/npm 版本的真实 pack 差异、真实发布 registry 行为与长时稳定性。
- 本报告与 [release-known-gaps.md](release-known-gaps.md)、[CHANGELOG.md](../../CHANGELOG.md) 是开发态文档，不构成发布公告；实际发布必须由用户另行授权版本/产物/动作。

## 7. 独立复核后的纯文档措辞修正

独立复核结论为 scope P0/P1=0，仅登记两项非阻断文档口径 P2；lead 授权提交前在同写域微调，按实测修正：

1. **版本模式按实际拆分。** 版本不升、保持现状：根 `0.0.0`；25 个 workspace 包为 22 个 `0.1.0-k*` ＋ 3 个 `0.1.0-m*`，不改任何 manifest/lock。修正 [项目信息.md](../../项目信息.md#L10)、[CHANGELOG.md](../../CHANGELOG.md#L43)、[release-known-gaps.md](release-known-gaps.md#L7) 与本文 §1；不再用 `0.1.0-k*` 概括全部 25 包。
2. **打包/许可/lock 口径改为实测。** 显式 `files` allowlist：README **25/25**、LICENSE **24/25**（唯一未显式列的是 `engram-kernel`；其工作树有 LICENSE，由 npm 自动打入实际 tarball，实际 **25/25** 含 LICENSE）；各包工作树均含 README/LICENSE。lockfile 版本/license **25/25**、显式 name **23/25**（`engram-kernel`、`dsh-engram` 由 workspace 路径隐含，解析后 **25/25** 一致）。同时把台账的“根包 MIT”限定为 25 manifests 均 MIT、根仓库随附 MIT LICENSE（根 manifest 无 `license` 字段）。修正 [release-known-gaps.md](release-known-gaps.md#L7)、其 CON-4 与本文 §3。

本修正只触达 项目信息、CHANGELOG、release-known-gaps、本报告四个非打包文档；不含任何 workspace 包文件，故既有测试结果与 25 个 tarball 的字节/哈希证据不受影响，按 lead 指示不重跑测试或 pack。最终八文件哈希由 `_tmp/m6-4/logs/final-hashes.txt` 重新采集。
