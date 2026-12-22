/**
 * exp-ui — 设置 / 数据源同步 / GitHub 登录 / 会话转存相关路由。
 *
 * /settings /sync /github /pick-directory /chat-save /chat-save-probe。
 */

import fs from 'node:fs'
import path from 'node:path'
import { defaultDataDir, moveDataRoot, readEngineConfig, readGitConfig, readRuntimeEnv, readUiConfig, resolveEngramDataDir, setCurrentRoot, storageRootFor, writeEngineConfig, writeGitConfig, writeUiConfig } from '../kernel/settings.js'
import { gitCredentialStatus, migratePlaintextToken, publicGitConfig } from '../kernel/git-auth.js'
import { ensureDefaultTypes } from '../kernel/store.js'
import { gitInit, gitPull, gitPush, gitStatus } from '../kernel/git-sync.js'
import { findSessionFile, probeSessions, saveTurnAsExperience } from '../kernel/chat-save.js'
import { githubCreateRepo, githubLogin, githubRepos } from '../kernel/github.js'
import { pollDeviceFlow, startDeviceFlow } from '../kernel/github-device.js'
import { json, fail, readBody, readOf, metaOf, pluginVersion, resetSourceCache, describeDirectoryPicker, pickDirectory } from './api-core.js'
import { bootInfoOf, versionReport } from '../kernel/version.js'
import { maskToken, resolveToken, sealToken } from '../kernel/git-credential.js'
import { copyToClipboard, openExternal } from './platform.mjs'

