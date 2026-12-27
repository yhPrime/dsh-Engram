# M7.2b3 技能存量只读审计与逐条处置（隔离副本）

适用范围：对 `type_id='skill.entry'` 的 20 条存量 draft 技能做**只读盘点**、**用户逐条决定**、**隔离克隆 apply**。
本工具不审批、不激活、不执行技能本体、不合并或删除近重复技能、不写真实库。

## 红线

- **只读审计**：`skill-stock-inventory.mjs` 以 `node:sqlite` `readOnly` 只做 SELECT；前后校验 source 文件 sha256/size/mtime，不一致即失败。
- **不自动 active**：允许动作只有 `retire` / `needs-rewrite` / `defer`；decision 中的 `approve/active/activate/confirm/publisher...` 与批量标志（`--all`、`--accept-suggestions` 等）一律拒绝。
- **逐条决定**：13 退役 / 7 needs-rewrite 只是只读 `sourceSuggestion`；台账初始 20 行全部 `action:null`（undecided）。脚本绝不代填。
- **隔离 apply**：只接受显式绝对路径 `--source`（非真实库、非指向真实库的 alias/junction）、`--clone`（`<work>/engram.db`）与 `--work`（`_tmp/reloc/m72-b3-work` 下）。默认 dry-run；`--apply` 也仅写克隆副本，克隆由 `VACUUM INTO` 生成并复制 `content/` 后回读。
- **needs-rewrite 只是标签**：通过公开 `SkillPack.revise` 仅追加 tags 中的 `needs-rewrite`；SKILL.md 正文、其他文件/脚本字节与状态（仍 draft）保持不变，revision+1、revHash 因 frontmatter tags 变化而变化；不写 review，不激活。
- **retire 保留历史**：通过公开 `SkillPack.retire` 从 draft→retired，reason 写 `m72-b3:retire:<n>`；旧 revision 与旧 content 版本目录保留，不物理删除。
- **证据与近重复只报告**：旧 draft 无人工 review、无真实执行证据，evidence 标 `needs-evidence` / 0 真执行，不能据此自动批准或激活；三对近重复（#11/#12、#16/#17、#18/#19）只标 `possibleFamilies`，不自动合并/退役/改 state。
- **回滚与幂等**：apply 每条前做 DB 快照，失败停止并恢复该条备份与新增 content 版本；已成功条保留 receipt。重跑同一 source/inventory/decisions/work 时凭 `itemKey=skill-stock:<n>:<revHash>:<seq>` 与 receipts 哈希链幂等跳过。
- 禁止执行技能脚本、调用 activate、写真实库、`plugin_manager` 或 git 写命令。

## 命令

```powershell
# 1) 只读盘点（只针对明确给出的诊断副本/隔离 fixture；真实库路径会被拒绝）
node scripts/m72/skill-stock-cli.mjs inventory --db <copy-engram.db> --out <inventory.json[.gz]> [--diagnostic <diag.json>]

# 2) 生成/校验用户逐条台账（20 行 action:null，sourceSuggestion 只读展示）
node --input-type=module -e "import fs from 'node:fs'; import { readInventoryFile } from './scripts/m72/skill-stock-inventory.mjs'; import { buildDecisionLedgerTemplate, serializeDecisionLedger } from './scripts/m72/skill-stock-decisions.mjs'; const inv=readInventoryFile(process.argv[1]); fs.writeFileSync(process.argv[2], serializeDecisionLedger(buildDecisionLedgerTemplate(inv)));" <inventory.json> <decisions.jsonl>

# 3) 只算计划（不写）
node scripts/m72/skill-stock-cli.mjs plan --inventory <inventory.json> --decisions <decisions.jsonl>

# 4) apply 默认 dry-run；只有显式 --apply 才写隔离 clone
node scripts/m72/skill-stock-cli.mjs apply --source <snapshot-engram.db> --clone <work>/engram.db --work <work> --inventory <inventory.json> --decisions <decisions.jsonl> [--report-out <work>/report.json] [--apply]
```

退出码：`2` 用法/参数错误；`3` schema/gzip/哈希/台账校验失败；`4` 安全守卫拒绝（活库/alias/junction、work/report-out 越界）；`5` 运行期/IO/apply 失败。

## 用户逐条台账字段

每行：`seq,n,nodeId,revHash,contentHash,expectedRevision,action,reason,decidedBy,decidedAt,sourceSuggestion?,tags?,revisesSeq?`。
- `action` 只能是 `retire` / `needs-rewrite` / `defer`（或 null=未决定）；`needs-rewrite` 时 `tags` 必须恰为 `['needs-rewrite']`，`retire/defer` 不带 tags。
- 每行必须写独立 `reason`、`decidedBy`（非 auto/batch/system 等机器批量值）、ISO `decidedAt`。
- 台账 append-only：同一 `n` 再次决定必须新增行并用 `revisesSeq` 指向旧 `seq`；无 `revisesSeq` 的重复 n 拒收。
- meta 可选 `decisionsSha256` 封签：`sealDecisionLedger(lines)` 计算并写入；被改动后校验失败。

## apply 产物与恢复

- work 内：`skill-stock-run.json`（绑定 sourceHash/inventorySha/decisionsDigest）、`receipts.jsonl`（哈希链）、`audit-chain.json`、`skill-stock-apply-report.json`（或 `--report-out` 限定在 work 内）、`backups/`（每条快照）。
- 每条 receipt：`itemKey,seq,n,nodeId,action,reason,decidedBy,decidedAt,oldState,oldRevision,oldRevHash,status,newState,newRevision,newRevHash,newTags,written,error,prevReceiptHash,receiptHash`。
- 回读校验：retire 后 state=retired、revHash/文件清单不变、旧 revision 仍在；needs-rewrite 后 state=draft、revision+1、revHash 变、正文与其他文件不变、tags 精确追加。
- 失败恢复：该项的 DB 由 `backups/item-<n>-<seq>.db` 覆盖恢复，并移除该项新增的 content 版本目录；`receipts.jsonl` 记录失败条目；此前成功条保留。
- 人工回滚：把 `backups/snapshot-before-apply.db` 或对应 `item-*.db` 复制回隔离 clone 的 `engram.db`（并清理 `-wal/-shm`）；真实库处置始终另行授权，绝不由此脚本执行。
