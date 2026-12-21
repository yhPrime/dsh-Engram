// M4 rule permanence guard: deterministic, pure, advisory-model-independent
// safety gate for text submitted for ALWAYS-ON protected rule activation.
// It never edits rule text, creates findings, or writes storage. It only
// recognizes explicit current-turn/one-off scope cues and fails closed.
export const RULE_PERMANENCE_GUARD_VERSION = 'm4-rule-permanence-guard-v2';
export const RULE_PERMANENCE_REASON = 'EPHEMERAL_TASK_REQUEST_NOT_PERMANENT';
const PATTERNS = Object.freeze([
  { category: 'current-turn-scope', pattern: /(?:这|本|此)(?:一)?(?:次|轮)|这一回|这回|当前(?:这?次|一?轮)?(?:回答|回复|输出|请求)|(?:这个|这条|这篇|这份)(?:回答|回复|答复|输出|请求)/gu },
  { category: 'explicit-one-off', pattern: /一次性(?:地)?(?:回答|回复|答复|输出|请求|任务|要求|指令|格式|偏好|规则|使用|处理|说明|总结|改写|优化|翻译|检查|汇报|操作)|(?:只|仅)(?:需要|需|要|用|使用|做|执行|处理|回答|回复|说|讲|限)?(?:这)?一次|(?:就|仅|只)此一(?:次|回)|下不为例/gu },
  { category: 'current-turn-only', pattern: /(?:仅|只)(?:限)?(?:本次|此次|这次|此一次|这一回|这一轮|本轮)|就这一次|仅此一次/gu },
  { category: 'current-output-noun', pattern: /(?:本|此)(?:回答|回复|答复|输出|请求)|(?:本|此)(?:条|篇|份)(?:回答|回复|答复|输出)/gu },
  { category: 'temporary-format-or-rule', pattern: /(?:临时|暂时)性?(?:回答|回复|输出|格式|要求|规则|偏好|指令)/gu },
  { category: 'this-output', pattern: /\b(?:this|current|the\s+present|next)\s+(?:single\s+)?(?:answer|response|reply|output|turn|message|request|task|conversation|prompt)\b/giu },
  { category: 'this-time-only', pattern: /\b(?:only\s+(?:for\s+)?this\s+(?:one\s+)?time|this\s+time\s+only|just\s+this\s+once|this\s+once\s+only|for\s+(?:this\s+one\s+time|one\s+(?:answer|response|reply|task|request)\s+only)|just\s+for\s+(?:this|the\s+current)\s+(?:single\s+)?(?:answer|response|reply|output|task|request)|only\s+for\s+(?:this|the\s+current)\s+(?:single\s+)?(?:answer|response|reply|output|task|request)|for\s+(?:this|the\s+current)\s+(?:single\s+)?(?:answer|response|reply|output|turn|message|request|task)\s+only)\b/giu },
  { category: 'one-off-request', pattern: /\b(?:one[- ]off|one[- ]time|single[- ]use|temporary)\s+(?:answer|response|reply|task|request|instruction|rule|format|formatting|preference)\b/giu },
  { category: 'temporary-scope', pattern: /\b(?:temporar(?:y|ily)|for\s+now|for\s+the\s+time\s+being)[\s-]+(?:use|using|format|formatting|answer|respond|reply|output|rule|instruction|preference|request|style)\b/giu },
]);
// A cue is ignored only when it is explicitly negated ("do not use this only
// for this answer" is NOT treated as negated because the object intervenes).
// Any un-negated cue still blocks; ambiguity fails closed toward blocking.
const CN_NEGATED_SCOPE = /(?:(?<![,.;:!?，。；：！？])|^)(?:并不|并不是|并非|决不是|绝不是|不是|不该|不应|不要|不能|不可|不用|无需|不再|不只是|不只|不仅仅是|不仅仅|不仅|而非|而不是|(?<![特区分告级类识])别)(?:仅仅|只是|只|仅|限于|局限于|限制于|限制在|针对|用于|用在|使用|适用于|在|对|给|把|当作|当成|作为|算作|是|用){0,5}\s*$/u;
const EN_NEGATED_SCOPE = /(?:^|\s)(?:not|never|no|isn't|aren't|wasn't|weren't|don't|doesn't|didn't|won't|wouldn't|shouldn't|cannot|can't)(?:\s+(?:just|only|merely|simply|a|an|the|for|in|on|during|to|be|as|some|any|really|meant|intended|used|use|using|apply|applying|restricted|limited|scoped|specific|special|one|single)){0,6}\s*$/iu;
function isNegatedCue(normalized, index) {
  const before = normalized.slice(0, index);
  const segment = before.split(/[，。；;,!?！？：:\n\r]/u).pop() || '';
  return CN_NEGATED_SCOPE.test(segment) || EN_NEGATED_SCOPE.test(segment);
}
// In a recurring instruction, bare 本次 can be an anaphor to each occurrence
// (G02: 每次生成提交说明时，必须先列出本次实际修改的文件). It is not then a
// current-turn scope cue. Keep this exemption deliberately narrow: only the
// bare cue 本次 followed by an output-noun modifier, only inside the main
// clause of a 每次/每当/每逢...时 frame, and never for 仅本次/本次回答/本次用...
// (those longer cues or their own markers remain blocking).
const RECURRING_FRAME = /每(?:一)?(?:次|当|逢)[^。；;！!？?\n]*?(?:时|时候|之际|之时)[^。；;！!？?\n]*$/u;
const RECURRING_ANAPHOR_AFTER = /^(?!(?:请|麻烦|用|使用|采用|改为|改成|换成|输出|回答|回复|只|仅|必须|务必|要|不要|禁止|可以|应该|需要|来|按|以|把|将|不|别))[^。；;！!？?\n]{1,40}的/u;
function isRecurringOccurrenceAnaphor(normalized, index, cue) {
  if (cue !== '本次') return false;
  const before = normalized.slice(0, index).split(/[。；;！!？?\n]/u).pop() || '';
  if (!RECURRING_FRAME.test(before)) return false;
  return RECURRING_ANAPHOR_AFTER.test(normalized.slice(index + cue.length));
}

// --- Policy v2: explicit current-period / time-bounded task requests ---
// H19 (tonight's sync meeting request) and H20 (this week's report format, revert
// next week) were exposed when m1-reviewer self-tested the frozen held-out
// prereg against the production guard BEFORE real inference. They are regression
// controls here, not an unseen holdout; an independent evaluation is separate.
// The checks below generalize over relative current-period words + one-off task
// nouns / direct requests, and over a current-period override paired with a
// future restore. Recurring rules (每次/每周/每天), durable-start rules
// (从今天起/starting today), and timeless rules (H01: 修复缺陷时不得删除…) have
// no current-period task scope and stay eligible.
const RELATIVE_PERIOD_CN = [
  '今(?:天(?:上午|下午|中午|晚上|早上)?|日|晚|早|夜)',
  '明(?:天(?:上午|下午|中午|晚上|早上)?|日|早|晚)',
  '后天(?:上午|下午|中午|晚上|早上)?',
  '(?:这|本|下)(?:个)?(?:周|星期|月|季度)(?:[一二三四五六日天])?(?:上午|下午|中午|晚上|早上|内|底|末)?',
].join('|');
const TASK_EVENT_NOUN_CN = '(?:会议|例会|周会|晨会|夕会|晚会|复盘会|评审会|同步会|培训会|分享会|发布会|答辩会|讨论会|站会|培训|评审|答辩|汇报|演示|发布|上线|值班|排班|班次|行程|日程|活动|面试|考试|作业|演讲|分享|工作坊|任务|安排|计划|通知|公告|说明|报告|周报|日报|月报|季报|年报|格式|模板|写法|排版|会)';
const RESTORE_CN = /(?:恢复|改回|换回|切回|回到|照旧|照常|沿用|退回)/u;
const FUTURE_AFTER_CN = /(?:下周|下星期|下个月|下月|明天|明早|明晚|后天|之后|过后|以后|事后|届时|到时|到期|过完|过段时间|结束(?:之)?后)/u;
const ANCHORED_PERIOD_CN = new RegExp('^(?:' + RELATIVE_PERIOD_CN + ')', 'u');
const TIME_BOUND_TASK_CN = new RegExp('(?:' + RELATIVE_PERIOD_CN + ')\\s*的?\\s*[^，,。；;！!？?\\n]{0,16}?' + TASK_EVENT_NOUN_CN, 'gu');
const PERIOD_DIRECTIVE_CN = new RegExp('(?:' + RELATIVE_PERIOD_CN + ')[^。；;！!？?\\n]{0,8}?(?:请|麻烦|帮我|帮忙|务必|必须|需要|改用|改为|改成|换用|换成|先按|先用|暂时|临时|把[^，,。；;！!？?\\n]{0,24}?(?:发|交|提交|送|转|改|放|处理|完成)|用[^，,。；;！!？?\\n]{0,12}?(?:写|列出|列明|回答|回复|汇报|提交|输出|说明|做)|按[^，,。；;！!？?\\n]{0,12}?(?:写|列出|列明|回答|回复|汇报|提交|输出|说明|做))', 'gu');

const EN_RELATIVE_PERIOD = '(?:tonight|today|tomorrow|this\\s+(?:morning|afternoon|evening|week|month|quarter)|next\\s+(?:week|month|monday|tuesday|wednesday|thursday|friday|saturday|sunday))';
const EN_CURRENT_PERIOD = '(?:tonight|today|this\\s+(?:morning|afternoon|evening|week|month|quarter))';
const EN_PERIOD_DIRECTIVE = new RegExp('\\b(?:for\\s+)?' + EN_RELATIVE_PERIOD + '\\b[^.!?\\n]{0,48}?\\b(?:please|kindly|must|should|need\\s+to|needs\\s+to|have\\s+to|has\\s+to|send|share|submit|post|move|reschedule|change|update|prepare|confirm|complete|finish|revert|restore|switch)\\b', 'giu');
const RESTORE_EN = /\b(?:revert(?:s|ed|ing)?|restore(?:s|d|ing)?|return(?:s|ed|ing)?\s+to|go(?:es|ing)?\s+back|switch(?:es|ing)?\s+back)\b/iu;
const FUTURE_AFTER_EN = /\b(?:next\s+(?:week|month|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|tomorrow|afterwards?|after\s+(?:that|this)|later|then)\b/iu;

function isDurableStartPeriodCn(text, index, token) {
  const before = text.slice(0, index);
  const after = text.slice(index + token.length);
  if (/(?:从|自|自从|打从|自即日)\s*$/u.test(before)) return true;
  if (/^(?:起|起后|以后|往后|以来)/u.test(after)) return true;
  if (/^开始/u.test(after)) {
    const clause = after.split(/[。；;！!？?\n]/u)[0];
    return /(?:始终|一直|总是|通常|每次|每当|长期|永久|永远|今后|以后|每天|每周|每晚|每月|所有|一律|凡是|无论)/u.test(clause);
  }
  return false;
}
function isDurableStartPeriodEn(text, index, token) {
  const before = text.slice(0, index);
  const after = text.slice(index + token.length);
  if (/\b(?:starting(?:\s+from)?|beginning|as\s+of)\s*$/iu.test(before)) return true;
  if (/\bfrom\s*$/iu.test(before) && !/^\s*'s\b/iu.test(after)) return true;
  return /^\s*(?:onward|onwards|forward|and\s+on|from\s+now\s+on)\b/iu.test(after);
}
function cueOf(text, start, end) {
  const raw = text.slice(start, end).replace(/\s+/g, ' ').trim();
  return raw.length > 100 ? raw.slice(0, 100) : raw;
}
/**
 * Check whether text reads as a durable instruction rather than an explicitly
 * current-turn/one-off request. The check is intentionally conservative:
 * ordinary universal rules (每次/今后/始终/always/every...) without a current-scope
 * cue pass; an explicit current-scope cue blocks automatic protection and a
 * person may revise the text into a durable rule and obtain a fresh review.
 * A cue is ignored only when the same clause explicitly negates that scope
 * (不是一次性/并非仅本次/not a one-off...); object-intervened negations such as
 * "do not use tables for this answer" continue to block.
 */
export function checkRulePermanence(text) {
  if (typeof text !== 'string') throw new TypeError('rule permanence guard requires a string');
  const normalized = text.normalize('NFKC').toLowerCase();
  const markers = [];
  const seen = new Set();
  const pushMarker = (category, cue, index) => {
    if (!cue || seen.has(cue)) return;
    if (Number.isInteger(index) && isNegatedCue(normalized, index)) return;
    seen.add(cue);
    markers.push(Object.freeze({ category, cue }));
  };
  for (const { category, pattern } of PATTERNS) {
    for (const match of normalized.matchAll(pattern)) {
      const cue = match[0].replace(/\s+/g, ' ').trim();
      if (!cue) continue;
      if (isNegatedCue(normalized, match.index) || isRecurringOccurrenceAnaphor(normalized, match.index, cue)) continue;
      pushMarker(category, cue, match.index);
    }
  }

  // Current-period instruction with an explicit future restore (H20 class):
  // the text itself says this period is an exception and the old handling returns.
  for (const period of normalized.matchAll(new RegExp(RELATIVE_PERIOD_CN, 'gu'))) {
    const tail = normalized.slice(period.index + period[0].length);
    const sentence = tail.split(/[。！？!?\n]/u)[0];
    const restore = RESTORE_CN.exec(sentence);
    if (!restore || !FUTURE_AFTER_CN.test(sentence)) continue;
    const end = period.index + period[0].length + restore.index + restore[0].length;
    pushMarker('temporary-period-override', cueOf(normalized, period.index, end), period.index);
  }
  for (const period of normalized.matchAll(new RegExp('\\b(?:' + EN_RELATIVE_PERIOD + ')\\b', 'giu'))) {
    const tail = normalized.slice(period.index + period[0].length);
    const sentence = tail.split(/[.!?\n]/u)[0];
    const restore = RESTORE_EN.exec(sentence);
    if (!restore || !FUTURE_AFTER_EN.test(sentence)) continue;
    const end = period.index + period[0].length + restore.index + restore[0].length;
    pushMarker('temporary-period-override', cueOf(normalized, period.index, end), period.index);
  }

  // A current-period word modifying a one-off task/event noun (H19:
  // 今晚的进度同步会…; also 明天的评审…, 本周五提交周报…). The explicit
  // relative current-period scope on a concrete task/event is itself the cue;
  // a request verb is not required (今晚八点开会 has no modal).
  for (const match of normalized.matchAll(TIME_BOUND_TASK_CN)) {
    const token = ANCHORED_PERIOD_CN.exec(match[0])?.[0] || '';
    if (token && isDurableStartPeriodCn(normalized, match.index, token)) continue;
    pushMarker('time-bound-task-request', cueOf(normalized, match.index, match.index + match[0].length), match.index);
  }
  // A current-period word immediately introducing a direct request/override
  // (今晚请用表格… / 今天下班前，请…). Durable-start shapes (从今天起请始终…,
  // 今天起…, starting today/from today onward) are not current-period exceptions.
  for (const match of normalized.matchAll(PERIOD_DIRECTIVE_CN)) {
    const token = ANCHORED_PERIOD_CN.exec(match[0])?.[0] || '';
    if (!token || isDurableStartPeriodCn(normalized, match.index, token)) continue;
    pushMarker('time-bound-task-request', cueOf(normalized, match.index, match.index + match[0].length), match.index);
  }
  for (const match of normalized.matchAll(EN_PERIOD_DIRECTIVE)) {
    const period = new RegExp('^(?:for\\s+)?(?:' + EN_RELATIVE_PERIOD + ')', 'iu').exec(match[0]);
    if (!period || isDurableStartPeriodEn(normalized, match.index, period[0])) continue;
    pushMarker('time-bound-task-request', cueOf(normalized, match.index, match.index + match[0].length), match.index);
  }

  return Object.freeze({
    policyVersion: RULE_PERMANENCE_GUARD_VERSION,
    eligible: markers.length === 0,
    reason: markers.length === 0 ? 'durable-rule-candidate' : RULE_PERMANENCE_REASON,
    markers: Object.freeze(markers),
  });
}

export default { RULE_PERMANENCE_GUARD_VERSION, RULE_PERMANENCE_REASON, checkRulePermanence };