/** 设置页可编辑项（全部都在这里，未知键不落盘）。 */
export const SETTINGS_SPEC = {
  config: [
    { key: 'memoryLine', label: '记忆线总开关', type: 'boolean', default: false, group: '记忆线', hint: '默认关（封口态）；开回即恢复记忆线', tip: '默认关闭：不注册被动召回、GAM 记忆卡、GAM 巩固流水线、图召回与记忆提示段，engram_recall 不返回记忆候选；技能目录、技能加载/披露与经验→技能沉淀保留；记忆数据一条不删，开回即恢复。' },
    { key: 'hint', label: '每轮提示段', type: 'boolean', default: true, hint: '关闭后不再向系统提示写记忆图谱用法', tip: '开启时，每轮系统提示里会多一段以「【Engram 记忆图谱】」开头的说明（条数/类型目录/用法）。关掉后要重载插件才会撤掉已经注册的那一段——保存后提示段不会立刻消失。' },
    { key: 'hintMode', label: '提示段样式', type: 'enum', values: ['slim', 'full'], labels: { slim: '瘦身（默认，约 150 字符）', full: '完整（含类型/技能目录）' }, tip: '瘦身档只写「该不该记 + 怎么用 + 条数 + 前几个技能」；完整档会列全部类型与技能，每轮固定开销约 1,300 字符。' },
    { key: 'hintSkills', label: '提示段列技能', type: 'boolean', tip: '瘦身档里是否列技能名（按顺序最多 8 个）；关掉后技能只在 engram_recall 命中时出现。' },
    { key: 'recallLimitDefault', label: '召回默认条数', type: 'number', hint: '默认 3', tip: 'engram_recall 不传 limit 时返回几条候选。显式传 limit 时按传的来（上限 8）。' },
    { key: 'autoRecord', label: '自动记录回合', type: 'boolean', default: true, hint: '默认开', tip: '0.51 起默认开启：每个回合收尾时，把这一轮的交付动作自动记成一条经验（note 里带工具序列与产物）。带三道闸——① 本回合至少有一次交付动作（写/改/跑/导出/安装/发布），纯问答与只读不记；② 同会话 intent 相似度 ≥ 阈值（默认 0.9）视为重复，只把旧经验 hits+1、不新增；③ 每会话最多 30 条（可改）。关掉后完全静默，不读会话也不写库。' },
    { key: 'autoRecordDedupeSimilarity', label: '自动记录查重阈值', type: 'number', group: '自动记录', hint: '0~1，默认 0.9', tip: '同会话内新意图与已有记录的意图相似度（去空白标点后按字符二元组 Jaccard）达到这个值，就视为同一件事：只把旧条 hits+1，不再新增。调低更容易合并（库更干净但可能误并），调高更严格。' },
    { key: 'autoRecordSessionCap', label: '自动记录每会话上限', type: 'number', group: '自动记录', hint: '默认 30 条', tip: '单个会话最多自动落多少条经验；到顶后本会话不再新增（手动 engram_record 不受影响）。调大能让长会话继续沉淀，调小防止跑飞的会话把库冲成日志。' },
    { key: 'skillAutoDraft', label: '自动沉淀候选', type: 'boolean', default: true, hint: '默认开', tip: '打开后，engram_record 写入同族连续 3 条成功经验、且没有对应技能时，自动在 skills/ 下生成一条「待固化」候选（pendingCommit:true），并在技能页显示确认/丢弃按钮；确认前不提交、不参与召回，也不会改写已有技能。置 false 即整体回滚。' },
    { key: 'skillUsageInference', label: '推断技能使用', type: 'boolean', default: true, hint: '默认开', tip: '打开后，回合成功（自动判为 success）且本会话上下文里有技能时，给这些技能各记一次「推断使用」（inferredUses），只进统计、与真实回执分开，不改 uses/helped/hurt；真实使用仍靠 engram_feedback 回填。置 false 即回滚。' },
    // 0.49.0 被动召回：模型不主动 engram_recall 时，也能在每轮开头看到 1–2 条相关经验。
    { key: 'passiveRecall', label: '被动召回', type: 'enum', values: ['off', 'shadow', 'on'], labels: { off: '关', shadow: '影子（只记账，不注入）', on: '生效（注入提醒）' }, hint: '默认 on', tip: 'on：真正把 1–2 条经验作为一条用户消息插到本轮输入前；shadow：每轮照常检索并写 usage 判据，但不改消息（想先验证准确率时用）；off：完全不读库。' },
    { key: 'passiveRecallMaxItems', label: '被动召回条数', type: 'number', group: '被动召回', hint: '默认 2，范围 1–5', tip: '每轮最多注入几条经验；默认 2。条数越多越容易混进无关经验，先别调高。' },
    { key: 'passiveRecallMaxChars', label: '被动召回字数', type: 'number', group: '被动召回', hint: '默认 600，按字符计', tip: '注入提醒的总字符上限（含标题行），默认 600；单条正文也会截断，避免一条长经验把上下文吃掉。' },
    { key: 'passiveRecallMinScore', label: '被动召回门槛', type: 'number', group: '被动召回', hint: '0~1，默认 0.20', tip: '候选平均相似度低于这个值就不注入；调高更保守（少注入、更准），调低更激进。0.20 是计划书预登记的起点。' },
    { key: 'passiveRecallCooldownTurns', label: '被动召回冷却回合', type: 'number', group: '被动召回', hint: '默认 1，0=不冷却', tip: '同一回合内最多注入一次；默认 1。填 0 时同一回合的多次 pre-step 也会各自尝试（仍按内容指纹去重）。' },
    { key: 'tagShadow', label: '标签影子对照', type: 'boolean', default: false, hint: '默认关', tip: '打开后每次召回都额外算一遍「只按标签排序」的结果（不改候选顺序与数量），用于观察标签排序与类型路由的差异；控制台检索页可临时勾选查看，不必长期打开。' },
    { key: 'tagRank', label: '标签进查询', type: 'enum', values: ['shadow', 'on', 'off'], labels: { shadow: '影子（默认，只记录）', on: '生效', off: '关' }, hint: '默认 shadow', tip: 'shadow：从意图自动抽标签，只写 usage 供判据报表，不改召回；on：把抽出的标签并进 context，走既有 contextMatch 加分（复用同一套排序，不新增打分代码）；off：完全不抽。0.30 A/B：同词 Recall 0.7333（on=off），换说法集缺失、未达 +10pp，故默认仍 shadow。' },
    { key: 'skillBodyMode', label: '技能正文模式', type: 'enum', values: ['sections', 'full', 'clip'], labels: { sections: '分节渐进披露（默认）', full: '全文', clip: '裁剪 6000 字（排障）' }, hint: '默认 sections', tip: 'sections＝默认档：必需/安全/硬约束段永不省略，其余按 intent 选 2 段，省略章节只给索引；full＝像普通技能一样通读全文（安全上限 30000 字）；clip＝只给前 6000 字并保留脚本节，仅排障用。' },
    { key: 'skillCatalog', label: '会话技能目录', type: 'boolean', default: true, hint: '默认开', tip: '命中过的技能会发一份会话级技能目录；上下文被压缩遮掉后，下一步自动补发一份替换版，模型据此按 engram_recall({skill, load:true}) 重取正文。关掉就完全退回 0.20.9 行为：每次命中都给全文，不发目录也不补发。目录条数上限 / 描述截断长度只在 settings.json 里改（catalogMaxSkills / catalogDescriptionChars），不在本页。' },
    { key: 'reuseReceipt', label: '复用短回执', type: 'boolean', default: true, hint: '默认开', tip: '同一个技能本会话已给过全文、且那条结果仍在可见上下文里时，只给 ≤400 字短回执（3 条正文二级标题锚点 + 「对不上就重取」提示），不再重发 4–7k token 的全文。关掉后每次都发全文，只用于排障。' },
    { key: 'usageLog', label: '用法日志', type: 'boolean', default: true, hint: '记录 engram_* 调用，用于使用记录页', tip: '把每次 engram_record / engram_recall / engram_feedback 的调用写进 <数据目录>/usage.jsonl，零 token 开销；关掉后「使用记录」页就没有新数据。' },
    { key: 'usageLogMaxBytes', label: '日志上限（字节）', type: 'number', tip: 'usage.jsonl 超过这个大小就轮转成 usage.jsonl.1（只保留一份旧文件）。内部有 1024 字节下限：填 1 也按 1024 生效。' },
    { key: 'feedbackEta', label: '反馈学习率 η', type: 'number', hint: '0~1，默认 0.35', tip: '每次「有帮助/没帮上」把 G 往 +1 / -1 拉的幅度。η 越大改得越快；默认 0.35。' },
    { key: 'feedbackDecayDays', label: '反馈衰减（天）', type: 'number', tip: '它不是「G 随时间自然衰减」，而是「超过天数的旧反馈事件折叠进基准 GOutcome」——折叠后 G 值不变，只是日志变短（压缩）。填 0 表示不折叠。' },
    { key: 'routing', label: '簇路由', type: 'enum', values: ['on', 'shadow', 'off'], hint: '默认 off', tip: 'on：召回先用簇路由收窄候选；shadow：只记录路由结果不实际收窄（用来对比效果）；off：全库检索。0.30 A/B：off Recall@5 0.75 ≥ on 0.7333，默认 off；on 只留显式调试。' },
    { key: 'autoAssign', label: '自动记录归族', type: 'boolean', tip: '只对自动记录（回合收尾那条）生效：它没给类型，就按簇路由归族。手动 engram_record 不再自动归族——主分类由模型自己给，没给就落「未分类」并在回执里提示补（0.21.3 计划书 §0.1 D1/D3）。' },
    { key: 'autoRouteMinScore', label: '自动记录归族门槛', type: 'number', hint: '0~1，默认 0.08', tip: '自动记录归族用的分数门槛，比召回路由的 0.17 松：自动记录的意图常是短追问，词面信号弱。调高更保守（更多落「未分类」），调低更激进（更容易归错族）。' },
    { key: 'induction', label: '归纳提示', type: 'boolean', default: true, tip: '召回到同族多条时，额外给一段「原料」让模型自己归纳共性；它明确写着「别当结论」，只是提示。' },
    { key: 'inductionMinSamples', label: '归纳最少样本', type: 'number', tip: '同族至少多少条才给归纳提示（默认 3）。' },
    { key: 'maxTypes', label: '类型上限', type: 'number', tip: '用户类型最多几个（不含系统「未分类」）。超限后新类型名会归到「未分类」并把原因写进 engram_record 的回执。' },
    { key: 'newTypesPerDay', label: '每日新类型上限', type: 'number', tip: '一天最多新建几个类型，防止类型爆炸；超了同样归「未分类」。' },
    { key: 'mergeThreshold', label: '类型合并阈值', type: 'number', tip: '重记一条「没写类型」的经验时，若同做法的旧经验相似度达到这个阈值，就继承它的类型。注意：类型名互相包含（如「文档写作」/「文档写作文案」）会直接合并，不受这个阈值影响。' },
    { key: 'replaceThreshold', label: '经验取代阈值', type: 'number', tip: '新记录与旧经验意图相似度达到这个阈值时，旧条标记为「被取代」（保留历史但不再参与召回）。' },
    { key: 'typeSimilarity', label: '类型相似度阈值', type: 'number', tip: '新建类型时，名字与已有类型的相似度（二元组 Jaccard）达到这个值就并入已有类型，不新建。' },
    // 运行环境（P1）：用于经验 appliesTo 门控；不填 = 未声明，不会因此拦掉任何经验。
    { key: 'currentModel', label: '当前模型', type: 'string', group: '运行环境', hint: '如 deepseek-flash；留空＝未声明', tip: '只用于判断经验 appliesTo.models 是否匹配：模型不在声明里 → 该经验默认不召回（includeMismatched 可查看）。不会去读宿主内部模型名。' },
    { key: 'currentTool', label: '工具版本', type: 'string', group: '运行环境', hint: '如 dsh-engram@0.19.46', tip: '对应经验 appliesTo.tools。升级插件后记得改这里：旧版本的具体步骤/命令会因此被默认隐藏，而不是被当成命令照做。' },
    { key: 'currentEnvironment', label: '运行环境', type: 'string', group: '运行环境', hint: '如 Windows / WSL / 沙箱', tip: '对应经验 appliesTo.environment，大小写不敏感。只用于范围匹配，不影响 G/Â。' },
    // —— 2026-12-22 全量开关补齐：以下键此前只在 settings.json / 内核里存在，界面没有控件 ——
    { key: 'skillCardAuto', label: '每轮自动技能卡', type: 'boolean', default: true, group: '技能披露', hint: '默认开', tip: '在每轮 pre-step 按用户最新意图词面匹配全机技能目录，命中则注入至多一张 ≤技能卡上限字符的技能卡（同会话同技能不重复）；不读记忆图、不注入正文、不受记忆总开关影响。' },
    { key: 'skillGraph', label: '技能卡片', type: 'boolean', default: true, group: '技能披露', hint: '默认开', tip: '开：从主题锚点生成每轮最多一张 ≤240 字符的技能卡；关：不生成技能卡。技能正文永不自动注入。' },
    { key: 'skillAutoCandidate', label: '自动产出技能候选', type: 'boolean', default: false, group: '技能披露', hint: '默认关', tip: '写侧自动候选总闸；只有它和「自动沉淀候选」都开时，同族连续 3 条成功才产待固化草稿。默认关=零写入。' },
    { key: 'skillCardChars', label: '技能卡字符上限', type: 'number', group: '技能披露', hint: '默认 240', tip: '每张技能卡最多多少字符（含锚点与展开提示）。' },
    { key: 'skillCardMax', label: '每轮技能卡上限', type: 'number', group: '技能披露', hint: '默认 1', tip: '每轮最多给几张技能卡；推荐保持 1。' },
    { key: 'skillCardThemeScore', label: '技能卡主题门槛', type: 'number', group: '技能披露', hint: '默认 0.28', tip: '主题匹配分数低于该值不出卡；调高更保守。当前为推断初值。' },
    { key: 'catalogMaxSkills', label: '会话技能目录上限', type: 'number', group: '技能披露', hint: '默认 5', tip: '旧会话技能目录机制每个会话最多列出几条；上限同时也是会话注册表的记忆容量。' },
    { key: 'catalogDescriptionChars', label: '技能目录描述截断', type: 'number', group: '技能披露', hint: '默认 300', tip: '旧会话技能目录里每条描述最多保留多少字符。' },
    { key: 'retrievalMode', label: '召回排序档位', type: 'enum', values: ['auto', 'advantage', 'evidence', 'blend'], labels: { auto: '自动（默认）', advantage: '优势主导', evidence: '证据主导', blend: '混合' }, group: '记忆召回', hint: '默认 auto', tip: 'auto 按退化判据分发；advantage/evidence/blend 供度量与排障强制档位。未知值回退 auto。' },
    { key: 'criticUnknownMode', label: '未知结果处理', type: 'enum', values: ['filter', 'legacy'], labels: { filter: '过滤未知（默认）', legacy: '旧口径（当已判定）' }, group: '记忆召回', hint: '默认 filter', tip: 'filter＝unknown 结果不进 critic；legacy＝保留旧口径供回退。' },
    { key: 'legacyRanking', label: '强制旧排序', type: 'boolean', default: false, group: '记忆召回', tip: 'true 时强制用旧排序并覆盖 graphRetrieval。排障/回退用。' },
    { key: 'graphRetrieval', label: '图检索主路径', type: 'boolean', default: true, group: '记忆召回', tip: '有图数据时 engram_recall 走 GAM 三步检索；关掉走旧排序。' },
    { key: 'gamStore', label: 'GAM 写入', type: 'boolean', default: true, group: 'GAM 记忆线', tip: '把事件/原文页/图镜像写入 GAM；关掉只停新写入，已有图仍可读。' },
    { key: 'gamRerank', label: 'GAM 重排', type: 'enum', values: ['off', 'on'], labels: { off: '关（默认）', on: '开（本地模型）' }, defaultLabel: 'off', group: 'GAM 记忆线', tip: '开则使用本地 cross-encoder 异步重排；失败回退旧路径。' },
    { key: 'consolidation', label: 'GAM 巩固流水线', type: 'enum', values: ['on', 'off'], labels: { on: '开（默认）', off: '关' }, group: 'GAM 记忆线', tip: '控制摄入/边界/巩固流水线；注意字符串 off 只关流水线，旧排序候选巩固仍可能运行。' },
    { key: 'consolidationJobsPerTurn', label: '每回合巩固页数', type: 'number', group: 'GAM 记忆线', hint: '默认 2，范围 1–4', tip: '每回合最多巩固几个封口页。' },
    { key: 'passiveRecallQueryExpand', label: '被动召回查询扩展', type: 'boolean', default: true, group: '被动召回', tip: 'true 用多查询变体（原句+上一条用户消息+短查询）；false 只用原句。' },
    { key: 'passiveRecallMemory', label: 'GAM 记忆卡', type: 'enum', values: ['on', 'off'], labels: { on: '开（默认）', off: '关' }, group: '被动召回', hint: '默认 on', tip: '被动召回时是否从 GAM 图取 1–2 条主题/原子摘要注入；off 完全不查图。' },
    { key: 'passiveRecallMemoryLimit', label: '记忆卡条数', type: 'number', group: '被动召回', hint: '默认 2，范围 1–4', tip: '每轮最多注入几条 GAM 记忆摘要。' },
    { key: 'passiveRecallMemoryMaxChars', label: '记忆卡字数', type: 'number', group: '被动召回', hint: '默认 400', tip: 'GAM 记忆摘要注入的总字符上限。' },
    { key: 'passiveRecallMemoryMinScore', label: '记忆卡门槛', type: 'number', group: '被动召回', hint: '默认 0.4', tip: 'GAM 记忆摘要词面相似度低于该值不注入。' },
    { key: 'trustGovernance', label: '可信治理', type: 'enum', values: ['off', 'shadow', 'on'], labels: { off: '关', shadow: '影子（默认，只记录）', on: '生效（过滤+标注）' }, group: 'GAM 记忆线', hint: '默认 shadow', tip: 'off 读侧如旧，写侧仍落治理字段；shadow 只记分布；on 主动召回作标注、被动注入只收可信项。切 on 前应看 P3 报告。' },
    { key: 'scopeIsolation', label: '作用域隔离', type: 'enum', values: ['off', 'shadow', 'on'], labels: { off: '关', shadow: '影子（默认，只记录）', on: '生效（硬过滤）' }, group: 'GAM 记忆线', hint: '默认 shadow', tip: '独立于可信治理；on 时召回与被动注入按 workspace/session 硬过滤。' },
    { key: 'coldStart', label: '冷启动保护', type: 'enum', values: ['off', 'shadow', 'on'], labels: { off: '关', shadow: '影子（默认，只观察）', on: '生效（新库前几轮不注入）' }, group: '被动召回', hint: '默认 shadow', tip: '只影响被动注入；on 且新库时前 coldStartTurns 轮强制只记账不注入。' },
    { key: 'coldStartTurns', label: '冷启动保护轮数', type: 'number', group: '被动召回', hint: '默认 10，范围 1–100', tip: '新库多少轮内处于冷启动保护。' },
    { key: 'coldStartMinConfidence', label: '冷启动低置信阈值', type: 'number', group: '被动召回', hint: '留空＝不启用', tip: '仅有限数字时启用：新库置信低于该阈值时强制走影子。' },
    { key: 'm4ForgettingMode', label: 'M4 遗忘治理', type: 'enum', values: ['off', 'shadow', 'gray', 'on'], labels: { off: '关', shadow: '影子（默认，只记录）', gray: '灰度（仅列出的 scope）', on: '生效（四判据）' }, group: 'GAM 记忆线', hint: '默认 shadow', tip: '仅 continuityAssembly=on 时有意义；pinned 在所有模式下免疫。' },
    { key: 'continuityAssembly', label: '连续装配（实验）', type: 'enum', values: ['off', 'on'], labels: { off: '关（默认）', on: '开' }, group: '实验记忆线（默认关）', hint: '默认 off', tip: '开则用 SQLite 工作账本+续接卡作为唯一 pre-step 注入；需先完成 M1/M2 迁移，失败时明确关闭且不回退。非排障勿开。' },
    { key: 'v14SoftMemory', label: 'v1.4 软记忆（实验）', type: 'enum', values: ['off', 'on'], labels: { off: '关（默认）', on: '开' }, group: '实验记忆线（默认关）', hint: '默认 off', tip: '仅在 continuityAssembly=on 下生效；任一 v1.4 键为 on 会接管记忆路径并隐藏旧工具/提示段/自动记录/目录/被动召回——不要单独打开。' },
    { key: 'v14AlwaysPresent', label: 'v1.4 常驻在场（实验）', type: 'enum', values: ['off', 'on'], labels: { off: '关（默认）', on: '开' }, group: '实验记忆线（默认关）', hint: '默认 off', tip: '同上：需 continuityAssembly=on，且不要单独打开。' },
    { key: 'v14TaskContinuity', label: 'v1.4 任务续接（实验）', type: 'enum', values: ['off', 'on'], labels: { off: '关（默认）', on: '开' }, group: '实验记忆线（默认关）', hint: '默认 off', tip: '同上：需 continuityAssembly=on，且不要单独打开。' },
  ],
  ui: [
    { key: 'sidebarEntry', label: '侧栏入口', type: 'boolean', default: true, group: '界面入口', hint: '默认开', tip: '在 DSH 左侧栏显示「Engram 记忆图谱」入口。关闭后主面板仍可从宿主插件页卡片打开；保存后刷新页面生效。' },
    { key: 'chatSaveAction', label: '聊天底部存入按钮', type: 'boolean', default: true, group: '界面入口', hint: '默认开', tip: '每条助手消息下方显示「存入记忆图谱」按钮；关闭后仅隐藏入口，不删除已有记忆。保存后刷新页面生效。' },
    { key: 'bundleCard', label: '插件页卡片', type: 'boolean', default: true, group: '界面入口', hint: '默认开', tip: '宿主插件管理页的 Engram 插件详情卡；关闭后仍可从宿主插件管理启停插件。保存后刷新页面生效。' },
    { key: 'legacySkillsPage', label: '旧 Engram 技能页', type: 'boolean', default: true, group: '界面入口', hint: '默认开', tip: 'Engram 控制台内旧的「技能」页签（基于 .exp/skills 旧库）；自有技能已迁移到官方目录，可按需关闭该入口。保存后刷新页面生效。' },
    { key: 'source', label: '数据源', type: 'enum', values: ['live', 'mock'], hint: 'mock 仅用于界面演示', tip: 'live：读真实 Engram 数据目录；mock：读内置示例数据（只用于看界面效果，不写真实库）。' },
    { key: 'dataDir', label: '目录覆盖', type: 'string', hint: '留空则用「存储位置」里的当前根', tip: '只影响「控制台读哪份库」，不影响工具写入。工具始终写到「存储位置」里的当前根；两边可以指向不同目录——看起来「数据不一致」时先来这里检查。' },
    { key: 'graphPalette', label: '记忆图谱配色', type: 'enum', values: ['dsh', 'codex', 'universe', 'cosmos', 'cyberpunk', 'aurora', 'blackgold', 'steampunk', 'qingmo', 'minimal', 'lava'], labels: { dsh: '跟随当前主题', codex: '默认主题', universe: '超能量体', cosmos: '宇宙', cyberpunk: '赛博朋克', aurora: '极光空灵', blackgold: '黑金科幻', steampunk: '蒸汽复古', qingmo: '青墨国风', minimal: '极简冷科技', lava: '熔岩炽热' }, tip: '记忆图谱关系星图的配色。「默认主题」是蓝紫星辰，首次安装/未选择时使用；之后改过哪个就记住哪个。「跟随当前主题」实时读当前主题的渐变。' },
    { key: 'graphSurface', label: '记忆图谱背景', type: 'enum', values: ['theme', 'light', 'dark'], labels: { theme: '跟随主题', light: '浅色', dark: '深色' }, tip: '记忆图谱关系星图画布的背景深浅。跟随主题＝透明，用页面本来的底色；浅色/深色会铺一层固定底色，同时把节点的明暗补偿一起切过去。图左下角的胶囊也能直接切。' },
    { key: 'graphRotation', label: '记忆图谱旋转速度', type: 'number', hint: '弧度/秒，0 为关闭', tip: '记忆图谱关系星图自动旋转的速度（弧度/秒）；0 = 不转。拖动时暂停，松手继续。' },
    { key: 'graphBloom', label: '泛光 bloom', type: 'boolean', default: true, tip: '给亮节点叠一层柔光，暗色主题下更明显；关掉更省绘制。' },
    { key: 'graphGlitch', label: '色散/毛刺', type: 'boolean', default: true, tip: '给高亮节点/连线加一点 RGB 分离的故障感；关掉更干净。' },
    { key: 'graphDust', label: '浮尘数量', type: 'number', hint: '0~240', tip: '背景里漂浮的尘埃粒子数量（0~240）；太吃性能就调低。' },
  ],
  git: [
    { key: 'repoUrl', label: '远端仓库', type: 'string', hint: 'https://… 或 git@host:path 或本机绝对路径', tip: 'Engram 会以这个仓库为备份目标。https 推公开/私有仓库都行；地址里不要写账号密码——token 只用 Windows DPAPI 加密存在本机，插件不往设置文件里存明文。' },
    { key: 'branch', label: '分支', type: 'string', hint: '默认 main', tip: '推送到哪个分支；不存在会自动建。' },
    { key: 'pushStrategy', label: '推送策略', type: 'enum', values: ['ask', 'overwrite', 'fast-forward'], labels: { ask: '检测到远端有新提交时问我（默认）', overwrite: '直接本地覆盖云端', 'fast-forward': '只允许快进' }, tip: '本地覆盖云端：远端有本机没有的提交时直接用本机强推（覆盖前会把旧远端 HEAD 存到本地的 refs/engram/overwritten/*，还能捞回来）。只允许快进：分叉就报错、交回人处理。记忆图谱是本机资产、云端只是备份，所以默认本地赢。' },
    { key: 'authorName', label: '提交作者名', type: 'string', hint: '留空用全局 git 身份', tip: '写进 commit 的作者名；留空就用你机器上的 git 全局配置。' },
    { key: 'authorEmail', label: '提交作者邮箱', type: 'string', hint: '留空用全局 git 身份', tip: '写进 commit 的邮箱；留空用全局 git 配置。' },
    { key: 'autoBackupMinutes', label: '自动备份间隔（分钟）', type: 'number', hint: '0 = 关闭；最小 15', tip: '开启后插件会按这个间隔自动 commit + push（没有改动就跳过）。0 表示只手动推送；最小 15 分钟，避免频繁推。' },
  ],
}

