# dsh-engram

独立的经验 / 技能引擎 + DSH 插件。**不再作为记忆插件的 Provider 扩展**：数据位置、设置、读写都归自己管；记忆系统的做法（settings + currentRoot）直接抄过来，但不是它的子模块。

## 结构

```
core.js     纯核心导出（kernel/retrieval/cluster/store/skills/tools），零 DSH 依赖
engine.js   createEngine({ dataDir })：record/recall/feedback/consolidate/listSkills/validate/snapshot/hint
settings.js 自己的数据位置：$DSH_HOME/engram/settings.json（currentRoot）+ 环境变量/默认目录
tools.js    八个工具：engram_record / engram_recall / engram_feedback / engram_consolidate / engram_skill_attach / engram_type / engram_family / engram_object
skills.js   技能沉淀（SKILL.md + skill.json，.exp/skills 独立 git）
plugin.js   DSH 插件入口：注册工具 + 每轮提示段
index.js    库入口：只导出 engine/tools/settings，不含 Provider
```

## 安装（DSH 插件形态）

```bash
npm pack
dsh plugin --profile <profile> add ./dist/dsh-engram-<版本>.tgz
# 在插件管理里启用 dsh-engram（cordis.patch.yml 会挂上 plugin.js）
```

- 只注册工具面与提示段；不挂记忆 Provider、不写记忆插件的配置；
- 数据目录默认 `$DSH_HOME/engram/data`，可用插件配置 `dataDir`、环境变量 `ENGRAM_DATA_DIR`、或 `settings.json` 的 `currentRoot` 覆盖。

## 独立使用（非 DSH）

```js
import { createEngine } from 'dsh-engram/engine'

const engine = createEngine({ dataDir: 'D:/proj/.exp' })
engine.record({ intent, action, outcome, type, context, expectedG, skillId, blockedBy })
engine.recall({ intent, context, limit })      // → { mode, candidates, skill?, pendingSkills? }
engine.feedback({ id: 'skill:<slug>', result: 'helped' })
engine.consolidate({ intent })
engine.listSkills()
engine.validate()
engine.snapshot()                              // { store, file, exists, bytes, updatedAt, corrupt? }
```

不需要 DSH 运行时；外壳（`../ui`）就是这么接的。

## 数据位置（优先级）

1. `config.dataDir`（插件行配置）
2. `ENGRAM_DATA_DIR` 环境变量
3. `$DSH_HOME/engram/settings.json` 的 `currentRoot`
4. 默认 `$DSH_HOME/engram/data`

`setCurrentRoot(root)` 可以记住当前数据根，换机器不用改插件配置。

## 数据格式

```
<dataDir>/
  manifest.json         索引（types/clusters/buckets/pending/stats）
  library/<族>~<hash>.jsonl  经验分片（family-flat：一族一文件）
  skills/<slug>/        SKILL.md + skill.json（技能，.exp 根独立 git）
  objects.jsonl         对象链（可选；不存在即没有对象）
  .locks/               并发锁（不进提交）
  usage.jsonl           工具调用审计
```

## 工具

- `engram_record`：记可复用做法与结果。**只记这套环境特有的东西**：这里能成、换个环境未必成的做法；这里会挂的做法（报错原文 + 触发条件 + 绕过）；这里特有的约束与口径。通用步骤不记。**族=可复用动作模式**（`family`，动词+对象）；**方向=族内场景**（`context/labels` 里的 direction 标签，须是该族已登记方向）；裸命令/裸工具名/单文件无技法编辑会被拒记（那是任务流水，改用 `engram_object`）
- `engram_recall`：按意图召回经验（簇路由 + JitRL：相似度主序、Â 次序）。技能**不再参与意图匹配**——按 `{skill}` 点名取正文、按 `{group}` 列组内名字、按 `{family}` 只读单个族分片
- `engram_feedback`：用后反馈（经验 id 或 `skill:<slug>`）
- `engram_consolidate`：同族 ≥3 且正负对照 → 沉淀技能
- `engram_type`：类型/标签管理；登记 direction 标签须 `facet=direction` + `family`
- `engram_family`：动作族管理（create/rename/merge/assign/delete）；建族前先 list 看近义族
- `engram_object`：对象链——记录「这一件具体任务按什么顺序做完」，每步=方向+族；不参与召回

## 测试

```bash
npm test          # kernel 全套（core 边界 / engine headless / 工具 / 技能 / 生命周期 …）
node tools/audit.mjs
node tools/eval-routing.mjs
```

## 版本

- **0.38.0**：记录链路对齐「族=动作模式 / 方向=族内场景」——标签不再强制动作面（动作由族承担）；新增受控 `direction` 面（带族归属，`engram_type label` facet=direction+family 登记，不收自由文本）；对象步可带 `direction`；族名唯一校验 `validateFamilyName`（`engram_family`/`engram_object`/`engram_record` 共用，堵绕过校验建族）；裸单文件编辑/裸标识符拒记并指路 `engram_object`；族推导加 `specificFamilyOf` 兜底；`auto-record` 备好多步→对象/单步→经验分流（默认仍关、阈值可配）。
- **0.37.0**：技能从「排序找」改成「索引点」——`engram_recall({intent})` 不再返回技能；`{group}` 按技能树顶层目录列名字；`{family}` 按动作族读分片（只读一个文件，不扫全库）；提示段改 L0 组计数 + E0 族目录；`listSkillsCached` 按 skills 树 mtime 失效；object 面及 15 条内建种子词物理删除（标签只剩 action/topic/quality）。
- 0.36.0：UI 外壳重构 + 关系图族骨架连线；
- 0.35.0：对象链（`objects.jsonl`）+ 动作族注册表；
- 0.34.0：记录门槛与具体族名；
- 0.33.0：**去 Provider**——删除 `provider.js`、index 不再导出 Provider；新增 `settings.js`（currentRoot/ENGRAM_DATA_DIR）；工具/插件/审计统一自有数据根；
- 0.32.0：从 `dsh-exp-lib-provider` 改名 `dsh-engram`；
- 旧数据（`.exp/exp-lib.json` + `skills/`）直接可读，不需要迁移。

