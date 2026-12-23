# K7/S7 外部技能只读扫描首切片（round 43）

- 新增 packages/packs/skill/src/external-skills.js，从 engram-skill-pack 导出 parseExternalSkill 与 scanExternalSkills。
- 支持：显式 roots；顶层 <name>/SKILL.md（directory）和 <name>.md（flat）；不跟随 symlink；缺失 root 诊断 ROOT_UNAVAILABLE。
- 严格解析已知 frontmatter：name/description/whenToUse/tags/metadata/disable-model-invocation/user-invocable；非法诊断 code；结果只含 metadata/digest 不含 body（parse 可单测 body）。
- 只读：不写源、不写 SkillPack/GAM/overlay；没有持久 external 状态、冲突遮蔽、disabled overlay、trash/fork、嵌套 suites、T2/T3 接入/UI。后续切片继续。
- 测试：新增 external 正例/非法/缺 root 断言，skill 包 49/49；全仓 807/807。
