# 0.20.6 黑盒真实使用测试

只从**用户可见入口**验 0.20.6：`npm pack` 产物 → 包入口 `apply` → 面板 HTTP API → 客户端产物静态检查。
不读实现源码、不改产品代码、不碰真实 `.exp`、不装进当前 profile（只解压 tgz 后 `import`）。

## 跑法

```bash
# 全量（自己 npm pack + 解压到临时目录，跑完打印临时目录路径）
node tools/blackbox/blackbox-0206.mjs

# 已知 BUG 也算失败（修完后用它验收）
node tools/blackbox/blackbox-0206.mjs --strict

# 复用已解压的 package 目录（跳过 pack，调检查更快）
node tools/blackbox/blackbox-0206.mjs --pkg=<...>/extract/package

# 保留工作目录（默认也保留，方便看产物；--keep 只是显式声明）
node tools/blackbox/blackbox-0206.mjs --keep
```

前置：Node ≥ 22、`npm`（用同目录 node 的 npm-cli.js）、Windows 自带 `tar`。

沙箱注意：这个环境里 Node 起子进程只能用 `stdio: 'inherit'`（`pipe` 会 EPERM），
所以 `npm pack` / `tar` 都走 inherit；脚本里不要改回默认 pipe。

## 退出码

| 码 | 含义 |
|---|---|
| 0 | 契约检查全绿（已知 BUG 单独列出，不算失败） |
| 1 | 契约检查有回归（或 `--strict` 下已知 BUG 未修） |
| 2 | 脚手架/环境错误（pack 失败、tar 失败、包入口 import 失败等） |

输出记号：`ok` = 通过；`RED` = 已知产品 BUG 的红用例（断言的是**正确行为**）；`FAIL` = 契约回归。

## 覆盖的检查（36 项 = 33 契约 + 3 个 BUG 用例）

> 第二轮（2026-11-15，main `d3b7c22`）：**33/33 契约通过、3 个 BUG 用例全部转绿（0 红）**，
> `--strict` 也退出 0。新增 C7/C8（旧库别名+自由标签）、D7（设置换根）、E7（坏 manifest 且无 buckets）。

| 分组 | ID | 检查 |
|---|---|---|
| A 安装包/工具面 | A1 | tgz 版本 0.20.6，含 plugin/client/kernel/ui/migrate 工具 |
| | A2 | 包入口 `{ name:'dsh-engram', inject:['tools','systemPrompt'], apply }` |
| | A3 | `apply`（async）注册 7 个工具，含 `engram_review`，无重复 |
| | A4 | 每个工具参数 schema 能过宿主严格校验：参数名不撞 JSON Schema 关键字（`type`/`description`/…）、`type` 合法、`description` 非空 |
| | A5 | 没有遗留 0.19 工具名 |
| | A6 | 7 个工具各做一次最小调用（含 `engram_review action=due`）不抛异常；`engram_skill_attach` 对不存在技能明确报错 |
| B 新用户 | B1 | 设置父目录 → 数据根是 `<父目录>/.exp` |
| | B2 | `/health` live、0.20.6 |
| | B3 | 首次 `/types` 有 ≥4 个默认分类，且 `.exp` 真的被创建 |
| | B4 | `/record` 回执有 id / G / 缺动作标签的 `tagWarning` |
| | B5 | `/experiences` 1 条、`/state.totals.visible` 1 |
| | B6 | 第二条同标签经验 → `/graph` 出现 `kind=label` 的同标签边，`label='课件'`，`strength>0` |
| | B7 | `/tag-registry` 四面分组、`required` 含 object/action |
| C 升级（0.19 旧字段库） | C1 | 旧单文件库可读（2 条 / totals 2） |
| | C2 | 用户自定义分类不被默认分类覆盖，count 正确 |
| | C3 | 缺 verdict/registeredAt 等新字段的旧行可读，intent/类型不丢 |
| | **C4** | **旧标签读时归一**（红：列表/详情/图仍显示 `DSH-Engram`） |
| | C4b | 查询侧归一已生效：旧名/新名召回命中一致 |
| | C5 | 读旧库不改盘（文件一字不变） |
| | C6 | 升级后继续记录，旧数据不丢（2→3 条） |
| | C7 | 旧库「别名 + 自由标签」混用：别名归一成 DSH插件/智能体平台，自由标签（偶发词/项目甲）原样保留 |
| | C8 | 自由标签进词表规则：用 2 次的落 `other` 组可复用，只用 1 次的不进词表 |
| D 页面契约 | D1 | `/settings` 有 dataDir / spec.ui（graphPalette、graphSurface） |
| | D2 | 有数据时 `/types` 每条都有数字 count；未分类/显式类型条数正确 |
| | D3 | `/graph` 结构（nodes/edges/byKind/total），边只有 root/type/label 三类 |
| | D4 | 客户端产物含 `eng:graphTagEdges`、`eng:graphPalette`、`eng:density`（图开关是 localStorage） |
| | D5 | 未知路由 404、错方法 405，错误体有 code |
| | D6 | 连续两次 `/state` totals 一致（刷新不漂） |
| | D7 | 设置换根：新根是空库、写入落到新根，切回原根数据还在且不串库 |
| E 空态/坏数据 | E1 | 空库：`/state` 200、`/experiences` 空但有 notice、`/graph` 不崩 |
| | **E2** | **坏 manifest 必须报错**（第一轮红，0c8f60c 已修） |
| | E3 | 缺分片（声明 3 实 0）→ `store-unreadable` + notice（对照组） |
| | E4 | 不可创建的数据根：`/record` 明确失败并带 code |
| | E5 | 坏库下 `/validate` 结构正常（有 problems 数组，不崩） |
| | E6 | 空库 `/types` 也带数字 count（第一轮红，0c8f60c 已修） |
| | E7 | 坏 manifest **且没有 buckets 目录**：列表/图都给 storeError+notice，不说成「没有找到经验库文件」 |

