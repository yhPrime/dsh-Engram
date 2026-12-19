/**
 * M3 deterministic text signals (Chinese bigrams + Latin words) with a
 * calibrated generic-word veto. Shared by planner, lexical retrieval and gate.
 */

export function normalizeText(value) {
  return typeof value === 'string' ? value.normalize('NFKC').toLowerCase() : ''
}

export function stripPunctuation(value) {
  return normalizeText(value).replace(/[\s\p{P}\p{S}]+/gu, '')
}

/** Generic work/status/deictic words that must never become a long-term query on their own. */
export const GENERIC_WORDS = Object.freeze([
  '继续', '接着', '接着写', '继续写', '继续做', '接着做', '继续干', '接着干', '续写', '改完', '写完', '做完', '做到', '做到哪', '做到哪儿', '做到哪了', '下一步', '现在', '现在呢', '开始', '开始吧', '好的', '好', '嗯', '然后', '然后呢', '还有', '还有呢', '接下来', '往下', '往下做', '一起', '一起写', '一起做',
  '那个', '这个', '这份', '那份', '这篇', '那篇', '这张', '那张', '这项', '那项', '它', '它们', '上次', '上一次', '以前', '之前', '此前', '先前', '刚才', '上述', '上面', '前面', '相关', '有关', '类似', '同样', '一样', '一般', '通常',
  '报告', '文档', '文件', '计划', '方案', '问题', '经验', '决定', '提交', '代码', '记录', '总结', '分析', '设计', '清单', '表格', '数据', '内容', '东西', '事情', '任务', '工作', '项目', '产物', '结果', '情况', '状态', '进展', '进度', '信息', '资料', '材料', '部分', '地方',
  '怎么', '怎样', '如何', '什么', '为什么', '哪个', '哪些', '是否', '有没有', '能否', '可以', '能不能', '需要', '应该', '帮我', '帮忙', '请', '看看', '看一下', '查一下', '查查', '一下', '我们', '我', '我的', '你', '你的', '关于', '对于', '一个', '一些', '这个', '那个', '这些', '那些', '所有', '全部', '以及', '或者', '还是', '但是', '不过', '所以', '因为', '如果', '那么', '就是', '只是', '已经', '正在', '准备', '开始', '进行', '继续', '处理', '解决', '完成', '实现', '修复', '优化', '整理', '检查', '确认', '更新', '修改', '写', '改', '做', '看', '用', '给', '把', '被', '和', '跟', '与', '及', '在', '是', '有', '的', '了', '吗', '呢', '吧', '啊', '也', '还', '都', '很', '再', '先', '就', '不', '没', '要', '会', '能', '对', '到', '中', '里', '上', '下', '前', '后', '时', '时候', '现在', '目前', '当前', '刚才', '上次', '这次', '下次', '第一', '第二', '最后', '其他', '其它', '另外', '然后', '接着', '继续',
  'the', 'a', 'an', 'and', 'or', 'of', 'to', 'in', 'on', 'for', 'with', 'is', 'are', 'was', 'were', 'be', 'been', 'it', 'this', 'that', 'these', 'those', 'we', 'i', 'you', 'my', 'our', 'your', 'please', 'help', 'me', 'do', 'does', 'did', 'done', 'make', 'write', 'fix', 'update', 'change', 'plan', 'report', 'document', 'file', 'files', 'doc', 'docs', 'issue', 'issues', 'problem', 'thing', 'stuff', 'task', 'work', 'project', 'related', 'previous', 'last', 'before', 'how', 'what', 'why', 'which', 'can', 'could', 'should', 'would', 'will', 'about', 'from', 'as', 'at', 'by', 'not', 'no', 'yes', 'ok', 'okay', 'continue', 'next', 'step', 'steps', 'more', 'some', 'any', 'all', 'one', 'same', 'again', 'together', 'still', 'just', 'very',
])

const GENERIC_SET = new Set(GENERIC_WORDS)
const STOP_CHARS = new Set(Array.from('的了呢吧吗啊呀哦嘛和与及把被在是有我你他它这那个份篇张项就也还都很没么怎以前后上下里中对给帮请做写改用要会能一下儿再先到于为以之其或若则而所'))

export function isGenericWord(term) {
  const t = normalizeText(term).trim()
  return t === '' || GENERIC_SET.has(t)
}

export function isStopChar(ch) { return STOP_CHARS.has(ch) }

function pushTerm(out, seen, term) {
  if (term.length < 2) return
  if (GENERIC_SET.has(term)) return
  if (seen.has(term)) return
  // Reject bigrams made only of stop/functional characters.
  if (/^[\u4e00-\u9fff]+$/.test(term)) {
    const chars = Array.from(term)
    if (chars.every((ch) => STOP_CHARS.has(ch))) return
  }
  seen.add(term)
  out.push(term)
}

/** Extract informational terms: Latin words length>=2 and CJK bigrams, minus generic words. */
export function extractInformativeTerms(text) {
  const norm = normalizeText(text)
  if (norm.trim() === '') return []
  const out = []
  const seen = new Set()
  for (const m of norm.matchAll(/[a-z0-9_][a-z0-9_.+-]*/g)) {
    const word = m[0].replace(/^[._+-]+|[._+-]+$/g, '')
    if (word.length >= 2) pushTerm(out, seen, word)
    // Also keep dotted identifiers split into segments (e.g. m3_memory_items -> m3_memory_items and parts).
    if (/[_.-]/.test(word)) for (const seg of word.split(/[_.\-]+/)) if (seg.length >= 2) pushTerm(out, seen, seg)
  }
  for (const m of norm.matchAll(/[\u4e00-\u9fff]+/g)) {
    const run = Array.from(m[0])
    if (run.length === 1) continue
    for (let i = 0; i + 1 < run.length; i += 1) {
      const a = run[i]
      const b = run[i + 1]
      if (STOP_CHARS.has(a) || STOP_CHARS.has(b)) continue
      pushTerm(out, seen, a + b)
    }
  }
  return out
}

export function containsTerm(normalizedText, term) {
  return normalizedText.includes(term)
}

/** Weighted informational coverage of query terms by a candidate text. */
export function termCoverage(terms, candidateText) {
  const norm = normalizeText(candidateText)
  const list = Array.isArray(terms) ? terms : []
  let total = 0
  let matched = 0
  const matchedTerms = []
  for (const entry of list) {
    const term = typeof entry === 'string' ? entry : entry.term
    const weight = typeof entry === 'string' ? 1 : (Number.isFinite(entry.weight) && entry.weight > 0 ? entry.weight : 1)
    if (typeof term !== 'string' || term.length < 2 || isGenericWord(term)) continue
    total += weight
    if (norm.includes(normalizeText(term))) { matched += weight; matchedTerms.push(term) }
  }
  return { coverage: total === 0 ? 0 : matched / total, matchedTerms, total }
}
