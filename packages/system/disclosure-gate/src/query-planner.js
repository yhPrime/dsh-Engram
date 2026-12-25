// M6-1a: deterministic Query Planner policy migrated from the legacy continuity planner.
// Pure functions only: no storage, clock, model, network, randomness or execution.
import { buildSelectionQueries } from './relevance-selection.js';

export const QUERY_PLANNER_VERSION = 'm6-query-planner-v1';
export const QUERY_PLANNER_PROFILES = Object.freeze({ OFF: 'off', V1: 'v1' });
export const QUERY_PLANNER_ABSTAIN_CODE = 'QUERY_PLANNER_ABSTAIN';

export function normalizeQueryPlannerProfile(value) {
  if (value === undefined) return QUERY_PLANNER_PROFILES.OFF;
  if (value === QUERY_PLANNER_PROFILES.OFF || value === QUERY_PLANNER_PROFILES.V1) return value;
  return null;
}

export function normalizeQueryText(value) {
  return typeof value === 'string' ? value.normalize('NFKC').toLowerCase() : '';
}

export function stripQueryPunctuation(value) {
  return normalizeQueryText(value).replace(/[\s\p{P}\p{S}]+/gu, '');
}

// Legacy generic/status vocabulary: only a guidance for whether a query has a topic at all.
// No scoring weight is derived from these lists and no calibrated threshold is introduced here.
const GENERIC_WORDS = Object.freeze([
  '继续', '接着', '接着写', '继续写', '继续做', '接着做', '继续干', '接着干', '续写', '改完', '写完', '做完', '做到', '做到哪', '做到哪儿', '做到哪了', '下一步', '现在', '现在呢', '开始', '开始吧', '好的', '好', '嗯', '然后', '然后呢', '还有', '还有呢', '接下来', '往下', '往下做', '一起', '一起写', '一起做',
  '那个', '这个', '这份', '那份', '这篇', '那篇', '这张', '那张', '这项', '那项', '它', '它们', '上次', '上一次', '以前', '之前', '此前', '先前', '刚才', '上述', '上面', '前面', '相关', '有关', '类似', '同样', '一样', '一般', '通常',
  '报告', '文档', '文件', '计划', '方案', '问题', '经验', '决定', '提交', '代码', '记录', '总结', '分析', '设计', '清单', '表格', '数据', '内容', '东西', '事情', '任务', '工作', '项目', '产物', '结果', '情况', '状态', '进展', '进度', '信息', '资料', '材料', '部分', '地方',
  '怎么', '怎样', '如何', '什么', '为什么', '哪个', '哪些', '是否', '有没有', '能否', '可以', '能不能', '需要', '应该', '帮我', '帮忙', '请', '看看', '看一下', '查一下', '查查', '一下', '我们', '我', '我的', '你', '你的', '关于', '对于', '一个', '一些', '这些', '那些', '所有', '全部', '以及', '或者', '还是', '但是', '不过', '所以', '因为', '如果', '那么', '就是', '只是', '已经', '正在', '准备', '开始', '进行', '继续', '处理', '解决', '完成', '实现', '修复', '优化', '整理', '检查', '确认', '更新', '修改', '写', '改', '做', '看', '用', '给', '把', '被', '和', '跟', '与', '及', '在', '是', '有', '的', '了', '吗', '呢', '吧', '啊', '也', '还', '都', '很', '再', '先', '就', '不', '没', '要', '会', '能', '对', '到', '中', '里', '上', '下', '前', '后', '时', '时候', '目前', '当前', '这次', '下次', '第一', '第二', '最后', '其他', '其它', '另外',
  'the', 'a', 'an', 'and', 'or', 'of', 'to', 'in', 'on', 'for', 'with', 'is', 'are', 'was', 'were', 'be', 'been', 'it', 'this', 'that', 'these', 'those', 'we', 'i', 'you', 'my', 'our', 'your', 'please', 'help', 'me', 'do', 'does', 'did', 'done', 'make', 'write', 'fix', 'update', 'change', 'plan', 'report', 'document', 'file', 'files', 'doc', 'docs', 'issue', 'issues', 'problem', 'thing', 'stuff', 'task', 'work', 'project', 'related', 'previous', 'last', 'before', 'how', 'what', 'why', 'which', 'can', 'could', 'should', 'would', 'will', 'about', '\u0066rom', 'as', 'at', 'by', 'not', 'no', 'yes', 'ok', 'okay', 'continue', 'next', 'step', 'steps', 'more', 'some', 'any', 'all', 'one', 'same', 'again', 'together', 'still', 'just', 'very',
]);
const GENERIC_SET = new Set(GENERIC_WORDS);
const STOP_CHARS = new Set(Array.from('的了呢吧吗啊呀哦嘛和与及把被在是有我你他它这那个份篇张项就也还都很没么怎以前后上下里中对给帮请做写改用要会能一下儿再先到于为以之其或若则而所'));

