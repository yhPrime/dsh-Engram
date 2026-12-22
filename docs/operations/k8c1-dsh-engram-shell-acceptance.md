# K8c-1 验收记录：dsh-engram 默认总装壳

- 日期：2026-12-23。起点 2f0417e（K8b 完成，775/775）；计划 2e562c5；基线 3f6d4d5；修复 2a79af1；对抗/边界 50e3a97；本文档随后提交。
- 状态：**K8c-1 默认总装壳完成；K8 仍进行**。真实 DSH bundle manifest/client.js/hooks/tools/routes/slots/locale/theme 与官方 skill opt-in 仍待 K8c-2；本壳不是已安装插件。

## 1. 交付

- 新包 packages/adapters/dsh-engram（dsh-engram 0.1.0-k8.0）：导出 createEngramRuntime, EngramShellError, ENGRAM_SERVICE_NAMES。无 DSH import、无网络/定时器、无真实 profile/data 访问。
- dataRoot 必填非空字符串；options getter 快照一次；缺/空/非字符串→SHELL_INVALID_CONFIG，不创建内核、不写目录。
- 默认总装顺序：sqliteStore→contentFs→schemaRegistry→gamGraph→writeGate→governance→featureSwitches→memoryPack→experiencePack→skillPack→embeddingLocal→indexEngine→disclosureGate→sleepRuntime→viewApi→uiShell→commandApi→serverAdapter→clientAdapter。全部 whenReady。
- 返回 {kernel, services, dispose}: services 为 19 个现有服务的 frozen 映射；dispose 共享同一 promise（并发 await 任一调用均等待内核清理完成；失败后重复调用原错重抛），不删调用方 dataRoot；失败总装会 dispose 原错重抛。
- embeddingConfig/disclosureConfig/sleepConfig 仅 undefined→{}；显式 null 透传由对应插件抛 *_INVALID；配置/选项不 mutate，source/extractor/defaultLimit/ttlMs 等实证透传。
- 无 session source 实现、无 DSH manifest/host/client、无官方 skill 替换。当前 profile 官方 tool-skill 未停挂，不能宣称 T0 替换生效。

## 2. 验证

- 全仓 **793/793 pass**（775→793，新增 18 = 基础 4 + 对抗 9 + K8c1 包边界 5）。包内 18/18；全仓 793/793。dsh-engram src/index.js 100% 行/100% 分支/100% 函数（包内覆盖率输出）；全仓覆盖率 95.08% 行 / 93.10% 分支。
- 真实临时 dataRoot boot：19 插件 active、19 服务；6 个 UI 贡献 enabled；T0 空查询零注入；clientAdapter 本地页 data-workbench；sleep source/extractor 默认或注入实证；两个不同根并发隔离。
- 红队/adversary 真实 ~/.dsh/engram 前后元数据无变化（只读核对）；未改真实 profile。
- 真实 npm pack：4 文件 allowlist、逐文件字节一致、sha 正确；解包先缺依赖报错，补最小依赖闭包后按包名 import/boot 成功，深层导入被拒。

## 3. 确认缺陷与观察

- 确认低危（红队发现，已修）：并发 dispose 第二次 await 会先 resolve 而内核仍 stopping；改成共享 promise。dispose 抛错后第二次静默成功的问题同改后原错重抛且清理只一次。
- 确认低-中（红队发现，已修）：config=null 被 ?? {} 静默默认；现在 null 透传插件抛对应 *_INVALID。
- 观察：根 package.json 与 workspace 包同名 dsh-engram（0.0.0 vs 0.1.0-k8.0）；npm 可容忍，node_modules/dsh-engram 指向 workspace，锁文件那条无 name；未改根名。dataRoot 只约束非空字符串未强制绝对路径（调用方义务）。首次 K8c1 测试对 dispose 后目录留有 DB 文件预期错误已修为 rmSync 可删验证。
- 未做（K8c-2）：真实 DSH plugin apply、ctx.tools.register/hooks/session source/routes、browser client.js/slot/locale/theme、官方 skill 停挂 opt-in patch；无安装/重启/推送/发版。

## 4. 下一步

K8c-2：把这些独立核接入真实 DSH 组合边界与 manifest，并给出只读/未应用 opt-in 说明；之后 K9 全系统验收与清理。
