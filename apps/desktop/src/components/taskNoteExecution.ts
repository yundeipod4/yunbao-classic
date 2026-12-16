import type { TaskNoteCheckFinding, TaskNoteCheckReport, TaskNoteEvolution, TaskNotesDocument, TaskNoteSourceKey, TaskNoteSourceRef, YunbaoOrderedBlock, YunbaoRunSnapshot } from '@yunbao/workstation-shared-types';
import { taskNoteNodeChatSources } from './taskNoteRelations';
import { taskNoteSourceIdentity } from './taskNoteTrace';

export interface TaskNoteExecutionItem {
  id: string;
  excessCharacters?: number;
  role: 'user' | 'assistant' | 'tool' | 'change' | 'error';
  text: string;
  source: TaskNoteSourceRef;
  lifecycle: YunbaoOrderedBlock['lifecycle'];
}
export interface TaskNoteExecutionRound {
  id: string;
  /** Position within the retained, identified executions; never a session total. */
  position: number;
  active: boolean;
  state: 'running' | 'awaiting' | 'recorded' | 'failed' | 'cancelled';
  title: string;
  titleExcessCharacters?: number;
  executionSteps: number | null;
  toolCalls: number;
  failedTools: number;
  requests: number | null;
  incompleteRequests: number;
  items: TaskNoteExecutionItem[];
  nodeIds: string[];
}
/** Host-neutral reading input. Runtime subscriptions and record writes stay outside the view. */
export interface TaskNoteExecutionState {
  runId: string;
  rounds: TaskNoteExecutionRound[];
  currentId: string | null;
  earlierMessages?: number;
  unattributedMessages: number;
  activityKey: string;
  /** Reuse the exact source aliases indexed by this projection; not a new history. */
  roundIdsBySource: ReadonlyMap<string, ReadonlySet<string>>;
}
export type TaskNoteExecutionSnapshot = Pick<YunbaoRunSnapshot, 'runId' | 'status' | 'turns' | 'activeTurn' | 'executionProgress'>
  & Partial<Pick<YunbaoRunSnapshot, 'messageEnvelopes' | 'messagePageExecutions' | 'messagePageStart'>>;

