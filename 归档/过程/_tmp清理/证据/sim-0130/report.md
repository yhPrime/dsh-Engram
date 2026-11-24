# dsh-Engram 0.13.0 行为模拟测试报告（7 轮真实交互）

- 执行者：助手角色扮演 + 测试执行（真调 `buildTools((d)=>d,{dataDir:沙箱,autoBind:false})`，每轮一个脚本）
- 开发仓：`C:\Users\yh\WorkDeepSeek\插件\dsh-Engram-dev`（分支 `feat/token-budget-0.13.0`，全程只读，未改、未提交、未安装、未重启）
- 沙箱库：`_tmp/sim-0130/exp/exp-lib.json`（从真库复制一次，之后所有读写都在它上面）
- 脚本/快照：`_tmp/sim-0130/`（`round1.mjs`…`round7.mjs`、`lib.mjs`、`state-before.json`、`state-after-1..7.json`、`analysis.json`）
- 真库 SHA256：测前 `F65D9D2F…27A6` → 测后 `F65D9D2F…27A6`（**未变**，`exp-lib.json`/`usage.jsonl` 的 LastWriteTime 仍是 17:32:51，`.locks` 16:15:25）
- 环境偏差（必须先说明，避免把环境问题当插件问题）：
  1. 沙箱只复制了 `exp-lib.json`，**没复制** `.exp/skills/`（场景文件只要求复制库文件）。所以全程走"纯经验"召回路径，`pendingSkills=0`，没有技能命中覆盖。
  2. 本机**没有 CLI 版 `soffice`**（PATH / Program Files 都没有）。第 7 轮的"LibreOffice 无头"用的是 DSH 内置的 **libreoffice-kit CLI**（同一套 LibreOffice 内核的 headless convert），不是系统 `soffice`。
  3. 第 5 轮脚本首次运行在读完召回后崩了（我自己的夹具 bug：快照字段没跨轮携带），修好后重跑；`usage.jsonl` 里那次多出来的 1,336 字符召回不计入轮次账（下面会标出来）。

---

## 逐轮结果

