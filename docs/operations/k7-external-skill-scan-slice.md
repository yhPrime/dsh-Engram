# K7/S7 外部技能只读扫描首切片（round 43）

- 新增 packages/packs/skill/src/external-skills.js，从 engram-skill-pack 导出 parseExternalSkill 与 scanExternalSkills。
- 支持：显式 roots；顶层 <name>/SKILL.md（directory）和 <name>.md（flat）；不跟随 symlink；缺失 root 诊断 ROOT_UNAVAILABLE。
- 严格解析已知 frontmatter：name/description/whenToUse/tags/metadata/disable-model-invocation/user-invocable；非法诊断 code；结果只含 metadata/digest 不含 body（parse 可单测 body）。
- 只读：不写源、不写 SkillPack/GAM/overlay；没有持久 external 状态、冲突遮蔽、disabled overlay、trash/fork、嵌套 suites、T2/T3 接入/UI。后续切片继续。
- 测试：新增 external 正例/非法/缺 root 断言，skill 包 49/49；全仓 807/807。
## Round 44: overlay / alias / changed pure layer

- 新增 externalSkillAlias 与 classifyExternalSkills；输入一次 scan 结果、disabledSkills（id/alias/name）与 previousDigests。
- 返回 active/disabled/changed/invalid entry 状态与 missingIds；alias 以 ascii slug 稳定附加 source id，不写源。
- 仅纯函数；无 persistent overlay 表、无重新扫描 changed 重建索引、无 shadow/conflict、无 UI。
- skill pack tests 19/19 targeted; full suite to be recorded.
## Round 45: nested suites

- scanExternalSkills 现有 maxDepth 生效，1..8 (默认4)，递归发现嵌套 `<dir>/SKILL.md` 与嵌套 flat `.md`，路径相对 root 以 `/` 记录。
- 递归时若子目录有 SKILL.md 则 record kind=directory 且不再将同一 SKILL.md 当 flat 重复登记（修复 indexedCount 5 vs 3 测试所在）。
- 测试加 suite/nested 后 indexedCount 3; deterministic order, symlink skip unchanged; no writes.
## Round 46: skill-manager View external field

- createViewResource can receive optional external = {roots, disabledSkills, maxDepth}; only name=skill-manager and nonempty roots invoke scanExternalSkills + classifyExternalSkills and append `external` to the existing View JSON (no view mutation).
- Host apply wires config.externalSkillRoots / disabledExternalSkills / externalSkillMaxDepth into the existing route. No new route; auth required; no persistence.
- host-wiring fixture: extRoot/ext-good/SKILL.md, disabledSkills ['External Good'] -> 200 view.external.indexedCount=1, entry status disabled, alias stable prefix. All host-wiring 31? package 31/31; full suite see final.
## Round 47: real isolated Web Host with externalSkillRoots

- web6 隔离 profile 的 ui.yml 配 externalSkillRoots=<临时 ext-skills> 与 disabledExternalSkills ['External Good']; 启动真实 dsh web。
- token 会话 GET /engram-api/view?name=skill-manager -> 200 ok true, view.external present; entry External Good status disabled; activeCount 0, disabledCount 1; alias external-good-0extgood; body field absent; indexedCount undefined on classify view (scan-level field only, not surfaced).
- 证明 config 经 DSH host 真实传递到 View route，外部分类/disabled 生效；非仅单测。清理 web6 临时 profile。
## Round 48: complete classification counts

- classifyExternalSkills now also returns indexedCount (active+disabled+changed valid entries) and missingCount; prior real Web response lacked these. Tests updated for counts.
## Round 72 conflict/shadow

- classifyExternalSkills: same normalized display name among effective entries -> earliest root wins (then id); later status shadowed, effective false, shadowedBy; shadowedCount added. Test covers 2 same-name across roots + unique. No persistent external index or read integration yet.