function sanitizeSettings(input, fields) {
  const out = {}
  for (const field of fields) {
    if (input === null || typeof input !== 'object' || !Object.prototype.hasOwnProperty.call(input, field.key)) continue
    const value = input[field.key]
    if (field.type === 'boolean') out[field.key] = value === true
    else if (field.type === 'number') {
      const number = Number(value)
      out[field.key] = Number.isFinite(number) && value !== '' && value !== null ? number : null
    } else if (field.type === 'enum') {
      out[field.key] = field.values.includes(String(value)) ? String(value) : null
    } else {
      out[field.key] = value !== null && value !== undefined && String(value).trim() !== '' ? String(value).trim() : null
    }
  }
  return out
}

/** 设备码登录的临时会话（只存在内存，不落盘；成功换到 token 才写 settings）。 */
let deviceSession = null

/** 打开系统浏览器 / 写系统剪贴板：实现见 ./platform.mjs（跨平台、失败返回 false、不抛异常）。 */

export function buildSettings(source) {
  const read = readOf(source)
  const extra = source && typeof source.settings === 'function' ? source.settings() : {}
  const storage = read.storage !== null && typeof read.storage === 'object' ? read.storage : null
  // 0.52 B-17 ④：设置页要看得到「运行中 / 已装 / 数据目录 / 缺件」，不能只有页面顶部一个版本号。
  const versions = versionReport()
  const boot = bootInfoOf()
  return {
    source: metaOf(source),
    dataDir: String(read.dataDir || ''),
    file: String(read.file || ''),
    exists: Boolean(read.exists),
    bytes: Number(read.bytes) || (storage === null ? 0 : Number(storage.totalBytes) || 0),
    updatedAt: read.updatedAt === null || read.updatedAt === undefined ? '' : String(read.updatedAt),
    ...(storage !== null ? { storage } : {}),
    currentRoot: String(extra.currentRoot || ''),
    version: pluginVersion(),
    gitAuth: gitCredentialStatus(),
    runtime: {
      versions,
      toolNames: boot.tools,
      toolCount: boot.tools.length,
      passiveMode: boot.passiveMode,
      bootMs: boot.ms,
      missing: boot.missing,
    },
  }
}

