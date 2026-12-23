# K8c-7 真实宿主外部技能根端到端验收

- 执行者：子代理 `k8c7-external-e2e`，共享任务 `task-41` 已 completed。起始 HEAD `bddc30c`；其只读临时环境与当前提交无关，未修改真实 profile、真实数据根或任何跟踪文件。
- 结果：**真实 DSH 0.24 冷启动加载 dsh-engram 并从 externalSkillRoots 发现外部技能，真实 DeepSeek 模型完成 engram_find → engram_open → engram_read(full:true) 的 T2/T3 披露链，通过。** 真实 Web 执行 `/engram show <alias>` 未验。

## 隔离环境与输入

- 临时根 `C:\Users\yh\AppData\Local\Temp\engram-k8c7-host-e2e` 已清理，其中 `dsh-home`、`engram-data`、`external-skills` 均为隔离目录；profile `e2e` 经 junction 指向当前工作区 adapter，清理时先认证唯一 junction 并用 `cmd /c rmdir` 摘链，随后复扫 reparse point 为 0，仓库包仍在。
- 隔离 cordis patch：tool-skill、skill-filesystem disabled；dsh-engram-v5 `dataRoot=<root>\engram-data`、`externalSkillRoots=[<root>\external-skills]`、`replaceOfficialSkills:true`、`autoSleep:false`；`dsh dump-config` 证实生效。
- 外部夹具仅 `k8c7-orion/SKILL.md`，561 bytes，SHA-256 `775995b04b342f8378fa6dc9b29e11470a05162f37c65b48b4f327d426897783`，显示名 K8c7 Orion Beacon，alias `k8c7-orion-beacon-0k8c7orion`。凭据仅经环境变量，从未打印或写回。

## 真实产物证据

- 主验收真实模型会话 `session-dd03b0cc-a70a-4cbf-8900-990d380fffd7`：headless `--json` 退出 0，耗时约 15.9 秒，有 4 个带 usage 的真实模型 step_end 和工具事件；stderr 仅有正常模型列表加载信息。
- `engram_find {intent:"K8c7 Orion quartz telemetry calibration code"}` 返回 `tier:2,status:ok,source:"external",externalId:"0:k8c7-orion"`，metadata 含名称、alias、description、3 个 required sections、resources:[]；响应键只有 ref/expiresAt/kind/source/externalId/metadata，无 content，不含 T3 标记。
- `engram_open` 同一签名 ref 返回 `tier:2,status:completed` 与 metadata，无 content/正文标记。
- `engram_read {ref,full:true}` 返回 `tier:3,status:completed,source:"external"`、content 长度 293、truncated:false，同时含独有标记 `AMBER-QUARTZ-7419-VELVET` 与 `T3ONLY5517`；模型最终答案复述这两个值并确认 open 未提供。
- 持久产物（清理前）：隔离 `engram.db` 221184 bytes；`external-skill-state.json` 含 v:1、digests 对应源 SHA-256、ignored/disabled/preferred 为空。后续提交 `7a8534a` 等增加的 preferred 仍兼容该状态，子代理未写真实数据。
- 源只读复验：将临时夹具设为 OS ReadOnly 后再跑真实宿主，退出 0、T3 成功；此前干净 run 也有一次 ReadOnly 一次通过。运行前后 ATTRIBUTES=ReadOnly、SIZE=561、MTIME=`2026-12-23T12:13:40.6633989Z`、SHA-256 相同；清理时才移除临时夹具 ReadOnly。
- 失败与不计分：早期 API key 提取含非法 header 字符失败（不计）；一次 ReadOnly run 模型抄错 ref 得 `reference signature or format is invalid`，随后用精确 ref 重试成功（不计干净一次通过）；早期 prompts 未按 full:true 的 run 不计入主证据。

## 缺口与边界

- headless 把 `/engram show k8c7-orion-beacon-0k8c7orion` 当普通提示交给模型，无宿主命令执行事件；模型自行 find/open/read 成功不能冒充 slash command handler 验证。真实 Web/命令面板执行 `/engram show` 与来源展示仍待验。
- 未取得独立 `ctx.skills.list()` provider 枚举快照；已证实显式配置、真实启动加载、外部 find/open/read 产物与隔离 DB/state。
- `externalSkillStateFile` 不是实现中的配置键：适配器固定把状态放在 `<dataRoot>/external-skill-state.json`；文档不得宣称可独立配置该键。
- 未改真实 desktop profile 或数据；其最近只读观察仍是自动 sleep 成功但 items_total=0，不能以隔离 headless 候选替代真实桌面 Inbox 证据。