## 第一轮发现的 3 个 BUG（`0c8f60c` 已修，第二轮全部转绿）

> 复验结论（2026-11-15，main `d3b7c22`）：C4 / E2 / E6 三条红用例现在都通过；E7（坏 manifest 且无 buckets）
> 与 C7/C8（别名 + 自由标签）是第二轮补的真实路径，也全绿。**连续两轮无新 BUG。**

### C4 旧标签读时不归一：同一标签在界面上有两个名字

- **现象**：`/tag-registry` 与标签选择器显示 `DSH插件`，但 `/experiences` 列表行、`/experience` 详情、`/graph` 的同标签边 `label` 仍是 `DSH-Engram`。`EigenFlux` → `智能体平台` 同理。
- **最小复现**（旧单文件库，2 条 `context:['DSH-Engram', …]`）：
  ```bash
  GET /exp-ui/api/experiences        # rows[0].context === ['DSH-Engram','校验']
  GET /exp-ui/api/experience?id=…    # row.context 同上
  GET /exp-ui/api/graph              # edges[kind=label].label === 'DSH-Engram'
  GET /exp-ui/api/tag-registry       # 只有 DSH插件，没有 DSH-Engram
  ```
- **影响**：显示不一致（列表/图上还是实例名，选择器是规范名）；筛选与召回**不受影响**（C4b 证明查询侧已归一）。计划书 P0 的「旧数据读时归一」只在词表落地，行数据没落地。
- **建议**：行输出处（列表行、详情行、图的 label 边）统一走一次 `canonicalTag`；单独一个提交，覆盖三类出口。

### E2 坏 manifest 被静默当成空库

- **现象**：`.exp/manifest.json` 是非法 JSON 时，`/experiences` 返回 `notice: ""`、`storeError: null`、`total: 0`；`/graph` 同样 200 + 空；`/state.notice` 也是空串。用户看到「还没有经验」而不是「库读不了」。
- **对照**：分片文件缺失/条数不符时**能**正确报 `store-unreadable` + notice（E3），说明损坏检测链路存在，只有 manifest 解析失败这一条漏了。
- **最小复现**：
  ```bash
  mkdir -p <tmp>/.exp/buckets
  echo '{ this is not json' > <tmp>/.exp/manifest.json
  # 指向 <tmp>/.exp 后：
  GET /exp-ui/api/experiences     # notice='' storeError=null total=0   ← 期望：明确的 store-unreadable
  ```
- **影响**：数据看起来「凭空没了」，用户可能误以为库被清空，进而做覆盖性操作。
- **建议**：manifest 存在但解析失败 → 走 `store-unreadable`，`message` 写明「manifest.json 解析失败」+ 文件路径。

### E6 空库 `/types` 不返回 count 字段（API.md 契约不一致）

- **现象**：全新空 `.exp` 下 `/types` 的 7 条类型行只有 `{id,name,description,source}`，没有 `count`；`ui/API.md` 把该行写成 `{ id, name, description, system, count: 4 }`。有数据后 count 正常出现。
- **影响**：轻微。UI 用 `count || 0` 兜底，用户看到 0，功能不受影响；但契约测试/第三方调用方若按文档读 `count` 会拿到 `undefined`。
- **最小复现**：`mkdir -p <tmp>/.exp` → `GET /exp-ui/api/types`（7 条全无 count）。
- **建议**：preset 路径补 `count: 0`；顺手让空库也返回 `system` 字段。

## 未验项

- **真机观感**：本分支只跑 API/产物层，关系图渲染、动画、开关点击后的视觉效果未验（无浏览器控制）。
- **安装/升级到真实 profile**：按边界要求未做（不装当前 profile）；tgz 只做解压 + `import`。
- **0.19.46 真实旧库**：用「构造旧字段库」替代（单文件 `exp-lib.json`，行只有 0.19 字段）；真实旧库副本未取（不动真实 `.exp`）。
- **Windows ACL 级只读目录**：用「父路径是文件」模拟不可创建（E4），未构造 ACL 只读目录。
- **多进程并发写**：未测（需两个进程同时写同一 `.exp`）。
