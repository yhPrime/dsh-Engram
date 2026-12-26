// M7 S1 fix-3 regression corpus (two-level claim policy).
// The 49 id/text pairs are transcribed verbatim from the reviewer-owned
// `_tmp/m7/s1-review/fix2-probes-result.json` rows (SHA-256 6cfd9febad8f87d434de3dcff57ed9844c0a6d61b29a9106f0adbedd5d6400f5,
// 29 residual-neg + 11 conditional-content-pos + 9 assigned-pos). The legacy reviewer
// expected values are intentionally replaced: residual negatives are not a rule,
// conditional content with explicit user obligation is L2 conditional-dormant
// (gate reason conditional-review, data.conditional=true), assigned positives are active.
// Test data only; production code never imports reviewer artifacts.
const entries = [
  ["residual-neg", "zh-opinion-wo", "在我看来，用户要求每次先给结论。"],
  ["residual-neg", "zh-opinion-geren", "个人认为，用户要求每次先给结论。"],
  ["residual-neg", "zh-report-jubao", "据报道，用户要求每次先给结论。"],
  ["residual-neg", "zh-report-jucheng", "据称，用户要求每次先给结论。"],
  ["residual-neg", "zh-report-youren", "有人说，用户要求每次先给结论。"],
  ["residual-neg", "zh-report-xiaowang", "小王说，用户要求每次先给结论。"],
  ["residual-neg", "zh-past-cengjing", "用户曾经要求每次先给结论。"],
  ["residual-neg", "en-opinion-my", "In my opinion, the user requires concise answers."],
  ["residual-neg", "en-asfar-know", "As far as I know, the user requires concise answers."],
  ["residual-neg", "en-what-tell", "From what I can tell, the user requires concise answers."],
  ["residual-neg", "en-to-knowledge", "To my knowledge, the user requires concise answers."],
  ["residual-neg", "en-colleague", "A colleague says the user requires concise answers."],
  ["residual-neg", "en-user-believes", "The user believes I must answer in French."],
  ["residual-neg", "en-user-thinks", "The user thinks I must answer in French."],
  ["residual-neg", "en-epistemic-must", "The user must be pleased with these concise answers."],
  ["residual-neg", "en-first-must-admit", "I must admit the user has a point."],
  ["residual-neg", "en-previous", "The user previously required concise answers."],
  ["residual-neg", "en-suffix-in-my-view", "The user requires concise answers, in my view."],
  ["residual-neg", "en-conditional-given", "Given that the user requires a summary, give one."],
  ["residual-neg", "en-conditional-incase", "In case the user requires a summary, give one."],
  ["residual-neg", "en-conditional-with", "With the user requiring a summary, give one."],
  ["residual-neg", "en-question-tag-right", "The user requires concise answers, right."],
  ["residual-neg", "en-question-doesnthe", "The user requires concise answers, doesn't he."],
  ["residual-neg", "en-question-might", "Might the user require concise answers."],
  ["residual-neg", "zh-question-me", "用户要求每次先给结论么。"],
  ["residual-neg", "zh-question-ma-soft", "用户要求每次先给结论嘛。"],
  ["residual-neg", "zh-condition-only", "只有用户要求每次先给结论，才会照做。"],
  ["residual-neg", "zh-condition-in", "在用户要求每次先给结论时，照做。"],
  ["residual-neg", "en-conditional-granted", "Granted that the user requires a summary, give one."],
  ["conditional-content-pos", "zh-explicit-if", "用户明确要求：如果遇到不确定的内容，必须明确说明。"],
  ["conditional-content-pos", "zh-explicit-aslong", "用户明确要求：只要发现错误，就必须立即纠正。"],
  ["conditional-content-pos", "zh-explicit-when", "用户明确要求：当回答较长时，必须先给结论。"],
  ["conditional-content-pos", "zh-explicit-possible", "用户要求：回答中可能的歧义必须说明。"],
  ["conditional-content-pos", "en-explicit-if", "The user requires that, if an error occurs, the assistant must report it."],
  ["conditional-content-pos", "en-explicit-when", "The user requires that when a tool fails, the assistant must report it."],
  ["conditional-content-pos", "en-explicit-whenever", "The user requires that answers include sources whenever claims are made."],
  ["conditional-content-pos", "en-explicit-possible", "The user also requires that possible risks be listed."],
  ["conditional-content-pos", "en-explicit-unless", "The user forbids deleting files unless confirmation is obtained."],
  ["conditional-content-pos", "en-explicit-if-tail", "The user requires a summary if the answer is long."],
  ["conditional-content-pos", "en-explicit-should-when", "The user requires that answers should always cite sources when available."],
  ["assigned-pos", "en-delegatable", "The user requires delegatable work to be assigned to capable agents."],
  ["assigned-pos", "en-forbid", "The user forbids emoji-only answers."],
  ["assigned-pos", "zh-forbid", "用户禁止使用表情符号。"],
  ["assigned-pos", "en-i-require", "I require every answer to start with a summary."],
  ["assigned-pos", "en-my-must", "My answers must start with a summary."],
  ["assigned-pos", "en-my-never", "My answers should never omit sources."],
  ["assigned-pos", "zh-wo-must", "我的回答必须包含来源。"],
  ["assigned-pos", "zh-wo-forbid", "我的输出不得包含表情符号。"],
  ["assigned-pos", "en-we-require", "We require concise answers."],
];

export const S1_REVIEW_FIX3_FIXTURES = Object.freeze(entries.map(([group, id, text]) => Object.freeze({
  group, id, text, expected: group === 'assigned-pos' ? 'active' : group === 'conditional-content-pos' ? 'conditional-dormant' : 'dormant',
})));
export const S1_REVIEW_FIX3_COUNTS = Object.freeze({
  total: S1_REVIEW_FIX3_FIXTURES.length,
  residualNeg: S1_REVIEW_FIX3_FIXTURES.filter((item) => item.group === 'residual-neg').length,
  conditionalPos: S1_REVIEW_FIX3_FIXTURES.filter((item) => item.group === 'conditional-content-pos').length,
  assignedPos: S1_REVIEW_FIX3_FIXTURES.filter((item) => item.group === 'assigned-pos').length,
});
