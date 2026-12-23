# 外部技能 digest 持久基线（round 70）

- host-plugin-core: digestMap, readExternalDigestState, writeExternalDigestState；路径 <dataRoot>/external-skill-state.json。
- createViewResource(skill-manager, external roots): 首次扫描 stateFile 不存在 -> baseline 写入当前 digest；后续读取 baseline 分类，使 changed/missing 跨请求与重启保留；externalAcceptChanges:true 用空 baseline 并重写。
- 测试：active -> 改内容 -> changed -> 仍 changed -> acceptChanges -> active。
- 未做: 冲突/遮蔽、trash/fork、external T2/T3读取；持久化仅摘要 baseline。
