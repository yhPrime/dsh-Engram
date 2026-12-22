# 工作空间清场账本（v5 起点，2026-12-22）

## 授权与边界

用户确认“就按忆痕重构总图 v5 来做，先搞内核”，并要求之前先清理过时计划书、脚本产物、开发/测试中间产物和不符 v5 的目录结构；随后批准了清场与 K0 方案。

只清本仓活动工作树。保留旧分支、tag、`.release/`（main 工作树）、`备份/`、真实数据、装好的插件和 DSH profile；不动远端。

## 清场前

- 分支/提交：`dev` @ `83627d80b9af0a1f2802936a00984d675d8241bf`，工作树干净。
- 归档：annotated tag `archive/pre-v5-0.61.1` 指向该提交；旧 `dev`、`main`、其他分支和 tag 都保留。
- Tree：`00540aff8dd483b9a967a880959d479fd75522d3`，tracked **1,737 文件**。
- 主要体量（清场前）：

| 目录 | 文件 | 大小 |
|---|---:|---:|
| kernel/ | 758 | 23.07 MB |
| docs/ | 389 | 31.21 MB |
| .release/ | 245 | 30.61 MB |
| 归档/ | 313 | 8.50 MB |
| tools/ | 132 | 1.96 MB |
| vendor/ | 62 | 1.75 MB |
| client/ | 21 | 0.73 MB |
| ui/ | 55 | 0.75 MB |
| eval/ | 15 | 0.11 MB |
| channel/ | 8 | 0.03 MB |
| 备份/ | 71,623 | 288.56 MB |

- 旧计划：根 `任务计划书.md` 为 v7.1；`docs/计划书/` 已空；旧计划分在 `归档/计划书-2026-12-11/` 与 `归档/计划书-2026-12-22/`。
- 旧过程证据：`docs/过程/` 367 文件 / 30.93 MB；另有未跟踪的旧 `docs/过程/evidence/**` 日志。
- 临时/依赖残件：`_tmp/entry-test-data/` 3 文件；旧 `node_modules/` 18 文件（仅旧依赖）。
- 失效 worktree 元数据 3 个：两个 Temp 路径、`_worktrees/iter-020`；均不存在目标目录。

## 做了什么

1. 在 `83627d8` 建 tag `archive/pre-v5-0.61.1`，再切到 orphan 分支 `v5/main`。旧 tracked 1,737 文件全部退出活动树但仍可由 tag 回读。
2. Git 切换在 Windows 上被旧归档的超长路径挡住；用 `git -c core.longpaths=true switch --orphan v5/main` 完成，未改名、未丢历史。
3. 清掉切换后仍留在活动树的未跟踪旧件：
   - `docs/`：9 文件 / 127,237 B
   - `归档/`：21 文件 / 800,154 B
   - `_tmp/`：3 文件 / 14,597 B
   - `node_modules/`：18 文件 / 797,103 B
4. `git worktree prune -v` 删掉 3 个失效 worktree 元数据；现存两个 worktree：主树 `v5/main` 与 `.release`（`main` @ `08e9503`，git 状态 clean、ahead 2）。
5. 新活动树只写 v5 文档与配置：`docs/architecture/blueprint-v5.md`、HTML 快照、ADR-0000、K0 计划、`README.md`、`项目信息.md`、LICENSE、`.gitignore`、`.gitattributes`、本账本。
6. 新 `.gitignore` 把 `.release/`、`备份/`、`node_modules/`、`_tmp/` 等排除出活动树。

## 清场后与回读

- 活动树 tracked 文件：10（清场基线）。旧实现、旧计划、旧证据不在活动树；路径全部可由 tag 回读。
- 回读样例（验收时实际执行）：
  - `git show archive/pre-v5-0.61.1:kernel/kernel.js` 可取回旧内核源码。
  - `git show archive/pre-v5-0.61.1:任务计划书.md` 可取回旧 v7.1 计划。
  - `git show archive/pre-v5-0.61.1:docs/过程/工作空间清理账本-20261222.md` 可取回上一轮清理账本。
- 保留资产核对：`备份/` 仍 10 个顶层备份目录、71,623 文件 / 302,580,582 B；`.release/` 仍 245 文件 / 32,099,630 B、HEAD `08e9503`、状态 clean；`main` 与既有 tag 未移动。
- 不触碰的：真实数据、`%DSH_HOME%` 配置/安装、DSH 运行中进程、远端 GitHub。

## 未做的事

- 未删除 `.release/`、`备份/`、任何旧分支/tag，也未执行 `git gc`。
- 未把旧 `kernel/`/`client/`/`ui/` 改名迁进新目录；v5 从自持内核 K0 重起。
- 未安装新内核到 DSH、未重启、未发布。