/** 0.55（照 dsh-mnemon）：token 只在本机加密保存，不写系统凭据库、不调 git credential approve。 */
async function storeGithubToken(token) {
  const value = String(token || '').trim()
  if (value === '') return 'none'
  const sealed = await sealToken(value)
  if (typeof sealed === 'string' && sealed !== '') {
    writeGitConfig({ token: '', tokenEnc: sealed, tokenHint: maskToken(value) })
    return 'encrypted'
  }
  writeGitConfig({ token: value, tokenEnc: '', tokenHint: '' })
  return 'plaintext'
}

export async function handlePickDirectory(ctx) {
  const { req, res, active, url, method, deps } = ctx
  // 只读探针：GET ?probe=1 只回答「能不能弹窗口」，不弹。
  if (url.searchParams.get('probe') === '1') {
    if (method !== 'GET') return fail(res, 405, 'method-not-allowed', '探针只用 GET')
    return json(res, 200, { ok: true, data: describeDirectoryPicker(deps) })
  }
  if (method !== 'POST') return fail(res, 405, 'method-not-allowed', '只用 POST')
  // 窗口是模态的：请求挂着等人选完；页面关了就把窗口一起收掉。
  // 听的是 res 的 close，不是 req 的——Node 16 起 req 的 close 在请求体收完就会发，
  // 那会立刻把窗口关掉。
  const controller = typeof AbortController === 'function' ? new AbortController() : null
  if (controller !== null && typeof res.on === 'function') {
    res.on('close', () => { if (res.writableEnded !== true) controller.abort() })
  }
  return json(res, 200, { ok: true, data: await pickDirectory(deps, controller === null ? undefined : controller.signal) })
}

