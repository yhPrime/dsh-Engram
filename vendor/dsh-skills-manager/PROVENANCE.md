# dsh-skills-manager 移植来源与修改记录

本目录是第三方代码 `@michengai/dsh-skills-manager` 的移植来源，不是本仓库原创代码。

- 上游项目：MichengAI/dsh-skills-manager（https://github.com/MichengAI/dsh-skills-manager，Apache-2.0）
- 版本：v1.5.19
- 上游 commit：`9441b8db0ae0771e675b859f9ac1892af889b85e`（tag v1.5.19）
- 获取方式：GitHub codeload tag tarball，SHA-256 `B9874490200168AB2E4D2C0BF1C7DDE95CC2B603021194C93E85B2D31117727D`
- 许可证：Apache License 2.0，全文见本目录 `LICENSE`；上游无 `NOTICE` 文件。
- 上游作者：MichengAI（https://github.com/MichengAI）。本项目与 MichengAI 无隶属或背书关系。

## 已复制的内容（逐字节与 v1.5.19 tag 一致）

- `src/`（28 个 TypeScript 源文件）
- `lib/`（15 个 esbuild 产物：14 个 Host 模块 + `client.js`）
- `locale/`、`assets/icon.svg`、`assets/icon.png`
- `package.json`、`tsconfig.json`、`cordis.patch.yml`、`scripts/build.mjs`
- `LICENSE`、`README.zh-CN.md`、`README.en.md`、`CHANGELOG.zh-CN.md`

## 未复制的内容

- `test/`、`.github/`、`pnpm-lock.yaml`、`pnpm-workspace.yaml`、`.npmrc`、`.gitignore`、`.gitattributes`
- `assets/brands/`、`assets/branding/`、`assets/screenshots/`（第三方品牌图标、横幅与截图；上游运行时代码不引用它们，本移植不携带）
- 其它语言的 README。

## Engram 侧的修改（Apache-2.0 §4(b) 要求的变更说明）

以下改动均为 dsh-engram 的适配，不是上游行为：

- 新增 `kernel/skills-manager-host.js`：从 dsh-engram 插件生命周期内挂载本目录 `lib/index.js` 的 `apply`；未修改 `lib/index.js` 本体。
- 新增 `tools/build-skills-manager-client.mjs`：把本目录 `lib/client.js` 的 `window.__ModuleLoader__.load({id:"@michengai/dsh-skills-manager",...})` 包装转换为 dsh-engram 客户端内的工厂 `__engramSkillsManagerFactory`，输出 `client/94-skills-manager.js`，由 dsh-engram 单一客户端条目调用其 `apply`。上游 `lib/client.js` 本体未改。
- `package.json`、`tools/build-release.mjs`：把本目录的运行时文件纳入 dsh-engram 发布包；补充 `fflate@0.8.3` 运行时依赖与第三方声明。
- `THIRD-PARTY-NOTICES.md`、`kernel/THIRD-PARTY-NOTICES.md`：登记来源、许可证与修改说明。

后续对 `src/` 或 `lib/` 的任何功能性修改都应在本节追加，并在被改文件头保留来源与修改说明。
