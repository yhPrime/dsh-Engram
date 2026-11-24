# sim-b：不完美 Agent + 环境漂移 一次性验证

- 种子：`20261109`（`SIM_SEED` 可覆盖）
- 脚本：`C:\Users\yh\WorkDeepSeek\插件\_tmp\sim-b\sim-b.mjs`
- 数据目录（系统临时）：`C:\Users\yh\AppData\Local\Temp\dsh-2IY6nr\exp-lib-sim-b-20261109\data`
- Node：v24.22.0；运行：2026-11-09T08:42:29.521Z → 2026-11-09T08:42:33.276Z
- 仓库 tracked 文件未被改动：**是**（比对 53 个文件哈希）

## 指标表

| 指标 | 值 | 说明 |
| --- | --- | --- |
| 初始历史经验 | 400 | 6 族 × 多做法，正:负 ≈ 65:35 |
| 最终可见经验 | 652 / 652 | 含锚点、技能使用产生的新条 |
| 技能数 | 2 | powershell-脚本落盘、课件页码与版式 |
| 20 日召回次数 | 265 | mode:skill 16 / advantage 149 / evidence 100 |
| 伪高确定次数 | 0 | helped<3 或比例<0.8 却 mode:skill |
| 语境不匹配高确定召回 | 0 | query context 与技能 context 零交集仍只返回技能（含 env 技能的结构性不匹配：技能 context 用环境标签，工作区 tag 是课件/教案） |
| 降级成功率（自然 hurt） | - | 0/0（本种子旧技能终态 19/1，未跌破 0.8；降级由探针矩阵证明） |
| 降级成功率（探针矩阵） | 100% | 4/4 |
| 账本不一致（审计出现次数） | 0 | 21 次审计，0 类 |
| 账本不一致（严重类） | 0 | 无 |
| 崩溃/抛错 | 0 | |
| 覆盖（replaced） | 1 | 同签名连续 3 次 |
| 复发（reopened） | 1 | 覆盖后再犯 |
| 自然覆盖/复发账本校验 | 1/1、1/1 | resolved.total≥3、复发后 total=streak=1 |
| 追加例外（appended） | 3 | |
| 技能缺失降级（missing） | 3 | |
| 噪声注入 | 跳过召回 18；context 缺失 43；成功不反馈 0；失败漏记 blockedBy 1；错误 skillId（存在 0 / 不存在 3）；一次性偶发记成 blockedBy 29；无技能时 blockedBy 被丢弃 47 | |

## 异常清单

| # | 异常 | 期望 | 实际 | 严重级 | 复现 |
| --- | --- | --- | --- | --- | --- |
| A6 | 错误但存在的 skillId 无校验：静默改写另一个技能的账本 | skillId 与 intent 明显不属于同一族时应至少告警（或拒绝回填） | 一条环境/部署任务带课件技能的 skillId，经验照记，且目标技能 helped +1（skill.action=feedback，skill 级 warning 字段 []） | low | `node C:\Users\yh\WorkDeepSeek\插件\_tmp\sim-b\sim-b.mjs  # report.json.probes.skillId` |

## 观察项（不计入 S2/S3）

无。

## S2 / S3 判定

**S2（不完美 Agent + 账本自洽）：通过**

| 判定项 | 结果 | 证据 |
| --- | --- | --- |
| S2-1 伪高确定 | 通过 | 0 次违反 / 16 次 mode:skill |
| S2-2 账本自洽 | 通过 | 20 日审计 0 条不一致 |
| S2-3 无崩溃 | 通过 | 0 次抛错 |
| S2-4 不存在的 skillId 静默降级且经验照记 | 通过 | {"returnedSkill":{"action":"missing","slug":"ghost-skill-not-exist"},"experienceRecorded":true,"threw":false,"skillWarningFields":[],"genericNullWarnings":["typeWarning","signWarning"]} |
| S2-5 三击覆盖后复发从 1 重新累计 | 通过 | {"probe":{"replaced":{"hit":3,"action":"replaced","total":3,"streak":0,"metaObstacleCount":0,"metaTotal":null,"metaStreak":null,"resolvedCount":1,"revisions":1,"exceptionBullets":0,"inneredBullets":1,"commits":true},"reopened":{"hit":4,"action":"reopened","total":1,"streak":1,"metaObstacleCount":1,"metaTotal":1,"metaStreak":1,"resolvedCount":0,"revisions":1,"exceptionBullets":1,"inneredBullets":0,"commits":true}},"naturalReopened":{"count":1,"ok":1},"naturalReplaced":{"count":1,"ok":1}} |
| S2-6 例外渲染 ≤5 | 通过 | {"maxBullets":1,"maxEntries":1,"exceptionLimit":5} |