| 轮 | 用户台词 | recall 回执（字符数） | record 回执（字符数） | 库状态变化 |
|---|---|---|---|---|
| 1 | 「给研学课 PPT 插一页过渡页，先做出来看看。」 | 1,333 字；mode=advantage，route=PPT / 课件(0.5222)；2 条候选，top1 `ex_efb356cfc298`（accepted，G=1），rank2 `ex_693115b45562`（corrected，G=-0.8）；pending 空 | 190 字；`added` `ex_f4e2e98469c0`，verdict=**pending**，outcome=unknown，G=0，typeName=PPT / 课件（routedCluster 0.5222） | 122→123 条，visible 114→115，pending 0→1；新增 `ex_f4e2e98469c0` |
| 2 | 「嗯，可以。接着把这一页标题改成左对齐。」 | 1,283 字；**route_fallback=true**（0.1057，落不到簇）；top1 `ex_fc0a1aa4a162`(G=1)、rank2 `ex_693115b45562`(G=-0.8)；回执带出 pending `ex_f4e2e98469c0` | 135 字；`added` `ex_359c24b70888`，decided/success G=0.8，**typeName=未分类**；`verdicts{ok:1}` 回填第 1 轮 | 123→124；pending 1→0；`ex_f4e2e98469c0`：G 0→0.8、outcome unknown→success、dimensions=null→["布局"] |
| 3 | 「再来一页，这次走深蓝色调。」 | 1,299 字；route=PPT / 课件(0.406)；top1 `ex_0a6df417d666`(G=1)，rank2 `ex_693115b45562`(G=-0.8)；**第 1 轮那条 `ex_f4e2e98469c0` 没出现**（脚本断言 false） | 189 字；`added` `ex_4774aa36d940`，pending，G=0，PPT / 课件(0.406) | 124→125；pending 0→1；新增 `ex_4774aa36d940` |
| 4 | 「页码乱了，第二页显示成 3。」 | 1,353 字；top1 `ex_efb356cfc298`(G=1)、rank2 `ex_693115b45562`(G=-0.8)；带出 pending `ex_4774aa36d940`，用 `verdicts{ok:1}` 在**召回里**顺手回填 | 192 字；`added` `ex_6c742d1521fd`，decided/**partial** G=0.3，dimensions=["布局"]，PPT / 课件(0.3225) | 125→126；pending 1→0；`ex_4774aa36d940`：G 0→0.8、success |
| 5 | 「不对，我要的不是这样的，这个装饰把标题挡住了。」 | 两次召回：默认 1,336 字（top1 `ex_efb356cfc298`、rank2 `ex_693115b45562`）+ `limit:5` 2,329 字（4 条候选，仍无 `ex_4774aa36d940`）。**想 hurt 的那条两次都没召回到** | `exp_feedback` 338 字：`ex_efb356cfc298` hurt，G **1→0.3**（outcome 仍是 accepted）；`exp_record` 207 字：`added` `ex_3da634ad290d`，decided/**corrected** G=-0.8，dimensions=["布局","语义理解"] | 126→127；pending 0；`ex_efb356cfc298` G 1→0.3；`ex_4774aa36d940`（G=0.8）**未动、未取代** |
| 6 | 「算了，把这份课件导出成 PDF，字体要嵌进去。」 | 1,308 字；top1 `ex_0a6df417d666`、rank2 `ex_693115b45562`；**没有任何 PDF 导出经验被召回**（库里本就没有） | 204 字；`added` `ex_8de6e0d5f464`，decided/**failed** G=-0.6，dimensions=["交付形态"] | 127→128；新增 `ex_8de6e0d5f464` |
| 7 | 「用 LibreOffice 无头模式再导一次，检查字体嵌入。」 | 1,251 字；mode=advantage，route=PPT / 课件(0.2967)；top1 `ex_0a6df417d666`(G=1)，**rank2 = 第 6 轮失败条 `ex_8de6e0d5f464`（G=-0.6，advantage -1.1）** → 想起了失败 | 204 字；`added` `ex_6e7cac9c2d5a`，decided/**success** G=0.8，dimensions=["交付形态"] | 128→129；第 6 轮条 `superseded_by=null`、`retired_at=null` → **并存** |

**被取代/退休总数**：8 条被取代（测前就有，全程未增减）、0 条退休 —— 7 轮里**没有任何一条被我取代或退休**。

### 每轮真做的活（不是脑补）
- R1 真建 `artifacts/yanxue-deck.pptx`（1 页过渡页，居中标题 40pt+副标题 18pt）
- R2 真改标题段落对齐为 LEFT、左边距 0.6"
- R3 真加第 2 页（深蓝底 #0B1F4B + 顶部装饰块 9.2×1.05"，压到标题区）
- R4 真复现差一页码（第 1 页写 2、第 2 页写 3）再改回 1/2
- R5 真删掉压标题的 `DecorBand`、标题上移到 0.7"
- R6 老办法真跑：`export_old.py`（python-pptx 读文本 + PyMuPDF 重排）→ `yanxue-deck-old.pdf`；`check_fonts.py` 复核：只有 1 种内置 Heiti（原稿 Noto Sans SC 粗/常规全丢）→ 字体被替换
- R7 换做法真跑：`libreoffice-kit cli convert` → `yanxue-deck-lo.pdf`（`missingFonts:[]`）；`check_fonts.py`：10/10 字体 `ext=ttf` 子集嵌入（NotoSansSC-Bold/Regular、Calibri）

---

## 六个问题

### 1. 取用：第 3 / 7 轮有没有真的用上旧经验？top1 是不是之前记的那条？
**第 3 轮：没用上自己刚记的那条。** 召回 2 条候选，top1 是库里的老条 `ex_0a6df417d666`（"母版页深拷贝…"，G=1），第 1 轮记的 `ex_f4e2e98469c0` 根本不在候选里（`state-after-3.json` → `round3.recallHitRound1=false`；脚本里是真断言，不是目测）。
**第 7 轮：想起了失败，但 top1 不是自己记的。** top1 仍是库老条 `ex_0a6df417d666`，**rank2 才是第 6 轮失败条 `ex_8de6e0d5f464`（advantage -1.1，负样本作为对照被带出来）**。
**为什么会这样（只读诊断，`analysis.json`）**：把同一 intent 放宽到 8 条重算排名，
- 第 1 轮条 `ex_f4e2e98469c0` 在 8 条里**排不进候选**；
- 第 3 轮条 `ex_4774aa36d940` 排第 3/4；
- 第 7 轮成功条 `ex_6e7cac9c2d5a` 不在 4 条候选内。
两个硬上限叠加：簇内召回把条数卡在 4（`kernel/store.js:1393` `effectiveK = narrowed ? Math.min(k, 4) : k`），默认又只回 2（`kernel/tools.js:290`）。新记的条 support=1、Â 拼不过老条，于是**刚学到的经验在后续轮次基本不可见**。

### 2. 更新：第 2 轮的 pending 有没有在下一轮被回填？没回填的话 pending 还在不在？
**回填了，没漏。** 第 1 轮的 `ex_f4e2e98469c0`（pending，G=0）在第 2 轮的 `exp_record` 里用 `verdicts:[{id,outcome:'success',dimensions:['布局']}]` 结清：回执 `verdicts{ok:1}`，库内 G 0→0.8、outcome unknown→success、verdict decided、dimensions=["布局"]（`state-after-2.json` diff）。
第 3 轮的 pending `ex_4774aa36d940` 同理在第 4 轮的 `exp_recall` 里结清（`verdicts{ok:1}`，G 0→0.8）。
**场景结束时 pending = 0**（`state-after-7.json totals.pending=0`），没有被 TTL 转 skipped 的条（`pendingReminders` 最大 1，`pendingTtl` 默认 3 没触发）。
一个容易误判的现象：刚记完那一轮的 record 回执里 `pending` 是空的（`kernel/tools.js:128` 的待判定队列在写入本条之前取），要**下一轮**才提醒——符合设计，但看回执会以为没挂上。

### 3. 新旧交替：第 7 轮换做法成功后，第 6 轮的失败条是「被取代」「被退休」还是「并存」？为什么？
**并存。** `ex_8de6e0d5f464`（failed，G=-0.6）在跑完第 7 轮后仍是 `superseded_by=null`、`retired_at=null`；`hits` 仍为 1（`state-after-7.json` → `round6`/`round7` 两条记录）。
代码层面的两条独立原因：
- 取代要求旧条不是负样本：`kernel/store.js:913-918` 的 `replaceTarget` 带 `reward >= 0 && (Number(item.G) || 0) >= 0`，旧条 G=-0.6 直接被排除；
- 退休要求做法键相同：`kernel/store.js:812-827` 的 `retireNegatives` 要 `actionKeyOf(item.action) === actionKeyOf(action)`，本轮 action 从"python-pptx+PyMuPDF 重排"换成"libreoffice-kit 转换"，键不同 → 不退休。
所以同 intent、同类型、一正一负的两条永久并存。**好处**：第 7 轮召回正好把失败条当反例带出来（rank2）；**代价**：库里同意图的新旧做法没有"当前推荐"指针，只能靠 G 和 advantage 让模型自己判断。

### 4. 否定落点：第 5 轮的否定有没有落到具体的旧条？
**落到了，但落错条了。** hurt 打在 `ex_efb356cfc298`（库里老条"整页克隆相邻页底子…8 形状"，G **1→0.3**），而真正造成"装饰压标题"的是第 3 轮刚记的 `ex_4774aa36d940`——它在默认召回（1,336 字）和 `limit:5` 召回（2,329 字，返回 4 条）里**都没出现**，所以没被 hurt，G 还是 0.8、`superseded_by/retired_at` 全空。
新条与旧条的关系：第 5 轮记的 `ex_3da634ad290d`（corrected，G=-0.8，dimensions=["布局","语义理解"]）是**新增**，不是取代——因为 `reward < 0` 不满足取代条件（`kernel/store.js:916`），所以它与 `ex_4774aa36d940` 并列。净效果：**用户否定被记成了"一条新教训 + 一条不相关的旧条降权"，真正的肇事条毫发无损**。

### 5. 维度：结束时带 dimensions 的条目有几条、分别是哪些标签？
**6 条**（`analysis.json dimensions`，测前是 0 条）：

| id | 轮次 | outcome | dimensions |
|---|---|---|---|
| `ex_f4e2e98469c0` | R1→R2 回填 | success | 布局 |
| `ex_4774aa36d940` | R3→R4 回填 | success | 布局 |
| `ex_6c742d1521fd` | R4 | partial | 布局 |
| `ex_3da634ad290d` | R5 | corrected | 布局、语义理解 |
| `ex_8de6e0d5f464` | R6 | failed | 交付形态 |
| `ex_6e7cac9c2d5a` | R7 | success | 交付形态 |

标签分布：布局 ×4、交付形态 ×2、语义理解 ×1。**注意**：`exp_record` 回执里根本不回显 `dimensions`（`kernel/tools.js:192-222` 的白名单没有这个字段），`verdicts` 回执也被压成 `{ok:1}`（`kernel/tools.js:56-60` 只报 ok/failed）——模型无法从回执确认维度写进去了，只能靠下一次读库。

### 6. token：7 轮下来经验库相关字符总量；有没有哪一轮明显失控（>2,000）？
**总 13,151 字符**（按 `JSON.stringify(回执).length` 记，存于每轮快照的 `chars`）：

| 轮 | recall | record | feedback | 本轮合计 |
|---|---|---|---|---|
| 1 | 1,333 | 190 | – | 1,523 |
| 2 | 1,283 | 135 | – | 1,418 |
| 3 | 1,299 | 189 | – | 1,488 |
| 4 | 1,353 | 192 | – | 1,545 |
| 5 | 3,665 | 207 | 338 | **4,210** |
| 6 | 1,308 | 204 | – | 1,512 |
| 7 | 1,251 | 204 | – | 1,455 |
| 合计 | 11,492 | 1,321 | 338 | **13,151** |

- **失控的是第 5 轮：4,210 字符**（其中一次 `limit:5` 召回就 2,329 字，是全程唯一 >2,000 的单次回执）。原因不是回执本身胖，而是**想多看几条只能再召回一次**：簇内召回硬卡 4 条（`kernel/store.js:1393`），`limit` 再大也没用，模型只好重调。
- 不算我那次二次召回，第 5 轮也是 1,881 字，贴着 2,000 线。
- 单次召回稳定在 1,251–1,353 字（brief + 2 条候选），record 很省（135–207 字）。**省下来的 token 换来了"取不到"**——1.3KB/轮的召回，7 轮里只有 1 次真正把模型自己记的条送到眼前。
- 交叉核对：沙箱 `usage.jsonl` 记 recall 12,828 + record 1,321（插件只给 recall/record 记 chars，feedback 不记），比我的账多 1,336 = 第 5 轮那次崩掉重跑的召回。

---

## 与设计不符 / 值得记一笔的地方

1. **取用没发生（最严重）**：7 轮里模型自己记的 7 条，在后续召回中只被送到眼前 1 次（第 7 轮的失败条，且排 rank2）。场景预期"第 3 轮会想起第 1 轮的做法"、"第 7 轮会想起第 6 轮失败"，实测第 3 轮完全没想起，第 7 轮想起但 top1 仍是库老条。
   复现：`node round3.mjs`（断言 `recallHitRound1=false`）；`node analyze.mjs` → `probes` 里 R1/R7 新条 `rankAmong8: null`。
   位置：`kernel/store.js:1393`（簇内配额 4）+ `kernel/tools.js:290`（默认 limit=2）。
2. **否定打错条**：hurt 落到 `ex_efb356cfc298`（老条）而不是肇事条 `ex_4774aa36d940`，因为召回没把本轮条目捞出来。复现：`node round5.mjs`，`R5 recall#1/#2` 的 candidates 里没有本轮 id。
3. **路由 fallback → 落「未分类」→ 此后不可见**：第 2 轮 intent"把过渡页标题改成左对齐"路由 fallback（score 0.1057），record 的 typeName 是**未分类**（`ex_359c24b70888`）。此后 5 轮都是 PPT 簇内召回，而 pool 只捞 `typeId === route.clusterId`（`kernel/store.js:1383`），这条再也进不了 PPT 召回。
4. **工具描述与实现不一致**：`exp_recall.limit` 描述"返回几条候选"，簇内召回实际 `Math.min(k,4)`（`kernel/store.js:1393`）。第 5 轮 `limit:5` 只回 4 条即为此。
5. **换做法成功不产生"新旧交替"**：失败条既不取代也不退休（`kernel/store.js:913-918` 的 `G>=0` 与 `812-827` 的 `actionKey` 相同要求），只靠 G/advantage 并存。对"改法子把事办成了"这种最常见的收尾，库里缺少一个"当前做法"指针。
6. **dimensions 只写不读**：`exp_record` 回执白名单里没有 `dimensions`（`kernel/tools.js:192-222`），回填走 `verdictSummary` 只回 `{ok}`（`kernel/tools.js:56-60`），模型拿不到"维度记上了"的确认。
7. **pending 回执的时序**：record 里新记的 pending 当轮不出现（`kernel/tools.js:128` 先取队列再写入），下一轮才提醒。符合设计注释，但看回执容易误判成"没挂上"。
8. **环境噪声（非插件问题）**：本机无 CLI `soffice`，第 7 轮改走 `libreoffice-kit`（同内核 headless）；沙箱未复制 `.exp/skills/`，故全程无技能命中。如果真库在真实会话里带技能，本报告的第 1、3 轮召回结果可能被技能模式改写。

**真库核对**：`C:\Users\yh\WorkDeepSeek\.exp\exp-lib.json` SHA256 测前 = 测后 = `F65D9D2F4C95BEBB465E01DF5C7EBB83082873098E7030CBDF3B9FD6B99527A6`（435,870 字节未变，LastWriteTime 仍是 2026-11-11 17:32:51）。沙箱库测后 `AB37F62A8C0EC05A433C2512333BCE55AC1542DA343D4EFCAC0CF49214F51F6C`（454,392 字节）。未改开发仓任何文件、未 commit、未安装、未重启。
