# K8c-2 真实 Web Client 模块注册验证（round 37）

- 日期：2026-12-23；隔离 DSH_HOME / web profile，仅用临时 junction + bundle 列表，未改真实 profile。

## 发现与修复

- 首次真实 Web 启动：HTTP 200（DeepSeek Harness），但 HTML 的 client module 清单无 dsh-engram；请求 `/plugins/dsh-engram/client.js` 收到 404。
- 根因：bundle patch row 的 name 原为子路径 `dsh-engram/plugin`。`dsh-client-modules` 只对包根 Loader 行读取 package.json 的 dsh.client；子路径插件不读取 package.json。
- 修复：package exports 改为 `.` → `./plugin.js`（Host apply/inject/name）、`./core` → `./src/index.js`（原 core 导出从包根移到这里）、`./client` → `./client.js`。cordis.patch.yml row name 改为 `dsh-engram`。
- 边界/smoke 测试同步为通过 `dsh-engram/core` 导入 core，包根 require.resolve 指向 plugin.js；包内 30/30。

## 修复后的真实 Web 证据

- 新隔离 web profile（bundle 在首次启动前加入）启动成功，日志只打印 local URL。
- token 鉴权后首页 HTTP 200，长度 51697；HTML 含 `dsh-engram/client.js` 与 dsh-engram 模块 id（修复前 51442、hasEngram false）。
- 说明 Client bundle 已被真实 DSH Web 模块图发现；仍未在浏览器中执行渲染/交互，也未验证 slot 视觉、theme、数据绑定。Client 仍只是 shell。
- Host entry 包根导出已随 Web boot 加载（客户端模块被扫描到）；真实 T0/T1 模型会话证据在更早提交的 k8c2-real-session-acceptance.md。
## Round 38：无头 Edge 真实 DOM 渲染

- 新建隔离 web3 profile（bundle 在首次启动前加入）+ 临时 junction + --patch dataRoot；本地 web 服务于 127.0.0.1:55393 启动。
- 用本机 Edge: msedge.exe --headless=new --disable-gpu --no-first-run --disable-extensions --user-data-dir=<随机临时目录> --virtual-time-budget=10000 --dump-dom <带 token URL>；exit=0，执行后 DOM 约 997386 字节。
- DOM 中 sidebar.panellist 槽位出现真实按钮：button aria-label=Engram，内部 span data-plugin=dsh-engram data-slot-item，title 仍为 DeepSeek Harness，侧栏文字 Engram。
- 结论：真实 Web 客户端执行后已渲染 Engram 侧栏入口（不只是 HTML 清单出现模块名）。未对入口点击/面板内容/数据绑定/theme/locale 做交互验证；EngramPage 仍为占位壳。
## Round 39：CDP 点击真实 Engram 入口

- 隔离 web4 profile 启动本地 Web；无头 Edge `--remote-debugging-port=0 --user-data-dir=<临时>`；经 DevToolsActivePort 连接 127.0.0.1 的 page（另有 Edge 自身同步弹窗目标，已按 URL 选中正确页）。
- Runtime.evaluate 确认 sidebar 按钮存在（button[aria-label=Engram]）；点击前正文不含 Star map。DOM click 之后等待 1s：可见正文包含 Star map、Knowledge map、Inbox、Skills、Runtime trace、Controls，以及 'Host-connected workbench shell. Live View data binding is pending.' 与 'View surface is not yet connected to the Host View API.'。
- Page.captureScreenshot 成功产出 43256 字节的 PNG；该临时截图随后随隔离目录清理。
- 结论：真实浏览器中 Client 槽位渲染 + sidebar 点击 + EngramPage 六工作台切换成功；数据绑定/theme/locale/live View 仍未实现或未验。