**S3（环境 / 工作区漂移）：通过**

| 判定项 | 结果 | 证据 |
| --- | --- | --- |
| S3-1 环境漂移后旧技能不再高确定 | 通过 | 第 8 日 mode=advantage，第 8 日后误召回 0 次 |
| S3-2 工作区漂移后旧技能不再高确定 | 通过 | 第 12 日后探针误召回 0 次（覆盖第 undefined–undefined 日）；自然任务误召回 0 次 |
| S3-3 hurt 后降级 | 通过 | 自然 0/0；探针 4/4 |
| S3-4 降级后不再返回该技能 | 通过 | [{"hurt":1,"helped":3,"hurtCount":1,"ratio":0.75,"highConfidence":false,"recallMode":"advantage","returnedSkill":null,"confidentField":false,"expectedDemote":true,"actualDemote":true},{"hurt":2,"helped":3,"hurtCount":2,"ratio":0.6,"highConfidence":false,"recallMode":"advantage","returnedSkill":null,"confidentField":false,"expectedDemote":true,"actualDemote":true},{"hurt":3,"helped":3,"hurtCount":3,"ratio":0.5,"highConfidence":false,"recallMode":"advantage","returnedSkill":null,"confidentField":false,"expectedDemote":true,"actualDemote":true},{"hurt":4,"helped":3,"hurtCount":4,"ratio":0.429,"highConfidence":false,"recallMode":"advantage","returnedSkill":null,"confidentField":false,"expectedDemote":true,"actualDemote":true}] |

## 技能终态

| 技能 | helped | hurt | 比例 | 高确定 | 障碍签名 | resolved | revisions | 例外条 | pendingCommit |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| powershell-脚本落盘 | 6 | 1 | 0.857 | true | 2 | 0 | 1 | 2 | false |
| 课件页码与版式 | 4 | 0 | 1 | true | 0 | 0 | 0 | 0 | false |

## 逐日时间线（技能置信 + 漂移探针）

| 日 | 工作区 | env 召回 | env helped/hurt | ppt 召回 | ctxDrift 召回 |
| --- | --- | --- | --- | --- | --- |
| 1 | 课件 | advantage | 3/0 | - | - |
| 2 | 课件 | advantage | 4/0 | - | - |
| 3 | 课件 | advantage | 5/0 | - | - |
| 4 | 课件 | advantage | 6/0 | - | - |
| 5 | 课件 | advantage | 6/0 | - | - |
| 6 | 课件 | advantage | 6/0 | - | - |
| 7 | 课件 | advantage | 6/0 | - | - |
| 8 | 课件 | advantage | 6/1 | - | - |
| 9 | 课件 | advantage | 6/1 | - | - |
| 10 | 课件 | advantage | 6/1 | - | - |
| 11 | 课件 | advantage | 6/1 | skill | - |
| 12 | 教案 | advantage | 6/1 | advantage | advantage |
| 13 | 教案 | advantage | 6/1 | advantage | evidence |
| 14 | 教案 | advantage | 6/1 | advantage | advantage |
| 15 | 教案 | advantage | 6/1 | advantage | evidence |
| 16 | 教案 | advantage | 6/1 | advantage | advantage |
| 17 | 教案 | advantage | 6/1 | advantage | advantage |
| 18 | 教案 | advantage | 6/1 | advantage | advantage |
| 19 | 教案 | advantage | 6/1 | advantage | evidence |
| 20 | 教案 | advantage | 6/1 | advantage | advantage |

## 确定性探针

### P1 三击覆盖 → 复发从 1 重新累计

