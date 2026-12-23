# K8c-2 真实 desktop profile 安装/激活验收（round 60+）

- 用户明确授权自动 sleep 默认调用宿主模型（支持自定义）、继续 §7/§8、真实 profile 安装与重启。备份：随机临时目录，含真实 desktop package.json/pnpm-lock.yaml/cordis.patch.yml。
- 真实 profile 原状：dsh-engram@0.61.1 bundle installed but enabled:false；dependency file dsh-engram-0.61.1.tgz；tool-skill/skill-filesystem 已 enabled:false；skills-manager 1.5.20 enabled。
- 真实 profile 由 Electron 独占，CLI dump-config exit1；改用 plugin_manager。
- install_bundle(workspace path) -> already-installed；remove_bundle dsh-engram -> applied (pnpm removed 0.61.1)；install_bundle(workspace path) -> dependency v5 + bundle enabled 0.1.0-k8.0 但 application failed: DSH_INSTALL_DIR is required。
- 修复 plugin.js：DSH_INSTALL_DIR 优先，另从 process.resourcesPath/app.asar/dsh/node_modules/@deepseek-ai 与 execPath 旁 resources ... 解析 scope 并校验 dsh-tools/dsh-llm 入口。首次 fallback 指到 @deepseek-ai 父级再次失败；修正 scope 后 set_plugin include:dsh-engram-v5 enabled true -> application applied。
- 最终 plugin_manager list：include:dsh-engram-v5 module dsh-engram enabled true fiberPhase active；bundle 0.1.0-k8.0 enabled; tool-skill/skill-filesystem 仍 disabled。当前会话出现 engram_find/open/read/feedback/sleep 工具；只读 engram_find 返回 tier2 status ok results[]。
- Data root 观察：C:\Users\yh\.dsh\engram\engram.db 及 wal/shm 为本次 05:57 新建；旧 v4 文件 settings.json/chat-save.log/data 等 mtime 未变，未发现旧 engram.db；未进行 v4->v5 迁移，旧文件未动。
- 未手工重启应用；manager application applied 表明当前生效。备份保留在随机临时目录以便回滚（结束时按用户保留策略处理）。
