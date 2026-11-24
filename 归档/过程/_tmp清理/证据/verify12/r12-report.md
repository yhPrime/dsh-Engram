# 四轮测试第 12 轮 · 黑盒报告（0.36.8 / worktree HEAD 11fcf1f）

- 代码：`C:\Users\yh\WorkDeepSeek\插件\_tmp\wt-0361`（version 0.36.8，HEAD 11fcf1f）
- 方式：worktree 的 `ui/shell.js`（handleRequest / live source）+ 临时库夹具；只读，未 commit/push；工作区 git status 干净。
- 临时脚本与证据：`_tmp\verify12\`
  - `r12-main.mjs` / `r12-main.log`：本轮 A/B/C 主套件（16 passed, 0 failed）
  - `repro-d1-min.mjs` / `d1-min.log`：D1 最小复现
  - `repro-d1-write-loss.mjs` / `d1.log`：D1 在 334 行正常库上的复现
  - `probe-mismatch.mjs` / `d2-mismatch.log`：D2 失配四场景
  - `repro-d2-next-write.mjs` / `d2-next.log`：D2 之后继续写
  - `lib-healthy`：从 `~/.exp` 的 git HEAD 还原的一致快照（334 行 / 51 族），用作「正常库」
  - `lib-live-copy`：实时库只读副本

## ① 复验项与关键输出

### A. `/graph?objects=1` 主夹具 + 随机夹具（通过）

- 主夹具（2 有效对象 + 2 条缺 id 脏行；链里含悬空族 `fm_ghost01`、别名族、已删除族「整理目录」、无经验族「空族不落行」、同链重复「改代码」）：
  - `节点 12 / 边 14`，byKind `{root:1,family:3,experience:3,object:2,chain:3}`，边种类 `{root:3,family:3,chain:3,step:5}`，`summary.objects=2`
  - 悬空边 0、非 label 重复边 0、degree 与边表一致、byKind 自洽
  - 缺 id / 空 id 行不产生 object/chain 节点；`/objects` 仍按文件行数回执 `total=4`
  - step 只连图上存在的族：悬空族、已删除族、无经验族都不画边（step 目标只有 改代码 / 跑测试）
  - 同链重复族去重：链 1 目标 2 个、链 2 目标 1 个（直连 + 别名指向同族合成一条）
  - 别名解析到目标族：`aliasOf=fm_… → 跑测试`，图上没有 `family:旧测试`
  - `scope=summary&limit=2`：只裁经验，`truncated=true`、object=2、chain=3、仍无悬空边
- 随机夹具（40 对象，0–6 步，混入别名/已删除/悬空/空 id/同链重复）：有效对象 31 / 链 65 / 预期 step 边 91，实测 `object=31 / chain=65 / step=91`，逐链目标集合一致，无悬空/重复边。

### B. `exp-lib.json` 是目录（通过）

夹具：`<tmp>/exp-lib.json/` 目录（内含一个普通文件）。

- `/state`、`/experiences`、`/graph`、`/graph?objects=1` 均 HTTP 200（无 5xx），都带 `storeError`：
  - `code=store-unreadable`
  - `file` 均精确等于 `<tmp>\exp-lib.json`
  - `/state` 文案：`经验库路径被占用（不是普通文件）：…\exp-lib.json`
  - `/experiences`、`/graph` 文案：`… 读取失败（已重试 10 次…）：…\exp-lib.json：EISDIR: illegal operation on a directory, read`
- `/state` 按空库降级（`totals.all=0`），`/experiences` rows=0，`/graph` 经验 0；`notice` 带 exp-lib.json 路径；`/objects` 200 不 5xx。

### C. 正常库族图 + `/state.storage` 6 字段（健康快照通过；实时库不通过，见 D2）

健康快照（`lib-healthy`：`.exp` git HEAD 还原，334 行 / 51 族）：

- `/graph`：`节点 415 / 边 433 / 族 51 / 经验 334`；边种类 `{root:55, family:334, label:19, suite:25}`
  - 节点 id 唯一、无悬空边、非 label 边不重复、degree 自洽；`truncated=false`；root→族 边数 = 51
  - 与计划书口径 `406/47/421` 的差：计划书写于 329 经验 / 47 族时（1+47+329+28+1=406），当前库已增长到 334 经验 / 51 族，故为 `415/51/433`；是数据增长，不是族图构造偏差
- `/state.storage` 6 字段：`layout=family-flat`、`typeDirs=0`、`familyFiles=51`、`familyBytes=294995`、`indexFiles=1`、`indexBytes=11795`；`totalBytes` 与分项之和自洽；`/experiences` 行数 = 族图经验数 334；`/graph?objects=1` 不改变族图（objects=0）
- 只读：读前后目录指纹一致（零写盘）

实时库当前（`~/.exp`，只读副本）：manifest `schema=2 / 无 layout / 0 桶 / stats.all=0`，而 `library` 有 51 个族文件、334 行；`/state totals.all=0`、`storeError` 为空、`notice` 为空；`/graph` 只有 root+技能节点（30 节点 / 0 族 / 0 经验）；`/experiences total=0`。→ 见缺陷 D2。

## ② 新增缺陷

### D1（P0）分族单层布局下，同族跨类型写会覆盖族文件：静默丢行 / 库不可读

- 复现（最小，`repro-d1-min.mjs`）：空库初始化成 family-flat 后两条普通 `exp_record`：
  1. `{intent:'第一条：给类型不给族', typeName:'动作经验'}` → 未分族 / ty_006718fa，族文件 1 行
  2. `{intent:'第二条：不给类型也不给族'}` → 未分族 / ty_other，落到**同一个** `library/未分族~644130c9.jsonl`
  - 结果：族文件仍 1 行（第 1 条被覆盖）；manifest 同一文件两个桶（ty_006718fa=1 / ty_other=1）；`library/_index.json` 变 `families 0 / total 0`；`readStore` 只读到 1 条，**不报错** → 第 1 条静默丢失。
- 真实规模（`repro-d1-write-loss.mjs`，健康快照 334 行）：一条无 family/type 的 `exp_record` 后：
  - `未分族~644130c9.jsonl` 166 行 → 1 行（165 行从磁盘消失）；磁盘行数 334 → 169
  - manifest：52 桶，同一文件两个桶 `{ty_action:166, ty_other:1}`；`_index` 51 族/334 → 1 族/1
  - `/experiences`、`/graph` 返回 `storeError: 经验库分片损坏：library/未分族~644130c9.jsonl 声明 count=166，实际 1 行`
  - 同一次故障里 `/state` 仍报 `totals.all=335` 且**无 storeError**（概览与列表/图口径冲突，用户先看到「335 条」再发现列表打不开）
- 位置：`kernel/shard-store.js:2740`（flat 的族路径不含 typeId）、`kernel/shard-store.js:1795-1818`（`writeTypeFamilyShards` 按族分组后写同一 rel）、`kernel/shard-store.js:2758-2776` + `:2814-2839`（全量写按 (typeId,family) 分组但 rel 相同，同文件多桶）；`docs/计划书/计划书-0.33-去掉分类桶只保留族-2026-11-19.md:52` 要求「同名冲突按 hash 合并/报错」，实际静默覆盖。

### D2（P0）family-flat 库 manifest 一失配，读自愈就把 manifest 重写成「空 legacy」：整库静默变 0 条

- 复现（`probe-mismatch.mjs`，均在健康副本上做，读一次即触发）：
  - 族文件外部追加 1 行（334→335 行）：读后 manifest 由 `schema4/family-flat/51桶/334条` → `schema2/无layout/0桶/0条`；`/state totals.all=0`、`/experiences total=0`、`/graph 0 族 0 经验`，`storeError` 全为空
  - 同字节数内容替换（行数不变）：同样 → 0 条、无 storeError
  - manifest 的 `layout` 字段被去掉：同样 → 0 条、无 storeError
  - 对照组：删掉一个族文件反而能正确报 `storeError`（说明只有「增长/同数替换」这类失配漏网）
  - 磁盘上 334/335 行仍在，只是 manifest 被重写成 0 桶，之后 `repro-d2-next-write.mjs` 再记一条：manifest 变 1 桶/1 条，51 个族文件/334 行继续不可见
- 实时库当前正是这个形态：manifest 在 `19:45:09.378Z` 被写成 0 桶，`library/_index.json` 在 `.317Z`（相差 0.06s），与「写后另一个进程按旧快照读、自愈走 legacy 重建」一致；`~/.exp` 51 个族文件 / 334 行读不出来且无任何坏库提示。
- 位置：`kernel/shard-store.js:629-653`（`hasShardFiles` 只把 `library/` 下的**目录**当分族证据；flat 的族文件是普通文件 → 返回 false）、`kernel/store.js:466`（family 重建分支被 `hasShardFiles` 挡住）、`kernel/store.js:648-670`（legacy 重建只扫 `buckets/`，把空 store 写成无 layout 的 schema-2 manifest）。

### D3（P2）上述坏形态下 `/state.storage` 计量错位

- 实时库当前 `/state.storage`：`layout=family`、`typeDirs=52`、`familyFiles=0`、`familyBytes=0`——磁盘事实是 51 个 flat 族文件 + 1 个 `_index.json`。
- 位置：`kernel/shard-store.js:2517`（`familyJsonlFiles` 用 `isFlatLayout`，manifest 丢 layout 后按分类型目录扫描 → 0）、`kernel/shard-store.js:2631-2649`（`isFlatLayout=false` 时把 library 根下的 52 个条目当 typeDirs，_index 按 `library/<typeId>/_index.json` 找不到 → indexFiles=0）。

## ③ 结论

有缺陷。本轮 A/B/C 断言项本身 16/16 通过（对象层四类脏数据、exp-lib.json 为目录、健康库族图与 storage 均符合口径），但黑盒过程中发现 2 个 P0（D1 同族跨类型写覆盖丢行、D2 flat 库 manifest 失配后静默清空为 0 条）和 1 个 P2（D3 storage 计量错位）。其中 D2 已使实时库 `~/.exp` 处于「51 个族文件 / 334 行在盘上、三处接口都报 0 条且无 storeError」的状态，需要修复后从族文件重建 manifest 才能恢复（本轮未执行任何写修复，仅做只读副本上的复现）。
