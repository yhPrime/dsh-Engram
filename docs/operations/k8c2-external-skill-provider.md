# 外部技能接入 DSH provider（round 74）

- host-skill-provider 增加可选 getExternalState/readExternalBody。list() 追加 status=active 的外部条目（source engram-external, provider engram, invocation 按 disableModelInvocation/userInvocable）。get() 重验 externalId+digest+alias 并读源正文（不复制/不改源）。shadowed/disabled/changed/invalid 不列出。
- host-plugin-core: 抽出 externalStateFor，provider 与 skill-manager View 共用 externalOptions（roots/disabled/maxDepth/stateFile/acceptChanges）。externalRoots 仅在 replaceOfficialSkills true 时进入 provider。
- 单测：provider list 1 active 外部（shadowed 被排除）、get 正文；digest 改变后 get undefined。host-wiring 现有 disable overlay 仍使外部条目不进入 provider。
- 未验证：真实 DSH ctx.skills.get 对 engram-external 条目的完整校验 / token 名称；外部条目进入 Engram 自己 disclosureGate 的 T2/T3 未做。
