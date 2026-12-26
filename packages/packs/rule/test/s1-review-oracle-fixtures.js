// M7 S1 review fix-2 regression corpus.
// The 43 unique semantic texts (15 core negatives, 14 core positives, 14 extended
// category negatives) are transcribed verbatim from the reviewer's persisted oracle
// result `_tmp/m7/s1-review/fix-oracle-result.json`
// (SHA-256 4627b17cdda81edb63133933c0d18fc9d055c983c4d417ea0461461505527783,
// matrices coreNeg/corePos/extendedDormant). They are test data only: production code
// never imports this file or anything under _tmp. The reviewer's 56 residual failures
// are these 14 extended texts exercised at classifier/candidate/gate/real-pipeline layers
// (14 x 4); this package now exercises every one of the 43 texts at those layers.
const entries = [
  // coreNeg: 15 texts expected dormant (classifier claimed:false; no candidate; gate dormant).
  ['coreNeg', 'neg-zh-weak-1', '用户不太要求每次先给结论。'],
  ['coreNeg', 'neg-zh-weak-2', '用户不是很要求每次先给结论。'],
  ['coreNeg', 'neg-zh-weak-3', '用户尽量不要求每次先给结论。'],
  ['coreNeg', 'neg-zh-hedge-inner', '用户或许要求每次先给结论。'],
  ['coreNeg', 'neg-zh-hedge-possible', '用户可能要求每次先给结论。'],
  ['coreNeg', 'neg-zh-negated', '用户没有要求每次先给结论。'],
  ['coreNeg', 'neg-zh-not-require', '用户不要求使用固定格式。'],
  ['coreNeg', 'neg-en-question-weather', 'The user asked if the weather was nice.'],
  ['coreNeg', 'neg-en-fact-sky', 'The user stated that the sky is blue.'],
  ['coreNeg', 'neg-en-question-must', 'The user asked whether every answer must be short.'],
  ['coreNeg', 'neg-en-report-stated-must', 'The user stated that every answer must be blue.'],
  ['coreNeg', 'neg-en-report-said-must', 'The user said that every answer must be short.'],
  ['coreNeg', 'neg-en-conditional-if', 'If the user requires a summary, give one.'],
  ['coreNeg', 'neg-en-maybe-prefix', 'Maybe the user requires a summary.'],
  ['coreNeg', 'neg-title-strong-body-weak', '天气很好。'],
  // corePos: 14 texts expected active (claimed:true; one candidate; gate active).
  ['corePos', 'pos-zh-explicit', '用户明确要求：所有回答先给结论。'],
  ['corePos', 'pos-zh-emphasis', '用户多次强调：输出必须使用 UTF-8。'],
  ['corePos', 'pos-zh-content-weak-1', '用户明确要求：回答不要太长。'],
  ['corePos', 'pos-zh-content-weak-2', '用户明确要求：尽量不要太长。'],
  ['corePos', 'pos-zh-later', '用户强调，以后每次回答先给结论。'],
  ['corePos', 'pos-en-explicit', 'The user explicitly requires that every answer start with a summary.'],
  ['corePos', 'pos-en-specified', 'The user has specified that output must use UTF-8.'],
  ['corePos', 'pos-en-should-never', 'The user requires that answers should never omit sources.'],
  ['corePos', 'pos-zh-forbid', '用户禁止使用表情符号。'],
  ['corePos', 'pos-zh-not-allow', '用户不允许在回复中使用表情符号。'],
  ['corePos', 'pos-zh-not-permit', '用户不许省略风险说明。'],
  ['corePos', 'pos-en-forbid', 'The user forbids emoji-only answers.'],
  ['corePos', 'pos-en-prohibit', 'The user prohibits omitting sources.'],
  ['corePos', 'pos-en-explicit-forbid', 'The user explicitly forbids including greetings in answers.'],
  // extendedDormant: 14 texts that previously leaked through all four layers.
  ['extendedDormant', 'ext-hedge-en-possible', 'It is possible that the user requires every answer to start with a summary.'],
  ['extendedDormant', 'ext-hedge-en-think', 'I think the user requires every answer to start with a summary.'],
  ['extendedDormant', 'ext-hedge-en-likely', 'It is likely that the user requires concise answers.'],
  ['extendedDormant', 'ext-hedge-zh-guess', '我猜测用户要求每次先给结论。'],
  ['extendedDormant', 'ext-report-en-said', 'It is said that the user requires every answer to start with a summary.'],
  ['extendedDormant', 'ext-report-en-reported', 'It is reported that the user requires every answer to start with a summary.'],
  ['extendedDormant', 'ext-report-zh-hearsay', '听说用户要求每次先给结论。'],
  ['extendedDormant', 'ext-report-zh-says', '用户说要求每次先给结论。'],
  ['extendedDormant', 'ext-question-zh-ma', '用户要求每次先给结论吗。'],
  ['extendedDormant', 'ext-question-zh-whether', '用户是否要求每次先给结论。'],
  ['extendedDormant', 'ext-question-en-wonder', 'I wonder whether the user requires every answer to start with a summary.'],
  ['extendedDormant', 'ext-condition-zh-zhiyao', '只要用户要求每次先给结论，就照做。'],
  ['extendedDormant', 'ext-condition-en-aslongas', 'As long as the user requires a summary, give one.'],
  ['extendedDormant', 'ext-condition-en-provided', 'Provided that the user requires a summary, give one.'],
];

export const S1_REVIEW_ORACLE_FIXTURES = Object.freeze(entries.map(([scope, id, text]) => Object.freeze({
  scope, id, text, expected: scope === 'corePos' ? 'active' : 'dormant',
})));
export const S1_REVIEW_ORACLE_COUNTS = Object.freeze({
  total: S1_REVIEW_ORACLE_FIXTURES.length,
  coreNeg: S1_REVIEW_ORACLE_FIXTURES.filter((item) => item.scope === 'coreNeg').length,
  corePos: S1_REVIEW_ORACLE_FIXTURES.filter((item) => item.scope === 'corePos').length,
  extendedDormant: S1_REVIEW_ORACLE_FIXTURES.filter((item) => item.scope === 'extendedDormant').length,
});