export async function handleSettings(ctx) {
  const { req, res, active, url, method, deps } = ctx
  if (method === 'POST') {
    const body = await readBody(req)
    if (body && Object.prototype.hasOwnProperty.call(body, 'currentRoot')) {
      const rawRoot = String(body.currentRoot || '').trim()
      const oldRoot = resolveEngramDataDir()
      const newRoot = rawRoot === '' ? defaultDataDir() : storageRootFor(rawRoot)
      try {
        if (path.resolve(oldRoot) !== path.resolve(newRoot)) moveDataRoot(oldRoot, newRoot)
        // 存实际数据根（.exp），不是用户选的父目录；下次切根才不会再套一层。
        setCurrentRoot(newRoot)
        // 用户第一次选择存储位置（或走默认根）：先保证目录存在，再种默认主分类；已有数据不动。
        const activeRoot = resolveEngramDataDir()
        fs.mkdirSync(activeRoot, { recursive: true })
        ensureDefaultTypes(activeRoot)
      } catch (error) {
        return fail(res, 409, 'root-move-failed', error && error.message ? error.message : '切换存储位置失败')
      }
    }
    if (body && body.config !== undefined) writeEngineConfig(sanitizeSettings(body.config, SETTINGS_SPEC.config))
    if (body && body.ui !== undefined) writeUiConfig(sanitizeSettings(body.ui, SETTINGS_SPEC.ui))
    if (body && body.git !== undefined) writeGitConfig(sanitizeSettings(body.git, SETTINGS_SPEC.git))
    // 0.52 B-15：保存设置时顺手把历史明文 token 改成 DPAPI 密文（没有明文就什么都不做）。
    const credential = await migratePlaintextToken()
    if (credential.migrated && credential.storage === 'removed') return json(res, 200, { ok: true, data: { action: 'saved', credential } })
    resetSourceCache()
    return json(res, 200, { ok: true, data: { action: 'saved' } })
  }
  if (method !== 'GET') return fail(res, 405, 'method-not-allowed', '只用 GET/POST')
  const built = buildSettings(active)
  return json(res, 200, { ok: true, data: { ...built, config: readEngineConfig(), ui: readUiConfig(), git: publicGitConfig(), runtime: { ...readRuntimeEnv(), ...built.runtime }, spec: SETTINGS_SPEC } })
}

