# K8c-2 P0 只读隔离证据：公开 --patch 可停挂官方 skill 消费者/provider

- 日期：2026-12-23；基线 HEAD 09b6b44。只在临时 DSH_HOME 的 sdk 隔离 profile 操作；真实 desktop profile 未改。
- 起点预检见 k8a-skill-consumer-precheck.md（真实 profile 的官方消费者当时未停挂）。

## 实操与证据

1. 建临时 DSH_HOME；`dsh --profile p0 --from-default-profile sdk --dump-config` 得到 baseline。
2. 在临时目录写 optin overlay（不提交到生产配置）：
   - `- id: tool-skill` + `name: '@deepseek-ai/dsh-tool-skill'` + `disabled: true`
   - `- id: skill-filesystem` + `name: '@deepseek-ai/dsh-skill-filesystem'` + `disabled: true`
3. `dsh --profile p0 --patch <optin.yml> --dump-config`：
   - 输出中 `- id: tool-skill` 行后出现 `disabled: true`，来源注释包含该 `optin.yml`；
   - `- id: skill-filesystem` 同样被 patch（评论行包含该 optin.yml），其 config 仍保留，整行继续列出但 disabled；
   - `- id: skill`（dsh-skill 注册表）未被停挂。
4. `dsh --profile p0 --patch <optin.yml> --help` 退出码 0，输出 SDK help，无 fatal。注意：后续发现 --help exit0 不能单独证明插件已激活（可能先退出）；本条只作辅助，P0 结论仅依据 dump-config 的 disabled: true 行级证据。

## 结论边界

- ✅ 公开组合层可停挂官方模型消费者与重复 fs provider（至少该 DSH 0.3.0-rc.4 sdk 隔离 profile）。
- ❌ 没有做真实模型会话验证，也未实现 Engram 的 DSH skill provider / `ctx.skills.registerProvider` / `/name` 显式入口；因此现在停挂会失去官方技能目录与加载，**绝不能把该 patch 应用到真实 profile**，也不能说 T0 替换已完成。
- ❌ 没有验证 web profile 是否另有其他 skill 消费者或打包层覆盖；后续只用隔离 profile 验证。
- 真实当前 desktop profile 仍保持官方消费者 active，本任务未改。
