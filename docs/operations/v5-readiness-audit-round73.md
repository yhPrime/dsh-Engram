# v5 就绪度审计（round 73）

- HEAD 1825d2b；全仓 816/816；工作树仅用户未跟踪 docs/API key。

## 自 round69 新增

- 外部技能 digest 基线持久化：<dataRoot>/external-skill-state.json，首次写入；changed/missing 跨请求保留；externalAcceptChanges 重建基线。
- 外部分类同名冲突：同 normalized name 前 root 赢，其余 shadowed + shadowedBy + shadowedCount。

## 仍缺（complete 前置）

1. 外部技能仍未接入 DSH skill provider（ctx.skills list/get）或 disclosure T2/T3；只是 skill-manager View 的 external 字段。
2. 外部 trash/fork/recover 未做；shadowed 只是分类结果，无持久化或显式切回。
3. UI 主要为 raw JSON + Controls/Inbox/Skills 按钮；theme/locale、experience/skill/revise 表单未完整。
4. 自动 sleep 真机有批次成功但 items_total 0；尚未真实产出候选进 Inbox。
5. K9 全系统验收与最终交接未完成。

## 最新校验

- 816/816；真实 profile 仍 active（未在本轮重载，但无新改动影响）。
