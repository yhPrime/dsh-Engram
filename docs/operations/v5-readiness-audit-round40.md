# v5 就绪度审计（round 40）

- HEAD e5f25c9; 全仓 805/805; 工作树仅 docs/API key 未跟踪。
- Round37-39 新关缺口：真实 Web 客户端已发现 dsh-engram client bundle（HTML + /plugins 模块图），无头 Edge 真实执行 DOM，CDP 点击 sidebar Engram 按钮后渲染六工作台占位 UI。
- Round35 已关：隔离 headless 真实模型 T0/T1/engram_find/engram_read/T3。

## 当前剩余缺口（不可 complete）

1. **View/Command 数据绑定**：当前 EngramPage 只是静态占位。已读 dsh-doc：Client 通过 Typert RPC / `ctx.remote.commands.execute()` 调用 Host；现有 clientAdapter 只是 JS 对象，没有 DSH 可调用 RPC descriptor/handler，浏览器无法拿 View 数据。需要 Host 端注册受 DSH 验证的 RPC/command 面，再把 client 的六个工作台读真实 View 数据接到它。
2. theme/locale、六工作台真实数据与交互、错误状态未验；目前已验 sidebar 文本/切换与占位文案。
3. routes、session-complete source、sleep 自动触发未做。
4. bundle 安装/卸载/重载未走 DSH 安装器；仅隔离 bundle 列表+junction+patch。
5. 官方 skill 替换只验 tool-skill/skill-filesystem disabled + replaceOfficialSkills；registry 仍有其它 providers，缺 /name 入口；K9 未做。

## 下一步

- 先读 Typert remote descriptor / 现有 command API 的真实实现，做一个只读 Host RPC：listContributions、getView(view)。Client 用 ctx.remote 调用并在六工作台显示，先不写状态。
- 数据绑定完成后做 theme/locale + 点击/错误态验证，再 routes/session source 与 K9。
