/**
 * 从开发仓生成标准 DSH 插件发布仓。
 *
 * 开发仓是「一个包 + 两个内部分层目录」（kernel/ 引擎、ui/ 控制台），
 * 发布仓保持同样的目录结构，只替换版本号与元数据：
 *
 *   dsh-Engram/
 *     package.json        ← 唯一插件清单（dsh.bundle + dsh.client）
 *     plugin.js           ← 唯一入口：工具面 + 控制台 API
 *     cordis.patch.yml
 *     icon.svg
 *     kernel/*.js
 *     ui/client.js ui/shell.js ...
 *     ui/locale/*.json
 *
 * 不再做 import 路径改写：发布仓与开发仓同一套相对路径。
 *
 * Run: node tools/build-release.mjs [releaseRepoPath]
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const devRoot = path.dirname(here)
const releaseRoot = path.resolve(process.argv[2] || path.join(devRoot, '..', 'dsh-Engram'))

const ROOT_FILES = ['index.js', 'plugin.js', 'client.js', 'cordis.patch.yml', 'icon.svg']
const KERNEL_FILES = ['index.js', 'plugin.js', 'core.js', 'engine.js', 'settings.js', 'store.js', 'shard-store.js', 'kernel.js', 'retrieval.js', 'cluster.js', 'skills.js', 'import-skill.js', 'tools.js', 'auto-record.js', 'git-sync.js', 'github.js', 'github-device.js', 'github-transport.js', 'chat-save.js', 'brief.js', 'session.js', 'token-budget.js', 'ooxml.js', 'artifact-diff.js', 'experience-classify.js', 'tag-registry.js', 'tag-rank.js', 'family-tools.js', 'family-name.js', 'family-registry.js', 'objects.js', 'action-split.js']
const UI_FILES = ['shell.js', 'live.js', 'mock.js', 'data-source.js', 'icons-gallery.js']

function copyFile(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true })
  fs.copyFileSync(from, to)
}

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true })
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const source = path.join(from, entry.name)
    const target = path.join(to, entry.name)
    if (entry.isDirectory()) copyDir(source, target)
    else copyFile(source, target)
  }
}

// 清理旧的发布结构（保留 .git 与发布记录）
for (const entry of fs.readdirSync(releaseRoot)) {
  if (entry === '.git' || entry === 'RELEASES.md') continue
  fs.rmSync(path.join(releaseRoot, entry), { recursive: true, force: true })
}

// 包根
for (const file of ROOT_FILES) copyFile(path.join(devRoot, file), path.join(releaseRoot, file))
copyFile(path.join(devRoot, 'kernel', 'LICENSE'), path.join(releaseRoot, 'LICENSE'))
copyFile(path.join(devRoot, 'kernel', 'THIRD-PARTY-NOTICES.md'), path.join(releaseRoot, 'THIRD-PARTY-NOTICES.md'))

// 引擎
for (const file of KERNEL_FILES) copyFile(path.join(devRoot, 'kernel', file), path.join(releaseRoot, 'kernel', file))

// 控制台
for (const file of UI_FILES) copyFile(path.join(devRoot, 'ui', file), path.join(releaseRoot, 'ui', file))
copyDir(path.join(devRoot, 'ui', 'locale'), path.join(releaseRoot, 'ui', 'locale'))
copyFile(path.join(devRoot, 'ui', 'API.md'), path.join(releaseRoot, 'ui', 'API.md'))
// 运维工具：安装包里也能直接跑标签迁移（默认 dry-run）
copyFile(path.join(devRoot, 'tools', 'migrate-tags-v2.mjs'), path.join(releaseRoot, 'tools', 'migrate-tags-v2.mjs'))
copyFile(path.join(devRoot, 'tools', 'split-actions.mjs'), path.join(releaseRoot, 'tools', 'split-actions.mjs'))
copyFile(path.join(devRoot, 'tools', 'flatten-types.mjs'), path.join(releaseRoot, 'tools', 'flatten-types.mjs'))
// 0.37.0：p95 读数脚本原先只存在于发布仓（0.36.12 手动放的），每次构建都会被清掉；收进开发仓并纳入清单。
copyFile(path.join(devRoot, 'tools', 'graph-perf-report.mjs'), path.join(releaseRoot, 'tools', 'graph-perf-report.mjs'))

// 清单：沿用开发仓的 exports / dsh 声明，只换版本与发布用字段
const devPkg = JSON.parse(fs.readFileSync(path.join(devRoot, 'package.json'), 'utf8'))
const version = devPkg.version
const pkg = {
  name: 'dsh-engram',
  version,
  description: devPkg.description,
  type: 'module',
  main: './index.js',
  exports: devPkg.exports,
  files: devPkg.files,
  icon: './icon.svg',
  dsh: devPkg.dsh,
  engines: devPkg.engines,
  peerDependencies: devPkg.peerDependencies,
  peerDependenciesMeta: devPkg.peerDependenciesMeta,
  keywords: devPkg.keywords,
  license: 'MIT',
  author: 'yhPrime',
  repository: { type: 'git', url: 'git+https://github.com/yhPrime/dsh-Engram.git' },
  homepage: 'https://github.com/yhPrime/dsh-Engram#readme',
  bugs: { url: 'https://github.com/yhPrime/dsh-Engram/issues' },
}
fs.writeFileSync(path.join(releaseRoot, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`, 'utf8')

fs.writeFileSync(path.join(releaseRoot, 'README.md'), `# dsh-engram

Engram（记忆痕迹）：经验与技能引擎 + **经验库控制台**，一个标准 DSH 插件。

## 安装

\`\`\`bash
npm pack
dsh plugin --profile <profile> add ./dsh-engram-${version}.tgz
\`\`\`

重启 DSH 后只出现**一个**插件行「dsh-engram」：左侧栏多出「经验库」，控制台含概览 / 关系图 / 经验 / 检索 / 记录 / 技能 / 类型 / 使用记录 / 设置；工具面 \`exp_record / exp_recall / exp_feedback / exp_consolidate / exp_type\` 同包内的 \`/exp-ui/api\` 一并生效。

## 结构

| 路径 | 作用 |
|---|---|
| \`plugin.js\` | 唯一入口：kernel 工具面 + 控制台 API |
| \`cordis.patch.yml\` | 只插一条 \`engram\` 行 |
| \`kernel/\` | 引擎：存储、检索、簇路由、沉淀、反馈、技能 |
| \`ui/\` | 控制台：\`client.js\`（界面）、\`shell.js\`（API）、\`live.js\`/\`mock.js\`（数据源） |
| \`icon.svg\` | 插件图标（经验库自有标记） |

## 配置

在 DSH 插件行或 \`~/.dsh/engram/settings.json\`：

- \`dataDir\` / \`currentRoot\`：经验库目录（含 \`exp-lib.json\`）
- \`source\`：\`live\`（默认）或 \`mock\`（仅演示）
- 内核参数：\`hint\`、\`usageLog\`、\`feedbackEta\`、\`routing\`、\`maxTypes\` 等，全部可在控制台「设置」页修改。

## Git 备份

控制台「设置 → Git 仓库备份」里填远端，库就是一个普通 git 仓库（\`<dataDir>/.git\`）：

- **远端**：\`https://…\` / \`ssh://…\` / \`git@host:path\` / 本机绝对路径；地址里不要写账号密码，https 用单独的 **token** 字段（只存在本机 \`settings.json\`，推送时走 \`http.extraHeader\`，错误信息里打码）。
- **网络**：GitHub 请求先走 Node fetch；如果机器装了 TLS 拦截代理（Node 自带 CA 验不过，界面会显示 etch failed），会自动导出 Windows 根证书并按需缓存到 ~/.dsh/engram/system-ca.pem 后重试。\n- **GitHub 账号**：直接「用 GitHub 登录（免 token）」走 OAuth 设备码——浏览器打开验证页、输入一次性代码即可，token 自动存进本机设置（**不用手贴 PAT**；token 字段只作后备）→「加载我的仓库」→ 列表里点「用这个」，自动保存地址、初始化并推送；列表里没有合适的，就填个新仓库名，「新建仓库并推送」（GitHub 上建**空**仓库，不会撞初始提交）。
- **动作**：初始化仓库（\`git init\` + 设 \`origin\`）、提交并推送（\`add -A -- .\` → commit → push）、拉取（只做 \`--ff-only\`，有分叉不自动合并）。
- **自动备份**：\`autoBackupMinutes\` 大于 0 时按间隔自动提交推送（最小 15 分钟；没有改动会跳过）。
- API：\`GET /exp-ui/api/sync\` 看状态，\`POST /exp-ui/api/sync\` 带 \`{action:"init"|"push"|"pull"|"status"}\`；GitHub 相关用 \`POST /exp-ui/api/github\`。

## 技能与脚本

经验沉淀出来的技能是**完整技能包**，不是一段散文：

- \`<dataDir>/skills/<slug>/SKILL.md\`（frontmatter name/description + 正文）
- \`<dataDir>/skills/<slug>/scripts/\`（脚本附件，登记在 \`skill.json\` 的 \`files\`，并在 \`SKILL.md\` 维护「## 脚本」清单）
- 沉淀时可带：\`exp_consolidate\` 的 \`body\`（手写正文）/ \`files\`（脚本路径）/ \`install\`（同时装成 DSH 可加载技能）
- 已有技能补料：\`exp_skill_attach\`（files / body / install）
- 控制台「技能」页显示文件数，选中技能可「装到 DSH」（复制到 \`$DSH_HOME/skills/<slug>/\`，之后 \`skill\` 工具就能加载）

## 借鉴与致谢

这个插件是长期迭代出来的，不少设计来自公开项目与 DSH 生态。写清楚借了什么，免得以后当成原创：

| 来源 | 借了什么 | 体现在哪 |
|---|---|---|
| [asdfd3/3d-memory-sea](https://github.com/asdfd3/3d-memory-sea) | 星海式关系图：球面簇布局、真三维透视投影、左键轨道旋转 / 滚轮推拉、按深度排序遮挡、流光与景深 | 控制台「关系图」页（0.9.0 起） |
| [Yuuyuko-uu/dsh-xingxi](https://github.com/Yuuyuko-uu/dsh-xingxi) | 悬停只亮邻居、其余压暗；越新越亮的新近度表达；镜头自动适配 | 关系图交互（0.10.0 起） |
| [DeepSeek Harness](https://github.com/deepseek-ai)（\`@deepseek-ai/dsh-client-modules\` 与 sidebar/slot 契约） | 插件双半结构、\`dsh.client\` 客户端 bundle 约定、\`sidebar.panellist\` 只返回图标本体的契约 | \`plugin.js\` / \`client.js\` 的整体形态 |
| [omdsh-dev/dsh-mnemon](https://github.com/omdsh-dev/dsh-mnemon) | 本插件早期是它的记忆空间 Provider；分类型、按簇召回、经验与技能分层都从这套思路长出来 | kernel 的类型 / 簇 / 技能模型（0.11.0 起已解耦，不再依赖） |
| 本仓库前身 \`dsh-exp-lib-provider\`（同作者） | \`exp-lib.json\` 存储格式、反馈学习率、退休 / 取代语义 | \`kernel/store.js\` 的兼容路径，源码里用 \`@legacy-provider\` 标注 |

关系图的**配色不借任何预设主题**：默认直接读 DSH 运行时的主题 token（\`--dsw-alias-brand-primary\` 等），跟随你当前主题变化；预设配色只在手动选择时接管。

### 历史沿革

1. \`dsh-exp-lib-provider\`：作为 dsh-mnemon 的记忆空间 Provider，只提供数据面。
2. \`dsh-engram\` 0.1–0.10：独立成「引擎」+「控制台外壳」两个插件。
3. \`dsh-engram\` 0.11：合并为**一个插件**（工具面 + 控制台同包同入口），与记忆插件彻底解耦。

## 许可

MIT，第三方声明见 \`THIRD-PARTY-NOTICES.md\`。
`, 'utf8')

// 发布仓 README 以开发仓为准：安装版本、最近能力、工具清单只维护一份，避免发布时回退成旧介绍。
copyFile(path.join(devRoot, 'README.md'), path.join(releaseRoot, 'README.md'))
// README 配图：发布仓清理时会被删掉，必须跟着一起复制，否则 GitHub 上全是裂图。
copyDir(path.join(devRoot, 'docs', 'images'), path.join(releaseRoot, 'docs', 'images'))

fs.writeFileSync(path.join(releaseRoot, '.gitignore'), `node_modules/\ndist/\n_tmp/\n*.tgz\n*.log\n.exp/\n`, 'utf8')

if (!fs.existsSync(path.join(releaseRoot, 'RELEASES.md'))) {
  fs.writeFileSync(path.join(releaseRoot, 'RELEASES.md'), '# 发布记录\n', 'utf8')
}
console.log(`release built: ${releaseRoot} (v${version})`)