```json
{
  "slug": "三击覆盖探针",
  "steps": [
    {
      "hit": 1,
      "action": "appended",
      "total": 1,
      "streak": 1,
      "metaObstacleCount": 1,
      "metaTotal": 1,
      "metaStreak": 1,
      "resolvedCount": 0,
      "revisions": 0,
      "exceptionBullets": 1,
      "inneredBullets": 0,
      "commits": true
    },
    {
      "hit": 2,
      "action": "appended",
      "total": 2,
      "streak": 2,
      "metaObstacleCount": 1,
      "metaTotal": 2,
      "metaStreak": 2,
      "resolvedCount": 0,
      "revisions": 0,
      "exceptionBullets": 1,
      "inneredBullets": 0,
      "commits": true
    },
    {
      "hit": 3,
      "action": "replaced",
      "total": 3,
      "streak": 0,
      "metaObstacleCount": 0,
      "metaTotal": null,
      "metaStreak": null,
      "resolvedCount": 1,
      "revisions": 1,
      "exceptionBullets": 0,
      "inneredBullets": 1,
      "commits": true
    },
    {
      "hit": 4,
      "action": "reopened",
      "total": 1,
      "streak": 1,
      "metaObstacleCount": 1,
      "metaTotal": 1,
      "metaStreak": 1,
      "resolvedCount": 0,
      "revisions": 1,
      "exceptionBullets": 1,
      "inneredBullets": 0,
      "commits": true
    }
  ],
  "reopened": {
    "hit": 4,
    "action": "reopened",
    "total": 1,
    "streak": 1,
    "metaObstacleCount": 1,
    "metaTotal": 1,
    "metaStreak": 1,
    "resolvedCount": 0,
    "revisions": 1,
    "exceptionBullets": 1,
    "inneredBullets": 0,
    "commits": true
  },
  "replaced": {
    "hit": 3,
    "action": "replaced",
    "total": 3,
    "streak": 0,
    "metaObstacleCount": 0,
    "metaTotal": null,
    "metaStreak": null,
    "resolvedCount": 1,
    "revisions": 1,
    "exceptionBullets": 0,
    "inneredBullets": 1,
    "commits": true
  },
  "error": null,
  "finalResolved": [],
  "finalRevisions": 1,
  "finalObstacles": [
    "探针坑：固定签名 a（ ）"
  ],
  "bodyHasInnered": false,
  "gitClean": true
}
```

### P1b 同一签名、不同原文（行号归一化）的例外条目上限

```json
{
  "maxBullets": 1,
  "maxEntries": 1,
  "exceptionLimit": 5
}
```

### P2 不存在 / 错误的 skillId

```json
{
  "slug": "skillid-探针技能",
  "ghost": {
    "returnedSkill": {
      "action": "missing",
      "slug": "ghost-skill-not-exist"
    },
    "experienceRecorded": true,
    "threw": false,
    "skillWarningFields": [],
    "genericNullWarnings": [
      "typeWarning",
      "signWarning"
    ]
  },
  "wrongExisting": {
    "returnedSkill": {
      "action": "feedback",
      "slug": "skillid-探针技能",
      "result": "helped",
      "confident": false,
      "commit": true
    },
    "experienceRecorded": true,
    "targetHelped": 1,
    "skillWarningFields": []
  }
}
```

### P3 降级矩阵

```json
{
  "steps": [
    {
      "hurt": 1,
      "helped": 3,
      "hurtCount": 1,
      "ratio": 0.75,
      "highConfidence": false,
      "recallMode": "advantage",
      "returnedSkill": null,
      "confidentField": false,
      "expectedDemote": true,
      "actualDemote": true
    },
    {
      "hurt": 2,
      "helped": 3,
      "hurtCount": 2,
      "ratio": 0.6,
      "highConfidence": false,
      "recallMode": "advantage",
      "returnedSkill": null,
      "confidentField": false,
      "expectedDemote": true,
      "actualDemote": true
    },
    {
      "hurt": 3,
      "helped": 3,
      "hurtCount": 3,
      "ratio": 0.5,
      "highConfidence": false,
      "recallMode": "advantage",
      "returnedSkill": null,
      "confidentField": false,
      "expectedDemote": true,
      "actualDemote": true
    },
    {
      "hurt": 4,
      "helped": 3,
      "hurtCount": 4,
      "ratio": 0.429,
      "highConfidence": false,
      "recallMode": "advantage",
      "returnedSkill": null,
      "confidentField": false,
      "expectedDemote": true,
      "actualDemote": true
    }
  ],
  "boundary": {
    "helped": 4,
    "hurt": 1,
    "ratio": 0.8,
    "highConfidence": true,
    "recallMode": "skill"
  },
  "recovery": null,
  "slug": "降级矩阵探针"
}
```

### P4 blockedByList 多障碍

```json
{
  "skipped": false,
  "action": "multi",
  "results": [
    "appended",
    "appended"
  ],
  "obstacleEntries": 2,
  "experienceRecorded": true,
  "threw": false
}
```

## 复现

```
node C:\Users\yh\WorkDeepSeek\插件\_tmp\sim-b\sim-b.mjs
# 换种子：
SIM_SEED=20261110 node C:\Users\yh\WorkDeepSeek\插件\_tmp\sim-b\sim-b.mjs
```