/** A reading label, not a generated conclusion; the source excerpt stays intact. */
function executionHeading(text: string): string {
  const line = text.trim().split(/\r?\n/u)[0]
    .replace(/^#{1,6}\s+/u, '')
    .replace(/(\*\*|__)(.+?)\1/gu, '$2')
    .replace(/(`+)(.+?)\1/gu, '$2');
  const characters = Array.from(line);
  return characters.length > 88 ? `${characters.slice(0, 88).join('')}…` : line;
}

const QUOTED_SPANS_RE = /“[^”]*”|「[^」]*」|‘[^’]*’|『[^』]*』|"[^"]*"|(?<![A-Za-z])'[^'\n]*'(?![A-Za-z])|`[^`]*`/gu;

// Read only explicit reply limits from the user's instruction. Quoted materials
// and questions can mention a limit without setting one for the conversation.
function replyLimits(text: string, ongoing: number | null, current: number | null) {
  if (!text.includes('字')) return { ongoing, current };
  const instructions = text.replace(QUOTED_SPANS_RE, '').split(/[。；;！!\n]/u);
  for (const raw of instructions) {
    const line = raw.trim().replace(/^请\s*/u, '');
    if (!line || /[？?]/u.test(line)) continue;
    if (/(?:材料|原文|文档|条款|文件|邮件|报告|合同|对方)(?:里|中|上)?(?:写|说|提到|要求|规定)/u.test(line)) continue;
    const recurring = /^(?:(?:后续|今后|以后|接下来)\s*(?:每(?:一)?(?:轮|次)|(?:回复|答复|回答)?都)|每(?:一)?(?:轮|次))/u.test(line);
    const clearAll = /^(?:(?:后续|今后|以后|接下来)\s*)?(?:取消字数限制|不限字数|不再限制字数)$/u.test(line);
    if (!recurring && !clearAll && !/^(?:本轮|这次|本次|这轮|回复|答复|回答|输出|交付|写|总结|概括|说明|解释|列出|整理|精简|压缩|简短|简要|直接|只|用|按|篇幅|字数|最多|不超过|控制在|限制在|\d+\s*(?:个字符|字符|字)\s*(?:以内|之内))/u.test(line)) continue;
    const change = /(?:最多|不超过|控制在|限制在)\s*(\d+)\s*(?:个字符|字符|字)(?:以内|之内)?(?!节)|(\d+)\s*(?:个字符|字符|字)\s*(?:以内|之内)(?!节)|不限字数|取消字数限制|不再限制字数/u.exec(line);
    if (!change) continue;
    const count = change[1] ?? change[2];
    current = count ? Number(count) : null;
    if (recurring || clearAll) ongoing = current;
  }
  return { ongoing, current };
}

/** Read-only adapter from the existing snapshot. No event retention, timer or transcript owner. */
export function projectTaskNoteExecution(snapshot: TaskNoteExecutionSnapshot, document?: TaskNotesDocument | null): TaskNoteExecutionState {
  const { runId } = snapshot;
  type Group = { id: string; blocks: Map<string, YunbaoOrderedBlock>; steps: number | null; measured?: NonNullable<YunbaoRunSnapshot['executionProgress']>['modelRequests'] };
  const groups = new Map<string, Group>();
  const group = (id: string) => {
    let value = groups.get(id);
    if (!value) { value = { id, blocks: new Map(), steps: null }; groups.set(id, value); }
    return value;
  };
  const append = (value: Group, blocks: readonly YunbaoOrderedBlock[]) => {
    for (const block of blocks) {
      const old = value.blocks.get(block.blockId);
      // A cumulative live replay must not reopen a sealed/failed tool or prose.
      if (old && ['sealed', 'failed', 'cancelled'].includes(old.lifecycle)
        && !['sealed', 'failed', 'cancelled'].includes(block.lifecycle)) continue;
      value.blocks.set(block.blockId, block);
    }
  };
  const unknown = new Set<string>();
  for (const turn of snapshot.turns) {
    if (!turn.sourceTurnId || (turn.origin !== 'assistant' && turn.executionSteps === undefined && !turn.modelRequests)) {
      if (turn.origin === 'assistant') turn.messageIds.forEach(id => unknown.add(id));
      continue;
    }
    const value = group(turn.sourceTurnId);
    append(value, turn.blocks);
    if (turn.executionSteps !== undefined) value.steps = turn.executionSteps;
    if (turn.modelRequests) value.measured = turn.modelRequests;
  }
  const progress = snapshot.executionProgress;
  const currentId = progress?.sourceTurnId ?? null;
  if (progress) {
    const value = group(progress.sourceTurnId);
    if (snapshot.activeTurn?.sourceTurnId === progress.sourceTurnId) append(value, snapshot.activeTurn.blocks);
    if (progress.executionSteps !== undefined) value.steps = progress.executionSteps;
    if (progress.modelRequests) value.measured = progress.modelRequests;
  }
  // Runner plain-chat identities refer to the accepted User's existing ID.
  // Only an exact matching anchor is included; nearby Steers are not guessed.
  for (const turn of snapshot.turns) if (turn.origin === 'user') {
    const value = turn.messageIds.map(id => groups.get(id)).find(Boolean);
    if (value) value.blocks = new Map([...turn.blocks.map(block => [block.blockId, block] as const), ...value.blocks]);
  }
  const bySource = new Map<string, Set<string>>();
  const indexSource = (key: TaskNoteSourceKey, id: string) => {
    const identity = taskNoteSourceIdentity(key);
    const ids = bySource.get(identity) ?? new Set(); ids.add(id); bySource.set(identity, ids);
  };
  let ongoingLimit: number | null = null;
  let lastOrdinal = snapshot.messagePageExecutions?.count ?? 0;
  const rounds: TaskNoteExecutionRound[] = [...groups.values()].map(value => {
    let limit = ongoingLimit;
    for (const block of value.blocks.values()) {
      if (block.kind !== 'user-text') continue;
      const limits = replyLimits(block.payload.text, ongoingLimit, limit);
      ongoingLimit = limits.ongoing;
      limit = limits.current;
    }
    const tools = new Map<string, YunbaoOrderedBlock>();
    for (const block of value.blocks.values()) if (block.kind === 'tool') {
      const id = 'id' in block.payload ? block.payload.id : block.payload.toolStepId;
      const old = tools.get(id);
      if (!old || !['sealed', 'failed', 'cancelled'].includes(old.lifecycle)
        || ['sealed', 'failed', 'cancelled'].includes(block.lifecycle)) tools.set(id, block);
      // Tool evidence belongs to its presentation segment, while the round
      // groups all segments by the original execution.
      const sourceTurnId = block.turnId.startsWith('turn:assistant:')
        ? block.turnId.slice('turn:assistant:'.length) : value.id;
      indexSource({ kind: 'tool', run_id: runId, turn_id: sourceTurnId, tool_id: id }, value.id);
    }
    const items: TaskNoteExecutionItem[] = [];
    let lastAnswer: TaskNoteExecutionItem | undefined;
    const replies = new Map<string, { text: string; last: TaskNoteExecutionItem; sealed: boolean }>();
    for (const block of value.blocks.values()) {
      indexSource({ kind: 'message', run_id: runId, message_id: block.messageId }, value.id);
      const key: TaskNoteSourceKey = { kind: 'block', run_id: runId, message_id: block.messageId, block_id: block.blockId };
      indexSource(key, value.id);
      if (block.kind === 'interaction-receipt') {
        const id = 'question' in block.payload ? block.payload.questionId : block.payload.toolCallId;
        if (id) indexSource({ kind: 'interaction', run_id: runId, interaction_id: id }, value.id);
      }
      // Legacy toolSteps and live blocks can carry the same actual call under
      // different block IDs. Index both exact sources, display the call once.
      if (block.kind === 'tool' && tools.get('id' in block.payload ? block.payload.id : block.payload.toolStepId) !== block) continue;
      const text = block.kind === 'user-text' || block.kind === 'narration' || block.kind === 'answer' || block.kind === 'compaction'
        ? block.payload.text : block.kind === 'error' ? block.payload.message
          : block.kind === 'tool' && 'id' in block.payload ? `${block.payload.tool} · ${block.payload.title}` : '';
      if (!text.trim()) continue;
      const role = block.kind === 'user-text' ? 'user' : block.kind === 'tool' ? 'tool' : block.kind === 'error' ? 'error'
        : block.kind === 'compaction' ? 'change' : 'assistant';
      items.push({ id: block.blockId, lifecycle: block.lifecycle, role, text: text.slice(0, 160), source: { key: role === 'user'
        ? { kind: 'message', run_id: runId, message_id: block.messageId } : key, excerpt: text.slice(0, 800) } });
      if (block.kind === 'answer') lastAnswer = items[items.length - 1];
      if (limit !== null && block.kind === 'answer') {
        const prior = replies.get(block.messageId);
        replies.set(block.messageId, { text: (prior?.text ?? '') + text, last: items[items.length - 1],
          sealed: (prior?.sealed ?? true) && block.lifecycle === 'sealed' });
      }
    }
    if (limit !== null && value.id !== currentId) for (const reply of replies.values()) {
      if (!reply.sealed) continue;
      const length = Array.from(reply.text.replace(/(\*{1,3})([^\n]*?)\1/gu, '$2').replace(/\s/gu, '')).length;
      if (length > limit) reply.last.excessCharacters = length - limit;
    }
    const failedTools = [...tools.values()].filter(block => block.lifecycle === 'failed').length;
    const active = value.id === currentId;
    const state: TaskNoteExecutionRound['state'] = active ? snapshot.status === 'awaiting_human' ? 'awaiting' : 'running'
      : failedTools || [...value.blocks.values()].some(block => block.kind === 'error') ? 'failed'
        : [...value.blocks.values()].some(block => block.lifecycle === 'cancelled') ? 'cancelled' : 'recorded';
    const measured = value.measured;
    const requestCount = measured ? measured.requests.length + measured.omitted + measured.incomplete : null;
    // A CLI call does not expose its internal model request count.
    const opaqueCli = requestCount === 0 && Boolean(measured?.cliTurns?.length || measured?.cliOmitted);
    const heading = lastAnswer ?? items.find(item => item.role === 'user');
    return { id: value.id, position: snapshot.messagePageExecutions?.ordinals[value.id] ?? ++lastOrdinal, active, state,
      title: heading ? executionHeading(heading.source.excerpt) : active ? '等待答复' : '本轮没有答复',
      titleExcessCharacters: lastAnswer?.excessCharacters,
      executionSteps: value.steps, toolCalls: tools.size, failedTools,
      requests: opaqueCli ? null : requestCount,
      incompleteRequests: measured?.incomplete ?? 0,
      items, nodeIds: [],
    };
  });
  const roundById = new Map(rounds.map(round => [round.id, round]));
  if (document?.run_id === runId) for (const node of document.evolution?.nodes ?? []) {
    for (const { source } of taskNoteNodeChatSources(node, runId, 'history')) for (const id of bySource.get(taskNoteSourceIdentity(source.key)) ?? []) {
      const round = roundById.get(id)!;
      if (!round.nodeIds.includes(node.id)) round.nodeIds.push(node.id);
    }
  }
  const latest = currentId ? roundById.get(currentId) : rounds.at(-1);
  // Follow only structural execution changes, never every streamed character.
  const activityKey = JSON.stringify([latest?.id, latest?.state, latest?.executionSteps, latest?.requests,
    latest?.toolCalls, latest?.failedTools, latest?.items.map(item => [item.id, item.lifecycle])]);
  return { runId, rounds, earlierMessages: snapshot.messagePageStart, currentId, unattributedMessages: unknown.size, activityKey, roundIdsBySource: bySource };
}

export interface TaskNoteBranchFollowup {
  workRounds: number;
  partialWorkRounds?: boolean;
  request: { position: number; source: TaskNoteSourceRef };
  output?: { nodeId: string; position: number; source: TaskNoteSourceRef; heading: string };
}

function isDirectReturnInstruction(text: string): boolean {
  const unquoted = text.replace(QUOTED_SPANS_RE, ' ').trim();
  if (!unquoted) return false;
  for (const rawClause of unquoted.split(/[。；;！!\n]/u)) {
    const clause = rawClause.trim();
    if (!clause || /[?？]/u.test(clause)) continue;
    if (/^(?:是否|要不要|需不需要|能不能|可不可以)/u.test(clause)) continue;
    if (/(?:如果|假如|若|等(?:到)?|待|之后再|以后再|稍后再)[^，,]*?(?:回到|回归|返回|切回|转回|回(?!答|复|应|顾|头|溯)|继续|接着)/u.test(clause)) continue;
    if (/^(?:(?:好(?:的|吧)?|行|可以|明白|收到|嗯|ok|okay)[，,\s]*)?(?:(?:[^，,]*?(?:先不[^，,]*|先放一放|先搁置[^，,]*|暂不[^，,]*|暂缓[^，,]*|先停[^，,]*|先到这里))[，,\s]+)?(?:那|那么|现在|接下来|下面|咱们|我们)?\s*(?:先)?\s*(?:请\s*)?(?:回到|回归|返回|切回|转回|回(?!答|复|应|顾|头|溯|执|读|查)\S+)/iu.test(clause)) {
      return true;
    }
    if (/^(?:(?:好(?:的|吧)?|行|ok|okay)[，,\s]*)?(?:[^，,]*?(?:先不[^，,]*|先放一放|先搁置[^，,]*|暂不[^，,]*|暂缓[^，,]*|先停[^，,]*))[，,\s]+(?:那|那么|现在|接下来|咱们|我们)?\s*(?:先)?\s*(?:请\s*)?(?:继续|接着)(?:写|做|推进|完成|整理|修改|修订|输出|交付)/iu.test(clause)) {
      return true;
    }
    if (/^(?:(?:ok(?:ay)?|alright|good|fine)[,\s]+)?(?:please\s+)?(?:now\s+)?(?:let['’]s\s+)?(?:return to|go back to|switch back to|get back to|resume)\b/iu.test(clause)) {
      return true;
    }
  }
  return false;
}

/** Read the evidenced transition without changing the saved graph or accepting a deliverable. */
export function taskNoteBranchFollowups(document: TaskNotesDocument, evolution: TaskNoteEvolution, execution: TaskNoteExecutionState) {
  const found = new Map<string, TaskNoteBranchFollowup>();
  if (document.run_id !== execution.runId) return found;
  const nodes = new Map(evolution.nodes.map(node => [node.id, node]));
  const workPath = evolution.mainline.filter(id => nodes.get(id)?.kind !== 'compaction');
  // An exact source and its retained excerpt must agree, even after a correction or replay.
  function citedItem(round: TaskNoteExecutionRound, refs: TaskNoteSourceRef[], role: 'user' | 'assistant') {
    return round.items.find(item => item.role === role && item.lifecycle === 'sealed' && refs.some(ref => {
      const key = ref.key;
      const actual = item.source.key;
      const same = taskNoteSourceIdentity(actual) === taskNoteSourceIdentity(key)
        || (key.kind === 'message' && actual.kind === 'block' && key.run_id === actual.run_id && key.message_id === actual.message_id);
      const excerpt = ref.excerpt.trim().slice(0, 800);
      return same && excerpt.length > 0 && item.source.excerpt.includes(excerpt);
    }));
  }
  const evidence = new Map(document.entries.flatMap(entry => entry.evidence.map(item => [JSON.stringify([entry.id, item.id]), item] as const)));
  for (let i = 1; i < execution.rounds.length; i++) {
    const round = execution.rounds[i];
    const prior = execution.rounds[i - 1].nodeIds.filter(id => nodes.get(id)?.kind === 'branch' && !found.has(id));
    if (!prior.length) continue;
    const matchedCandidates = prior.flatMap(id => {
      const branch = nodes.get(id)!;
      const origin = workPath.indexOf(branch.origin_node_id ?? '');
      const savedReturn = branch.reports.at(-1)?.return_to_node_id;
      const stage = nodes.get(savedReturn ?? workPath[origin + 1]);
      return origin >= 0 && stage?.kind === 'stage' && round.nodeIds.includes(stage.id)
        ? [{ branch, stage, explicit: savedReturn === stage.id }] : [];
    });
    const resolvedCandidates = matchedCandidates.length <= 1
      ? matchedCandidates
      : matchedCandidates.filter(item => item.explicit);
    for (const { branch, stage } of resolvedCandidates) {
      const request = citedItem(round, stage.reports.at(-1)?.instruction?.sources ?? [], 'user');
      // Only direct user instructions. A quoted suggestion, future condition or assistant promise is insufficient.
      if (!request || !isDirectReturnInstruction(request.text)) continue;
      const partialWorkRounds = Boolean(execution.earlierMessages)
        && taskNoteNodeChatSources(branch, document.run_id, 'history')
          .some(({ source }) => !execution.roundIdsBySource.has(taskNoteSourceIdentity(source.key)));
      const followup: TaskNoteBranchFollowup = {
        workRounds: execution.rounds.slice(0, i).filter(r => r.nodeIds.includes(branch.id)).length,
        ...(partialWorkRounds ? { partialWorkRounds: true } : {}),
        request: { position: round.position, source: request.source },
      };
      found.set(branch.id, followup);
      // Accept only a mainline result also cited by its saved evidence. Acknowledgements alone do not qualify.
      for (const next of execution.rounds.slice(i)) {
        if (next !== round && next.nodeIds.some(id => nodes.get(id)?.kind === 'branch')) break;
        const adjacent = workPath[workPath.indexOf(stage.id) + 1];
        const stages = next.nodeIds.map(id => nodes.get(id)).filter(n => n?.kind === 'stage' && (n.id === stage.id || n.id === adjacent));
        if (!stages.length) break;
        for (const node of stages) {
          const report = node!.reports.at(-1)!;
          const result = citedItem(next, report.result?.sources ?? [], 'assistant');
          if (!result) continue;
          const backed = report.evidence_refs.some(ref => {
            const item = evidence.get(JSON.stringify([ref.entry_id, ref.evidence_id]));
            return item && ['reported', 'passed'].includes(item.outcome)
              && citedItem(next, item.sources, 'assistant')?.id === result.id;
          });
          if (backed) {
            followup.output = { nodeId: node!.id, position: next.position, source: result.source, heading: executionHeading(result.source.excerpt).replace(/[：:]$/u, '') };
            break;
          }
        }
        if (followup.output) break;
      }
    }
  }
  return found;
}

/** Link reported work to the finding's sources, not to a shared instruction alone.
 * Counts cover sources in reports already saved at check time. They are not the
 * model's input count, elapsed work time, proof of contribution, or a drift score.
 */
export function projectTaskNoteCheckWork(document: TaskNotesDocument, check: TaskNoteCheckReport, finding: TaskNoteCheckFinding, execution?: TaskNoteExecutionState | null) {
  const references = new Set([finding.conclusion, finding.agreement, finding.change, finding.impact, finding.next_step]
    .flatMap(statement => statement.sources.map(source => taskNoteSourceIdentity(source.key))));
  const work = [];
  for (const node of document.evolution?.nodes ?? []) {
    if (node.kind === 'goal') continue;
    const reports = node.reports.filter(report => report.created_revision <= check.created_revision);
    if (!reports.length) continue;
    const observed = reports.flatMap(report => [report.choice, report.result, report.summary]
      .flatMap(statement => statement?.sources ?? []));
    if (!observed.some(source => 'run_id' in source.key && source.key.run_id === document.run_id
      && references.has(taskNoteSourceIdentity(source.key)))) continue;
    const sources = taskNoteNodeChatSources({ ...node, reports }, document.run_id, 'history');
    const roundIds = new Set<string>();
    if (execution?.runId === document.run_id) for (const { source } of sources) {
      for (const id of execution.roundIdsBySource.get(taskNoteSourceIdentity(source.key)) ?? []) roundIds.add(id);
    }
    const report = reports.at(-1)!;
    work.push({ title: node.title, target: { node_id: node.id, report_revision: report.created_revision },
      roundCount: roundIds.size || null, status: report.status, remainingQuestionCount: report.remaining_questions.length });
  }
  return work;
}