export async function handleSync(ctx) {
  const { req, res, active, url, method, deps } = ctx
  const dataDir = String((active.read && active.read().dataDir) || '').trim() || resolveEngramDataDir()
  const config = readGitConfig()
  if (method === 'GET') return json(res, 200, { ok: true, data: await gitStatus(dataDir, config) })
  if (method !== 'POST') return fail(res, 405, 'method-not-allowed', '只用 GET/POST')
  const body = await readBody(req)
  const action = String((body && body.action) || 'push').trim().toLowerCase()
  if (!['init', 'push', 'pull', 'status', 'disconnect'].includes(action)) return fail(res, 400, 'bad-action', `未知动作：${action}`)
  // 「检查远端」必须真去 fetch：gitStatus 本身只读本地跟踪引用，不联网就永远看不出远端新提交。
  if (action === 'status') return json(res, 200, { ok: true, data: await gitStatus(dataDir, config, { fetch: true }) })
  if (action === 'init') return json(res, 200, { ok: true, data: await gitInit(dataDir, config) })
  if (action === 'pull') return json(res, 200, { ok: true, data: await gitPull(dataDir, config) })
  if (action === 'disconnect') {
    // 只断开「备份到哪个仓库」：清掉 repoUrl，本地提交历史与 GitHub 登录令牌都留着。
    writeGitConfig({ repoUrl: '' })
    return json(res, 200, { ok: true, data: { ok: true, action: 'disconnect', disconnected: true } })
  }
  return json(res, 200, {
    ok: true,
    data: await gitPush(dataDir, config, { message: body && body.message, force: body && body.force === true, branch: body && body.branch }),
  })
}

