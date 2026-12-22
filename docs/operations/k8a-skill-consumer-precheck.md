# K8a：官方技能消费者停挂 P0 只读预检

- 日期：2026-12-23；只读，不修改真实 profile、不安装、不重启 DSH。
- 结论：**当前 profile 仍挂着官方 `dsh-tool-skill`（以及基础 `dsh-skill-filesystem`）；未满足“官方 skill 不注入”的 P0 条件，不能声称 T0 替换已生效。** 公开组合层（profile patch 的 id 定向 disable）具备停挂路径，但实际 profile 改动与宿主验证未做，须用户另行授权。

## 只读证据

- 已安装 CLI：`C:\Users\yh\AppData\Local\Programs\DeepSeek Harness\resources\app.asar\dsh\node_modules\@deepseek-ai\dsh\package.json` → name `@deepseek-ai/dsh`, version `0.3.0-rc.4`。
- 安装内 `dsh-base/cordis.patch.yml` 的 base bundle 行（读取时 line 328–335）：`id: skill` → `@deepseek-ai/dsh-skill`；`id: skill-filesystem` → `@deepseek-ai/dsh-skill-filesystem`；`id: tool-skill` → `@deepseek-ai/dsh-tool-skill`。官方模型消费者因此在 base 组合中；只注册 Engram provider 不够（与蓝图 §8 一致）。
- 当前 profile `C:\Users\yh\.dsh\profiles\desktop\cordis.patch.yml` 文件头说明：顶层 YAML 数组是 loader patch 层，支持 id-targeted config overrides/disables/insert lists。该 profile 的 bundle 列表含 `@deepseek-ai/dsh-base`；patch 中没有对 `tool-skill` / `skill-filesystem` 的 disable 条目（只看到 `archify-skill-filesystem` disabled，非官方 fs provider）。旧 `engram` 行仍在 profile patch 中（未触碰）。
- 因此公开配置形式上看可以加 id 定向 disable，但“真实停挂后无官方目录注入”的运行时证据尚未取得，且本任务禁止写入真实 profile。本轮未应用任何 patch。

## 对后续 K8 的约束

1. 在用户授权 profile patch/重启前，不能把 Engram disclosure 宣告为官方 skill 的替代，也不能通过拦截 system prompt / 隐藏 `<available_skills>` 假装 T0；唯一合法的 T0 必须来自官方消费者已停挂的真实组合。
2. K8b 可以做的是提供 opt-in patch 模板/说明与自证边界测试，明确“未安装、未生效”；真实安装、profile patch、重启或官方 provider 替换不在本轮授权内。
3. 外部技能全量扫描未做（蓝图禁止提前伪造）。当前已完成的自管 skill  drafting/revision 与 disclosure 完整闭环可继续，但不等价于官方技能替换完成。
