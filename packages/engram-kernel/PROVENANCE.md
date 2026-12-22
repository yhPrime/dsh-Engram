# engram-kernel 来源与修改记录（K0）

日期：2026-12-22。只读来源是本机安装的 DeepSeek Harness Desktop 分发包 `app.asar`，没有从网络下载源码，也没有修改宿主文件。

## @deepseek-ai/cordis 4.2.1（MIT）

- 来源文件：`resources/app.asar/dsh/node_modules/@deepseek-ai/cordis/lib/index.js`
- 版本：`4.2.1`，作者 Shigma；上游包描述仓库 `vendor/cordis`（`github.com/deepseek-ai/deepseek-harness`）。
- 源文件：67,909 B / SHA-256 `29cb37b11d6eda370d8feae82f45a13c2f0b2f886a084e8da67984cb81f55212`。
- 上游 LICENSE：1,071 B / SHA-256 `034fb52b1d57360ecbae6cb1632a88f86fd7c3d3f5631a5f082710203dda0be7`（完整文本在 `THIRD_PARTY_NOTICES.md`）。
- 复制后位置：`src/vendor/cordis-core.js`，69,109 B / SHA-256 `1a88369c97b5b193aeed7d5a5bf018713bc42ce6cb32d6089c3a10273ab19429`。

### 对上游文件做的改动

1. 删除顶部 `import { defineProperty, hyphenate, isNullable } from "@deepseek-ai/cosmokit";`。
2. 在文件顶部内联这三个函数及 hyphenate 所需的 `tokenize()`；实现来自下节。
3. 加文件头说明与 MIT 归属。
4. 其余 Cordis 语义没有改动（通过复制全文再仅替换 import 行实现）。

只复制 `cordis` 包本身；没有引入 loader/include/CLI、`@deepseek-ai/dsh-*`、Agent/Session/Preset/Client host 层。Cordis 核心的 event/logger 仍随 Context 保留，这是 `cordis` 核心包的一部分。

## 内联的 @deepseek-ai/cosmokit 1.10.1 辅助函数（MIT）

- 来源：`resources/app.asar/dsh/node_modules/@deepseek-ai/cosmokit/lib/index.js`（17,160 B / SHA-256 `ba44c0871656e4c7cac2c3c8a2ff644e0d2eb9d6bda7f6355866d686d513268e`）。
- 版本：`1.10.1`，作者 Shigma；只内联 `defineProperty`、`isNullable`、`tokenize`/`hyphenate`，没有引入 cosmokit 包作为运行时依赖。
- LICENSE：MIT，Copyright (c) 2021-present Shigma；完整文本在 `THIRD_PARTY_NOTICES.md`。

## 自有的部分

`src/kernel.js`（Kernel/PluginHandle 生命周期、健康、取消与超时）、`src/capability.js`（独占槽与 shadowed/切换/回退）、`src/contract.js`（版本与通用契约登记）、`src/switch-manifest.js`（清单校验）、`src/audit.js`（内存审计）以及 `test/` 的 K0 测试均由本项目编写。