const STATUS_ONLY_PHRASES = Object.freeze([
  '继续', '接着', '继续吧', '接着吧', '继续做', '接着做', '继续干', '接着干', '接着写', '继续写', '继续写完', '接着写完', '续写', '然后呢', '还有呢', '下一步', '现在呢', '开始吧', '好的', '好', '嗯', '做到哪', '做到哪儿', '做到哪了', '做到哪一步了', '进展如何', '进度如何', '怎么样了', '现在怎么样', '把它做完', '把它改完', '做完它', '改完它', '继续完成', '接着完成', '往下做', '接下来做什么', '下一步做什么',
  '上次那份报告接着写', '上次那份报告继续写', '和上次那个一起写', '把它和上次那个一起写', '接着写上次那份报告', '继续写上次那份报告',
]);
const SOCIAL_STATUS_TOKENS = Object.freeze([
  '谢谢', '谢谢你', '谢了', '谢啦', '感谢', '多谢', '辛苦', '辛苦了', '辛苦啦', '啦', '呀', '啊', '哦', '嗯', '哈', '多谢了', '麻烦啦', '麻烦了', '麻烦', '拜托', '劳驾',
  '收到', '明白', '明白了', '了解', '了解了', '知道了', '没问题', '不客气', '加油', '早安', '午安', '晚安', '你好', '您好', '大家好',
  '怎么样', '怎么样呢', ' thanks', 'thank', 'thanks', 'thx', 'okay', 'ok', 'fine', 'great', 'cool', 'gotit', 'understood',
]);
const STATUS_RAW_WORDS = new Set([...GENERIC_WORDS, ...SOCIAL_STATUS_TOKENS].map((token) => normalizeQueryText(token).trim()).filter(Boolean));
const STATUS_VOCABULARY = Object.freeze(Array.from(new Set([...GENERIC_WORDS, ...SOCIAL_STATUS_TOKENS].flatMap((token) => {
  const compact = stripQueryPunctuation(token);
  return compact ? [compact] : [];
}))).sort((a, b) => b.length - a.length));

const CONTINUATION_CUE = /(接着写|继续写|接着做|继续做|接着干|继续干|续写|写完|改完|做完|做到|一起写|一起做|往下写|往下做|接着|继续)/;

/** Whole-utterance status/social recognizer. Every part must be generic work/status/social glue. */
export function isStatusOnlyQuery(value) {
  const normalized = normalizeQueryText(value).trim();
  const stripped = stripQueryPunctuation(normalized);
  if (!stripped) return false;
  if (STATUS_ONLY_PHRASES.includes(stripped)) return true;
  const rawWords = normalized.split(/[^\p{L}\p{N}_]+/u).filter(Boolean);
  if (rawWords.length > 0 && rawWords.every((word) => STATUS_RAW_WORDS.has(word))) return true;
  const reachable = new Uint8Array(stripped.length + 1);
  reachable[0] = 1;
  for (let at = 0; at < stripped.length; at += 1) {
    if (!reachable[at]) continue;
    for (const token of STATUS_VOCABULARY) {
      if (stripped.startsWith(token, at)) reachable[at + token.length] = 1;
    }
  }
  return reachable[stripped.length] === 1;
}