export function handleChatSaveProbe(ctx) {
  const { req, res, active, url, method, deps } = ctx
  const mid = String((req.url || '').split('mid=')[1] || '').split('&')[0]
  return json(res, 200, { ok: true, data: probeSessions(mid === '' ? '' : decodeURIComponent(mid)) })
}

export async function handleChatSave(ctx) {
  const { req, res, active, url, method, deps } = ctx
  if (method !== 'POST') return fail(res, 405, 'method-not-allowed', '只用 POST')
  const body = await readBody(req)
  const sessionId = String((body && body.sessionId) || '').trim()
  const messageId = String((body && body.messageId) || '').trim()
  if (messageId === '') return fail(res, 400, 'ids-required', '缺少 messageId')
  const dataDir = String((active.read && active.read().dataDir) || '').trim() || resolveEngramDataDir()
  try {
    const logFile = path.join(String(process.env.DSH_HOME || '').trim() === '' ? path.join(process.env.USERPROFILE || '', '.dsh') : String(process.env.DSH_HOME), 'engram', 'chat-save.log')
    fs.mkdirSync(path.dirname(logFile), { recursive: true })
    fs.appendFileSync(logFile, `${new Date().toISOString()} sessionId=${sessionId || '(空)'} messageId=${messageId}\n`)
  } catch {
    // 日志失败不影响保存
  }
  let saved
  try {
    saved = saveTurnAsExperience(dataDir, {
      sessionId,
      messageId,
      outcome: body && body.outcome,
      type: body && body.type,
      note: body && body.note,
    })
  } catch (error) {
    const debug = body && body.debug === true
      ? { dshHome: process.env.DSH_HOME || '(unset)', file: findSessionFile(sessionId), dataDir, sessionsRoot: path.join(String(process.env.DSH_HOME || '').trim() === '' ? path.join(process.env.USERPROFILE || '', '.dsh') : String(process.env.DSH_HOME), 'sessions') }
      : undefined
    return fail(res, 400, 'turn-not-found', error && error.message ? error.message : '读不到这条消息', debug)
  }
  return json(res, 200, { ok: true, data: saved })
}

