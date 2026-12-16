// Shared presentation labels; these do not infer or mutate record judgments.
const evidenceKind = { user_report: '用户反馈', agent_claim: '助手回复', tool_result: '工具结果', human_check: '人工核验' };
const outcomes = { passed: '通过', failed: '失败', cancelled: '已取消', unknown: '结果未确认' };
export function taskNoteEvidenceLabel(item: { kind: keyof typeof evidenceKind; outcome: keyof typeof outcomes | 'reported' }) {
  const source = evidenceKind[item.kind];
  return item.outcome === 'reported' ? `据${source}，尚待核实` : `${source} · ${outcomes[item.outcome]}`;
}
export const reviewStates = { open: '未解决', needs_check: '待核验', resolved: '已核销', reopened: '再次出现' };
export const intents = { accept_plan: '认可方案', continue: '授权继续', issue: '问题反馈', confirm_result: '确认结果', correct: '纠正要求', stop: '要求停止', unclear: '对象待核对' };