export function isContinuationQuery(value) {
  return CONTINUATION_CUE.test(normalizeQueryText(value));
}

function pushTerm(out, seen, term) {
  if (term.length < 2) return;
  if (GENERIC_SET.has(term)) return;
  if (seen.has(term)) return;
  if (/^[\u4e00-\u9fff]+$/.test(term)) {
    const chars = Array.from(term);
    if (chars.every((ch) => STOP_CHARS.has(ch))) return;
  }
  seen.add(term);
  out.push(term);
}

/** Legacy deterministic terms: Latin words (length>=2) and CJK bigrams, minus generic glue. */
export function extractQueryTerms(value) {
  const norm = normalizeQueryText(value);
  if (norm.trim() === '') return Object.freeze([]);
  const out = [];
  const seen = new Set();
  for (const m of norm.matchAll(/[a-z0-9_][a-z0-9_.+-]*/g)) {
    const word = m[0].replace(/^[._+-]+|[._+-]+$/g, '');
    if (word.length >= 2) pushTerm(out, seen, word);
    if (/[_.-]/.test(word)) for (const seg of word.split(/[_.\-]+/)) if (seg.length >= 2) pushTerm(out, seen, seg);
  }
  for (const m of norm.matchAll(/[\u4e00-\u9fff]+/g)) {
    const run = Array.from(m[0]);
    if (run.length === 1) continue;
    for (let i = 0; i + 1 < run.length; i += 1) {
      const a = run[i];
      const b = run[i + 1];
      if (STOP_CHARS.has(a) || STOP_CHARS.has(b)) continue;
      pushTerm(out, seen, a + b);
    }
  }
  return Object.freeze(out);
}

function decision(status, reason, fields = {}) {
  return Object.freeze({
    version: QUERY_PLANNER_VERSION,
    profile: QUERY_PLANNER_PROFILES.V1,
    status,
    reason,
    querySource: fields.querySource ?? null,
    primaryTermCount: fields.primaryTermCount ?? 0,
    focusTermCount: fields.focusTermCount ?? 0,
    totalTermCount: fields.totalTermCount ?? 0,
  });
}

/**
 * Decide whether the already-resolved M3a snapshot carries a searchable topic.
 * M3a has already applied the continuation focus fallback; if its primary field still is a
 * continuation phrase with informative focus fields, keep that fallback. Other status/social-only
 * utterances stay silent. The result changes no query text, channel list, confidence, dedupe,
 * budget, ledger or cache key.
 */
export function planQueryForSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
    return decision('abstain', 'invalid-snapshot');
  }
  const queries = buildSelectionQueries(snapshot);
  const primaryText = queries.primary.text;
  const focusText = queries.focus.text;
  const primarySource = queries.primary.source;
  const primaryTerms = extractQueryTerms(primaryText);
  const focusTerms = extractQueryTerms(focusText);
  const base = {
    querySource: primarySource ?? (queries.focus.sources.length > 0 ? queries.focus.sources[0] : null),
    primaryTermCount: primaryTerms.length,
    focusTermCount: focusTerms.length,
    totalTermCount: primaryTerms.length + focusTerms.length,
  };
  if (primaryText.length === 0) return decision('abstain', 'no-query', base);
  if (isStatusOnlyQuery(primaryText)) {
    if (isContinuationQuery(primaryText) && focusTerms.length > 0) {
      return decision('search', 'continuation-focus-fallback', base);
    }
    return decision('abstain', 'current-work-not-search', base);
  }
  if (primaryTerms.length === 0) {
    if (focusTerms.length > 0) return decision('search', 'focus-fallback', base);
    return decision('abstain', 'no-informative-query-terms', base);
  }
  return decision('search', 'informative-query', base);
}