export async function handleGithub(ctx) {
  const { req, res, active, url, method, deps } = ctx
  if (method !== 'POST') return fail(res, 405, 'method-not-allowed', '只用 POST')
  const body = await readBody(req)
  const action = String((body && body.action) || 'login').trim().toLowerCase()
  // 设备码登录：不需要用户先贴 token。
  if (action === 'device-start') {
    const flow = await startDeviceFlow({ clientId: readGitConfig().oauthClientId })
    deviceSession = {
      deviceCode: flow.deviceCode,
      expiresAt: Date.now() + flow.expiresIn * 1000,
      interval: flow.interval,
      nextPollAt: Date.now() + flow.interval * 1000,
    }
    // 自动打开浏览器 + 自动复制验证码（都尽力而为，失败不阻断）。
    // 自动化验证时传 noOpen:true，避免抢用户的浏览器和剪贴板。
    const quiet = body && body.noOpen === true
    const opened = quiet ? false : await openExternal(flow.verificationUri)
    const copied = quiet ? false : await copyToClipboard(flow.userCode)
    return json(res, 200, {
      ok: true,
      data: {
        userCode: flow.userCode,
        verificationUri: flow.verificationUri,
        expiresIn: flow.expiresIn,
        interval: flow.interval,
        opened,
        copied,
      },
    })
  }
  if (action === 'device-poll') {
    if (deviceSession === null) return fail(res, 400, 'github', '没有正在进行的登录：先点「用 GitHub 登录」')
    if (Date.now() > deviceSession.expiresAt) {
      deviceSession = null
      return json(res, 200, { ok: true, data: { status: 'expired' } })
    }
    // 节奏由 host 掌握：客户端点得再快，也不会提前打 GitHub（否则必吃 slow_down）
    if (Date.now() < deviceSession.nextPollAt) {
      return json(res, 200, {
        ok: true,
        data: {
          status: 'pending',
          interval: deviceSession.interval,
          waitMs: Math.max(0, deviceSession.nextPollAt - Date.now()),
        },
      })
    }
    let polled
    try {
      polled = await pollDeviceFlow({ deviceCode: deviceSession.deviceCode, clientId: readGitConfig().oauthClientId })
    } catch (error) {
      if (deviceSession !== null) deviceSession.nextPollAt = Date.now() + deviceSession.interval * 1000
      throw error
    }
    if (deviceSession !== null) deviceSession.nextPollAt = Date.now() + deviceSession.interval * 1000
    if (polled.status === 'authorized') {
      await storeGithubToken(polled.token)
      deviceSession = null
      let user = null
      try {
        user = await githubLogin(polled.token)
        if (user && user.login) writeGitConfig({ login: user.login })
      } catch {
        user = null
      }
      return json(res, 200, { ok: true, data: { status: 'authorized', user } })
    }
    if (polled.status === 'expired' || polled.status === 'denied') deviceSession = null
    if (polled.status === 'slow-down' && deviceSession !== null) {
      deviceSession.interval += 5
      deviceSession.nextPollAt = Date.now() + deviceSession.interval * 1000
    }
    return json(res, 200, { ok: true, data: { status: polled.status, interval: deviceSession === null ? 0 : deviceSession.interval } })
  }
  if (action === 'device-cancel') {
    deviceSession = null
    return json(res, 200, { ok: true, data: { status: 'cancelled' } })
  }
  // 允许临时传 token（第一次登录），传了就地封成 DPAPI 密文，后面不用再贴。
  const provided = String((body && body.token) || '').trim()
  if (provided !== '') await storeGithubToken(provided)
  const git = readGitConfig()
  const token = provided !== '' ? provided : (await resolveToken(git.repoUrl || 'https://github.com', { token: git.token, tokenEnc: git.tokenEnc })).token
  if (!['login', 'repos', 'create', 'select'].includes(action)) return fail(res, 400, 'bad-action', `未知动作：${action}`)
  const dataDir = String((active.read && active.read().dataDir) || '').trim() || resolveEngramDataDir()
  if (action === 'login') {
    const user = await githubLogin(token)
    if (user.login !== '') writeGitConfig({ login: user.login })
    return json(res, 200, { ok: true, data: user })
  }
  if (action === 'repos') return json(res, 200, { ok: true, data: await githubRepos(token) })
  if (action === 'create') {
    const created = await githubCreateRepo(token, { name: body && body.name, private: body ? body.private !== false : true })
    writeGitConfig({ repoUrl: created.repo.cloneUrl, branch: created.repo.defaultBranch || git.branch })
    const nextConfig = readGitConfig()
    const init = await gitInit(dataDir, nextConfig)
    if (!init.ok) return json(res, 200, { ok: true, data: { action: 'create', repo: created.repo, init, sync: null } })
    const sync = await gitPush(dataDir, nextConfig, { message: body && body.message })
    return json(res, 200, { ok: true, data: { action: 'create', repo: created.repo, init, sync } })
  }
  // select：选中已有仓库 → 存地址 + 初始化 + 推送
  const repoUrl = String((body && body.repoUrl) || '').trim()
  if (repoUrl === '') return fail(res, 400, 'repo-required', '缺少 repoUrl')
  writeGitConfig({ repoUrl })
  const nextConfig = readGitConfig()
  const init = await gitInit(dataDir, nextConfig)
  const sync = init.ok ? await gitPush(dataDir, nextConfig, { message: body && body.message }) : null
  return json(res, 200, { ok: true, data: { action: 'select', repoUrl, init, sync } })
}
