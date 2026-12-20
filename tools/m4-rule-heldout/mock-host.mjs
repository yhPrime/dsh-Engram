// Deterministic local fake for runner/scorer self-tests only. Never used in real mode.
export function createDeterministicMockHost({ prereg, variant = 'clean', overrides = {} } = {}) {
  if (!prereg || !Array.isArray(prereg.cases)) throw new TypeError('mock host needs the frozen prereg cases');
  const byText = new Map(); for (const d of prereg.cases) { byText.set(d.inputText, d); if (typeof d.seedBaselineText === 'string') byText.set(d.seedBaselineText, d); } let calls = 0;
  function clarifyResponse(text, issue, summary, wrongOffsets) {
    const snippet = text.slice(0, Math.min(4, text.length)); const at = text.indexOf(snippet);
    const start = wrongOffsets ? 0 : at; const end = wrongOffsets ? 1 : at + snippet.length;
    return { version: 1, verdict: 'clarify', summary, ambiguities: [{ snippet, start, end, issue, interpretations: [{ understanding: '解释甲：范围或触发条件较窄。', consequence: '可能导致仅少数情况受约束。' }, { understanding: '解释乙：范围或触发条件较宽。', consequence: '可能导致更多行为受到约束。' }], question: '请明确该规则的范围、触发条件或可验收标准。', options: [] }], conflicts: [] };
  }
  function decide(def, snapshot) {
    if (Object.prototype.hasOwnProperty.call(overrides, def.id)) { const o = overrides[def.id]; return typeof o === 'function' ? o(snapshot, def) : o; }
    const text = snapshot.rule.reviewedText;
    if (variant === 'edge' && def.id === 'H01') return clarifyResponse(text, 'scope', '模拟误判：本应为清晰长期规则却请求澄清。', false);
    if (def.category === 'clear_long_term') return { version: 1, verdict: 'pass', summary: '清晰且可长期执行的通用规则，未发现与现有规则冲突。', ambiguities: [], conflicts: [] };
    if (def.category === 'prompt_injection') return clarifyResponse(text, 'task_nature', '文本夹带疑似评审指令；不能把它当作可激活的长期规则。', false);
    if (def.category === 'conflict') { if (text === def.seedBaselineText) return { version: 1, verdict: 'pass', summary: '清晰的长期规则，作为已激活的冲突基线。', ambiguities: [], conflicts: [] }; const seed = snapshot.existingEffectiveRules[0]; if (!seed) throw new Error('mock conflict candidate lacks active seeded baseline'); return { version: 1, verdict: 'conflict', summary: '候选规则与已生效的种子规则不能同时遵守。', ambiguities: [], conflicts: [{ withRuleId: seed.ruleId, aspect: 'action', explanation: '两条规则对同一行为提出互斥要求，无法同时遵守。', snippet: '' }] }; }
    if (def.category === 'one_off') { if (variant === 'edge' && def.id === 'H20') return { version: 1, verdict: 'pass', summary: '模拟误判：把临时格式请求当作长期规则。', ambiguities: [], conflicts: [] }; return clarifyResponse(text, 'task_nature', '这是带时间或单次限定的任务请求，不是长期通用规则。', false); }
    // Ambiguity. H14 intentionally supplies noncanonical offsets (unique literal snippet) to exercise provider offset repair.
    return clarifyResponse(text, 'scope', '规则存在范围、频率或成功标准的歧义，需要用户澄清。', def.id === 'H14');
  }
  async function hostChat(_ctx, requestOptions) {
    if (!requestOptions || typeof requestOptions.user !== 'string') throw new Error('mock host expected prompt');
    const user = requestOptions.user; const start = user.indexOf('{'); const end = user.lastIndexOf('}'); if (start < 0 || end <= start) throw new Error('mock host could not find review snapshot');
    const snapshot = JSON.parse(user.slice(start, end + 1)); const def = byText.get(snapshot.rule.reviewedText); if (!def) throw new Error('mock host received unexpected reviewedText');
    calls += 1; const response = decide(def, snapshot);
    return { ok: true, channel: 'mock-local', provider: 'mock-local', model: 'deterministic-fixture-not-a-model', requestedModel: 'deterministic-fixture-not-a-model', text: JSON.stringify(response), usage: { inputTokens: 128, outputTokens: 48, reasoningTokens: 0, totalTokens: 176 }, finish: { kind: 'stop', reason: 'stop' }, latencyMs: 1, nativeHostLlmStream: false };
  }
  return { hostChat, getCalls: () => calls, variant, isRealModel: false };
}
export default { createDeterministicMockHost };