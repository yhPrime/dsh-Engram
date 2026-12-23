# GitHub 仓库 v5 呈现整理（2026-12-23）

- 授权：用户先追问 GitHub 是否完全符合 v5；说明旧默认分支/标签/Releases 与过时介绍后，用户明确回复“授权”，随后补充“是仓库的一切哦，文档介绍，关于之类的，什么都别放过”。
- 范围：只整理 GitHub 远端公开呈现与活动树介绍文档；不改业务代码、不改真实 desktop profile 的禁用安装、不提交本地 `docs/API key/`、不发布新版本或新 Release。

## 整理前实地基线

- 默认 `HEAD → main = caab71dbbac8365ee1a8b8effffb07b7bdda93b3`；`dev = d1bc6ddf7277cad823061833fe31b9ef12e4cdb7`；v5 分支 `v5/main = abd21ab8f05513a4e34efae8e38ec41d59a58d63`。
- 远端共 104 个旧版本标签，全部是带注解 tag 对象；本地标签对象并非全部同源，故归档一律用 GitHub API 指向远端原始 tag SHA，不覆盖或重打标签。
- GitHub Releases：36 个（35 公开正式 + 1 预发布），含 34 个附件；最新公开 Release 为 v0.61.1，仍链接旧版本。
- 仓库 About：默认 `main`；旧描述“带时效治理与标签分类的经验/技能引擎…”已不准确；homepage 指 `/releases`；15 个旧 topics；Wiki/Projects 开启但实际为空（wiki.git 不存在、projects API 404、Pages 404、environments 0、hooks 0）。
- 根 `README.md` 仍写 K8c-1、793/793、未安装、下一步 K8c-2；已远离实际 v5 交付。
- 原始备份：`%TEMP%\engram-github-pre-v5-archive-5e245fa4` 中 `heads.txt`、`tags.txt`、`repo-before.json`、`releases-before.json`（36 条，含发布 ID、tag_name、正文、附件元数据）；临时目录保留供回滚与核验。

## 已执行并核验

1. **默认分支**：GitHub API PATCH 仓库为 `default_branch: v5/main`；再读回为 v5/main。
2. **旧分支归档**：API 新建 `archive/pre-v5/main`、`archive/pre-v5/dev`，对象 SHA 分别与原 main/dev 一致；确认后删除原 `heads/main`、`heads/dev`。最终仅三个 heads：v5/main 与两个 archive/pre-v5/*。
3. **104 个旧标签对象归档**：只建 `refs/tags/archive/pre-v5/<原名>` 指向远端原始带注解 tag 对象；逐项比对 104/104 基础对象 SHA 全部一致。
4. **36 个 Releases 保全**：逐个 PATCH `tag_name = archive/pre-v5/<原标签>` 且 `draft:true`；最终 API 回读 total=36、draft=36、published=0、全部 tag_name 在归档命名空间、attachments=34 与整理前一致；`/releases/latest` 返回 404。旧内容与附件未删除，可编辑后重新发布。
5. **About**：description 更新为当前 v5 定位（自持内核、可替换领域包、薄适配器、GAM、睡后整理、混合检索、T0–T3、外部技能治理）；homepage 改为 v5 架构蓝图地址；topics 更新为 agent-memory、agent-skills、deepseek-harness、dsh、dsh-plugin、experience-engine、javascript、local-first、retrieval、visualization、knowledge-graph、progressive-disclosure、provenance、sqlite；关闭空的 Wiki/Projects，保留 Issues 作为反馈入口，Discussions 保持关闭。
6. **文档**：根 README 重写为当前 v5 的状态、能力、包结构、测试、真实集成、已知边界、文档索引、旧版本归档与许可；ADR-0000 增补远端归档实际命名空间；全部本地文档链接逐项验在。
7. **未变**：`main` 本地历史、真实 desktop profile 安装 `0.1.0-k8.0` 保持未启用；本地未跟踪 `docs/API key/` 不在提交。

## 用户手动收尾与复核

- 工具安全网曾以 `BLOCKED git.push-delete` 拦截原标签删除，已交用户手动执行，未绕过。用户告知“运行完了”后复扫 `git ls-remote --tags origin`：只剩 104 个 `archive/pre-v5/v*` 基础标签引用（含 peeled 行共 208 行），原版 `refs/tags/v*` 短名为 0。
- 复核 heads 仍只有 `v5/main` 与 `archive/pre-v5/main`、`archive/pre-v5/dev`；本地 `HEAD` 与 `origin/v5/main` 的代码提交 `e7c1c4a` 一致。公开呈现整理完成。

## 遗漏与补正：README 鸣谢

- 用户浏览 GitHub 上 `v5/main` 的 Markdown 时指出：结尾的“鸣谢”没加。复核旧默认线 `4d511c08157717c3e4d6416226272ac7fe6b5d0f` 的 README，确有 17 项“借鉴与致谢”；v5 README 重写时遗漏了这一整节，确属漏项，不是有意删去归属。
- 在 v5 [README](../../README.md) 的旧版本归档之后、License 之前补回“借鉴与致谢（鸣谢）”：17 项来源及原链接全部保留，逐项改写为历史影响/方向对照与 v5 实际关系，明确前身能力不等于 v5 能力。另列出 v5 真正内嵌的 `@deepseek-ai/cordis`／`@deepseek-ai/cosmokit` 修改代码及 DSH 公开接口，指向 kernel 的许可全文与 provenance；许可说明改为直接链接这些活文件。
- 同次回归还暴露上一轮 README 重写遗漏了既有回归要求的 K3 阶段名及 `feature-switch-hub`、`governance` 两包归属（测试实际报红 1 项）。已在“当前状态”补准确里程碑分组，不改测试断言；复跑全仓 **838/838** 通过。
- 没有把旧版具体模块、公式或能力冒充为 v5 现实现；没有改归档 refs、历史 Release 草稿正文、标签对象或旧版本快照。

## 回滚材料

- 远程元数据备份 `%TEMP%\engram-github-pre-v5-archive-5e245fa4` 独立于工作树，包含整理前 heads/tags 与 Releases API 元数据；归档标签和草稿 Releases 保全历史。删除的原标签短名可按备份 SHA 重新创建，实际恢复操作需按安全网要求由用户决定并执行；未做 force-push 或改写既有提交。
