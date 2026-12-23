# K8c-2 官方 dsh plugin 安装/卸载生命周期（round 56）

- 全新隔离 DSH_HOME，初始化 web profile；执行 `dsh plugin --profile w add <workspace dsh-engram>`：exit 0, pnpm link/add；profile package.json 的 dsh.profile.bundles 自动追加 dsh-engram；dependencies 写入 link:，pnpm-lock 生成，node_modules/dsh-engram 为 junction。
- 安装后真实 `dsh --profile w --patch ui.yml --host 127.0.0.1 --port 0 --no-open` 启动成功；token 会话首页 200 len51697 含 dsh-engram/client.js；/engram-api/view?name=star-map 200返回真实 star-map JSON。
- 停止服务后执行 `dsh plugin --profile w remove dsh-engram`：exit 0，bundles 除去 dsh-engram，dependencies 无 dsh-engram；dump-config 无 dsh-engram 行。
- 但仍残留 node_modules/dsh-engram junction 指向 workspace（LinkType=Junction，target exists）。这是卸载清理残留；已记录，未手工掩盖。
- 卸载后再次真实启动 web：首页 200 len51442 hasEngram false；View 路由 404。运行态确认卸载生效。
- 未测试热 reload；未手工修改真实 profile。
