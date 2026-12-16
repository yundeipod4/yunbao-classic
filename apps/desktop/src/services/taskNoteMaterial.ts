import type { TaskNoteCapturedSource, TaskNoteCollection, TaskNoteCollectRequest, TaskNoteExperience, TaskNoteExperienceContent, TaskNoteExperienceComparison, TaskNoteExperienceCondition, TaskNoteExperienceUseRef, TaskNoteMaterial, TaskNoteSourceRef, TaskNoteStatement, TaskNotesDocument, TaskNoteCheckRef, TaskNoteReview, TaskNoteEntry, YunbaoMessageEnvelope } from '@yunbao/workstation-shared-types';
import type { ScratchDiscussionMessage } from './scratchDiscussionApi';
import type { Attachment } from './composerTypes';
import type { SessionRecord } from './runApi';
import { isWorkflowRefineEligible } from './workflowAgentSteps';
import { projectTaskNoteEvolution, taskNoteEvolutionPositionLabel, taskNoteKeyDocuments, taskNoteAgreements } from '../components/taskNoteRelations';

/** Target capability, not the source record's readability or execution status. */
export function taskNoteTargetUnavailable(session: SessionRecord | undefined): string | null {
  if (!session) return '目标任务已删除或尚未登记，请重新选择。';
  if (session.is_notes || session.conversation_scope === 'note_companion') return '笔记陪写不是任务记录的接收目标。';
  if (session.archived) return '目标任务已归档，请先取消归档。';
  if (session.frozen) return '目标任务已冻结，不能接收输入。';
  if (session.workflow_id && !isWorkflowRefineEligible(session.status, session.workflow_id)) return '工作流仅在暂停精修或结束后接收精修材料；运行反馈和审批不接收。';
  return null;
}

export function taskNoteMaterialId(material: TaskNoteMaterial): string {
  return material.kind === 'task_note_selection' ? material.selection.selection_id : material.experience.selection_id;
}

export function taskNoteMaterialLabel(material: TaskNoteMaterial): string {
  if (material.kind === 'experience' && material.experience.correction) return '任务记录 · 纠偏依据';
  if (material.kind === 'experience' && material.use) return material.use.purpose === 'reference'
    ? '任务记录 · 经验参考' : `任务记录 · ${taskNoteExperienceMakeLabel(material.experience.content!)}`;
  return material.kind === 'task_note_selection' ? `任务记录 · ${material.selection.entries.length} 项` : material.experience.context.kind === 'trace' ? '任务轨迹 · 选材' : '任务记录 · 经验';
}

/** Use the existing analysis, not another model. Freeze intent and provenance before transfer. */
export function captureTaskNoteCorrection(document: TaskNotesDocument, checkRef: TaskNoteCheckRef, capturedAt: string): Extract<TaskNoteMaterial, { kind: 'experience' }> {
  const check = document.checks?.find(item => item.request_id === checkRef.request_id);
  const finding = check?.findings.find(item => item.id === checkRef.finding_id);
  if (!check || !finding) throw new Error('这条检查发现已不在当前记录，请重新核对。');
  const statements = [finding.agreement, finding.conclusion, finding.change, finding.impact, finding.next_step];
  const agreements = taskNoteAgreements(document);
  const stable = [...agreements.goals, ...agreements.constraints].map(item => item.requirement);
  statements.push(...stable);
  const report = finding.target ? document.evolution?.nodes.find(item => item.id === finding.target!.node_id)?.reports
    .find(item => item.created_revision === finding.target!.report_revision) : null;
  if (finding.target && !report) throw new Error('原阶段解释已不在当前记录，请重新核对。');
  if (report?.result) statements.push(report.result);
  const sources: TaskNoteSourceRef[] = [];
  const seen = new Set<string>();
  let hasLocatorExcerpts = false;
  for (const statement of statements) for (const ref of statement.sources) {
    const key = JSON.stringify([Object.entries(ref.key).sort(([a], [b]) => a.localeCompare(b)), ref.excerpt]);
    if (!seen.has(key)) {
      seen.add(key);
      // Like trace material: transfer the advice, not whole tool transcripts.
      // The original check keeps complete evidence under these same source keys.
      const excerpt = Array.from(ref.excerpt);
      hasLocatorExcerpts ||= excerpt.length > 240;
      sources.push({ key: structuredClone(ref.key), excerpt: excerpt.slice(0, 240).join('') });
    }
  }
  const material: Extract<TaskNoteMaterial, { kind: 'experience' }> = { kind: 'experience', experience: {
    selection_id: crypto.randomUUID(), origin: 'user_selection',
    context: { kind: 'live', run_id: document.run_id, document_id: document.id, revision: document.revision },
    correction: { target: structuredClone(finding.target), check: structuredClone(checkRef), requirement_refs: structuredClone(finding.requirement_refs) },
    text: [
      '## 本次纠偏\n请核对下面的差额，再按建议调整下一步；这不是重新启动整个任务。',
      `### 原约定\n${finding.agreement.text}${stable.length ? `\n\n仍有效的目标与约束：\n${stable.map(item => `- ${item.text}`).join('\n')}` : ''}`,
      `### 需要核对的差额\n${finding.conclusion.text}\n${finding.change.text}\n影响：${finding.impact.text}`,
      `### 建议下一步\n${finding.next_step.text}`,
      `### 继续保留\n已验证成果继续保留；未解问题和失败路径不能删除。${report?.result ? `\n当时记录的结果（不是新的验证）：${report.result.text}` : ''}`,
      '### 最小核验\n对照本次要求查后续实际行动与同范围证据；助手回应、Todo 完成或无关测试不算核销。尚缺范围继续列出，不扩大为已全部解决。',
      `来源：检查截至 ${check.source_range.captured_at}；捕获于 ${capturedAt}。${hasLocatorExcerpts ? '\n来源仅附定位摘录，不是完整依据；完整依据保留在原检查记录，可按来源回读。' : ''}${check.source_range.limitations.length ? `\n覆盖限制：${check.source_range.limitations.join('；')}` : ''}`,
    ].join('\n\n'), sources,
  } };
  checkTaskNoteMaterialSize([material]);
  return material;
}

export interface TaskNoteCorrectionUse {
  material_id: string;
  source: TaskNoteSourceRef;
  state: 'proposed' | 'responded' | 'acted' | 'verified';
  ambiguous?: boolean;
  followups: { entry: TaskNoteEntry; review: TaskNoteReview }[];
  currentFollowups: { entry: TaskNoteEntry; review: TaskNoteReview }[];
}
/** Accepted User envelopes and saved reviews only. A queue/transfer ACK is never sending. */
export function taskNoteCorrectionUses(document: TaskNotesDocument, messages: readonly YunbaoMessageEnvelope[], checkRef?: TaskNoteCheckRef): TaskNoteCorrectionUse[] {
  const uses = new Map<string, TaskNoteCorrectionUse>();
  const matches = (check: TaskNoteCheckRef | null) => !checkRef || check?.request_id === checkRef.request_id && check.finding_id === checkRef.finding_id;
  for (const entry of document.entries) for (const review of entry.reviews) {
    const correction = review.correction;
    if (!correction || correction.message.run_id !== document.run_id || !matches(correction.check)) continue;
    const id = JSON.stringify([correction.message.message_id, correction.material_id]);
    const use = uses.get(id) ?? { material_id: correction.material_id, source: { key: correction.message,
      excerpt: review.sources.find(ref => ref.key.kind === 'message' && ref.key.run_id === correction.message.run_id
        && ref.key.message_id === correction.message.message_id)?.excerpt ?? '' }, state: 'proposed', followups: [], currentFollowups: [] };
    use.followups.push({ entry, review }); uses.set(id, use);
  }
  for (const message of messages) {
    if (message.origin !== 'user') continue;
    for (const material of message.taskNoteMaterials ?? []) {
      if (material.kind !== 'experience') continue;
      const { context, correction, selection_id } = material.experience;
      if (!correction || !matches(correction.check) || context.kind !== 'live' || context.run_id !== document.run_id || context.document_id !== document.id || context.revision > document.revision) continue;
      const id = JSON.stringify([message.messageId, selection_id]);
      const existing = uses.get(id);
      if (existing) {
        // Known sends follow canonical message order, not entry storage order.
        uses.delete(id); uses.set(id, existing);
      } else uses.set(id, { material_id: selection_id, source: { key: { kind: 'message', run_id: document.run_id, message_id: message.messageId },
        excerpt: message.transportText.slice(0, 240) }, state: 'proposed', followups: [], currentFollowups: [] });
    }
  }
  for (const use of uses.values()) {
    if (!use.followups.length) continue;
    const byEntry = new Map<string, Map<string, TaskNoteCorrectionUse['followups'][number]>>();
    const byScope = new Map<string, Map<string, TaskNoteCorrectionUse['followups'][number]>>();
    const scopeKey = (ref: NonNullable<TaskNoteReview['requirement_ref']>) => JSON.stringify([ref.entry_id, ref.requirement_id, ref.revision]);
    for (const followup of use.followups) {
      const scopes = byEntry.get(followup.entry.id) ?? new Map();
      const ref = followup.review.requirement_ref;
      if (!ref) scopes.clear();
      else scopes.delete('unscoped');
      scopes.set(ref ? scopeKey(ref) : 'unscoped', followup);
      byEntry.set(followup.entry.id, scopes);
    }
    use.currentFollowups = [...byEntry.values()].flatMap(scopes => [...scopes.values()]);
    for (const followup of use.currentFollowups) {
      if (followup.review.requirement_ref) {
        const key = scopeKey(followup.review.requirement_ref);
        const owners = byScope.get(key) ?? new Map();
        owners.set(followup.entry.id, followup); byScope.set(key, owners);
      }
    }
    const current = use.currentFollowups.map(item => item.review);
    use.state = current.some(review => review.correction!.action) ? 'acted' : current.some(review => review.correction!.response) ? 'responded' : 'proposed';
    const refs = use.followups[0].review.correction!.requirement_refs;
    use.ambiguous = refs.some(ref => (byScope.get(scopeKey(ref))?.size ?? 0) > 1);
    if (refs.length && !use.ambiguous && current.every(review => review.state === 'resolved' && !review.remaining_questions.length && review.correction!.action) && refs.every(ref => {
      const followup = byScope.get(scopeKey(ref))?.values().next().value;
      return followup?.review.state === 'resolved' && !followup.review.remaining_questions.length && followup.review.correction?.action && followup.review.evidence_ids.some(id => {
        const evidence = followup.entry.evidence.find(item => item.id === id);
        return evidence?.outcome === 'passed' && ['tool_result', 'human_check'].includes(evidence.kind);
      });
    })) use.state = 'verified';
  }
  return [...uses.values()];
}

export interface TaskNoteExperienceUse extends TaskNoteExperienceUseRef {
  source: TaskNoteSourceRef;
  state: 'proposed' | 'adopted' | 'effective' | 'not_applicable' | 'failed';
  ambiguous?: boolean;
  followups: { entry: TaskNoteEntry; review: TaskNoteReview }[];
  currentFollowups: { entry: TaskNoteEntry; review: TaskNoteReview }[];
}
/** Read accepted sending facts and original saved reviews, including compressed sends. */
export function taskNoteExperienceUses(runId: string, document: Pick<TaskNotesDocument, 'run_id' | 'entries'> | null, messages: readonly YunbaoMessageEnvelope[]): TaskNoteExperienceUse[] {
  const uses = new Map<string, TaskNoteExperienceUse>();
  if (document?.run_id === runId) for (const entry of document.entries) for (const review of entry.reviews) {
    const fixed = review.experience_use;
    if (!fixed || fixed.message.run_id !== runId) continue;
    const id = JSON.stringify([fixed.message.message_id, fixed.material_id]);
    const use = uses.get(id) ?? { ...fixed, source: { key: fixed.message,
      excerpt: review.sources.find(ref => ref.key.kind === 'message' && ref.key.run_id === runId && ref.key.message_id === fixed.message.message_id)?.excerpt ?? '' },
    state: 'proposed', followups: [], currentFollowups: [] };
    use.followups.push({ entry, review }); uses.set(id, use);
  }
  for (const message of messages) {
    if (message.origin !== 'user') continue;
    for (const material of message.taskNoteMaterials ?? []) {
      if (material.kind !== 'experience' || !material.use || !material.experience.content) continue;
      const { selection_id, context, reference, content } = material.experience;
      const id = JSON.stringify([message.messageId, selection_id]);
      const existing = uses.get(id);
      if (existing) {
        // Preserve saved results while ordering known sends by the same owner.
        uses.delete(id); uses.set(id, existing);
      } else {
        const source: TaskNoteSourceRef = { key: { kind: 'message', run_id: runId, message_id: message.messageId }, excerpt: (message.transportText || material.use.text).slice(0, 240) };
        uses.set(id, { material_id: selection_id, message: source.key as TaskNoteExperienceUseRef['message'], context, reference,
          title: content.title, purpose: material.use.purpose, source, state: 'proposed', followups: [], currentFollowups: [] });
      }
    }
  }
  for (const use of uses.values()) {
    const byEntry = new Map<string, Map<string, TaskNoteExperienceUse['followups'][number]>>();
    for (const followup of use.followups) {
      const scopes = byEntry.get(followup.entry.id) ?? new Map();
      const ref = followup.review.requirement_ref;
      if (!ref) scopes.clear();
      else scopes.delete('unscoped');
      scopes.set(ref ? JSON.stringify([ref.entry_id, ref.requirement_id, ref.revision]) : 'unscoped', followup);
      byEntry.set(followup.entry.id, scopes);
    }
    use.currentFollowups = [...byEntry.values()].flatMap(scopes => [...scopes.values()]);
    const current = use.currentFollowups.map(followup => followup.review);
    if (!current.length) continue;
    use.state = current.some(review => review.experience_use!.action) ? 'adopted' : 'proposed';
    const outcomes = new Set(current.map(review => review.experience_use!.outcome));
    use.ambiguous = outcomes.size > 1;
    if (!use.ambiguous) {
      const outcome = current[0].experience_use!.outcome;
      if (outcome !== 'unknown') use.state = outcome;
    }
  }
  return [...uses.values()];
}

export function taskNoteMaterialSourceLabel(material: TaskNoteMaterial): string {
  const source = material.kind === 'task_note_selection' ? material.selection.source : material.experience.context;
  if (source.kind === 'trace') return `来源任务 ${source.run_id} · 轨迹捕获于 ${source.captured_at}（原始来源选材）`;
  return source.kind === 'live' ? `来源任务 ${source.run_id} · 记录 ${source.document_id} · 修订 ${source.revision}` : `来源藏品 ${source.artifact_id}`;
}

/** Freeze only explicitly chosen, already captured evidence; never generate a record. */
export function captureTraceMaterial(runId: string, source: TaskNoteCapturedSource, capturedAt: string): Extract<TaskNoteMaterial, { kind: 'experience' }> {
  if (!source.text.trim()) throw new Error('该来源没有保留正文，请先查看来源元数据；没有补造可回用内容。');
  const material: Extract<TaskNoteMaterial, { kind: 'experience' }> = { kind: 'experience', experience: {
    selection_id: crypto.randomUUID(), context: { kind: 'trace', run_id: runId, captured_at: capturedAt }, origin: 'user_selection',
    text: `用户选择的轨迹保留内容（不是任务验收）：\n\n${source.text}${source.limitations.length ? `\n\n来源限制：\n${source.limitations.map(item => `- ${item}`).join('\n')}` : ''}`,
    sources: [{ key: structuredClone(source.key), excerpt: source.text.slice(0, 240) }],
  } };
  checkTaskNoteMaterialSize([material]);
  return material;
}

/** One saved interpretation, not a second graph or a request to execute the branch. */
export function captureEvolutionMaterial(document: TaskNotesDocument, nodeId: string, capturedAt: string): Extract<TaskNoteMaterial, { kind: 'experience' }> {
  const evolution = document.evolution ? projectTaskNoteEvolution(document.evolution) : null;
  const node = evolution?.nodes.find(item => item.id === nodeId);
  if (!node) throw new Error('所选阶段已不在当前记录中，请重新选择。');
  const report = node.reports.at(-1);
  if (!report) throw new Error('该阶段尚无已保存解释，不能生成选材。');
  const sources: TaskNoteSourceRef[] = [];
  const seen = new Set<string>();
  const addSources = (refs: TaskNoteSourceRef[]) => {
    for (const ref of refs) {
      const identity = JSON.stringify([Object.entries(ref.key).sort(([a], [b]) => a.localeCompare(b)), ref.excerpt]);
      if (!seen.has(identity)) { seen.add(identity); sources.push(structuredClone(ref)); }
    }
  };
  const statement = (value: TaskNoteStatement | null) => {
    if (!value) return '本段解释未记录此项，不代表原对话缺失。';
    addSources(value.sources);
    const basis = { source: '来源记录', inference: '归纳解释，需核对依据', manual: '人工观察' }[value.basis];
    return `（${basis}）\n${value.text}${value.sources.length ? '' : '\n未关联原来源。'}`;
  };
  const statuses = { unknown: '状态未知', running: '推进中', awaiting: '待核验／决定', blocked: '阻塞／失败未解', verified: '范围内已核验', deferred: '已延期', cancelled: '已取消' };
  const kinds = { goal: '目标', stage: '阶段', turn: '关键变化', branch: '工作支线', compaction: '上下文压缩' };
  const title = (id: string) => evolution!.nodes.find(item => item.id === id)?.title ?? '关联阶段缺失，待核对';
  const parts = [
    `## ${node.title}`,
    statement(report.summary),
    `整理时状态：${statuses[report.status]}（不是实时执行状态）`,
  ];
  const structure = [...node.reports].reverse().find(item => item.structure)?.structure;
  if (structure) parts.push(`### 归属更正\n${kinds[structure.previous.kind]} → ${kinds[structure.corrected.kind]}\n${taskNoteEvolutionPositionLabel(structure.previous, evolution!.nodes)} → ${taskNoteEvolutionPositionLabel(structure.corrected, evolution!.nodes)}\n${statement(structure.reason)}\n只更正记录归属，原关系和解释保留；不代表问题已解决。`);
  if (node.kind === 'branch') parts.push(`分出自：${node.origin_node_id ? title(node.origin_node_id) : '未记录'}\n回归：${report.return_to_node_id ? title(report.return_to_node_id) : '未记录回归主线'}\n回归、延期或回应不等于已解决。`);
  for (const [label, value] of [['当时的用户指示', report.instruction], ['助手选择与行动', report.choice], ['结果与验证范围', report.result]] as const) parts.push(`### ${label}\n${statement(value)}`);
  for (const item of taskNoteKeyDocuments(document).filter(item => item.value.decision_refs.some(ref => ref.node_id === nodeId))) {
    const { value } = item;
    parts.push(`### 关联关键文档 · ${value.title}\n位置：${value.location}\n${statement(value.purpose)}\n当时版本：${value.version ? statement(value.version) : '未记录；保留原摘录，不猜当前文件版本。'}\n${item.requirements.length ? `支持要求：${item.requirements.map(ref => `${ref.text}${ref.current ? '' : '（此前要求，适用性待核对）'}`).join('；')}\n` : ''}依据记录整理于 ${item.recorded_at}；关联本段已记录决定，不表示当前文件已读取，也不是验收证明。`);
  }
  const evidenceKinds = { user_report: '用户报告', agent_claim: '助手声明', tool_result: '工具结果', human_check: '人工核验' };
  const outcomes = { reported: '已报告', passed: '通过', failed: '失败', cancelled: '取消', unknown: '未知' };
  for (const ref of report.evidence_refs) {
    const evidence = document.entries.find(entry => entry.id === ref.entry_id)?.evidence.find(item => item.id === ref.evidence_id);
    parts.push(`### 关联结果\n${evidence ? `${evidenceKinds[evidence.kind]} · ${outcomes[evidence.outcome]} · 范围：${evidence.scope}\n${statement(evidence)}` : '当前记录未包含这条证据，不从其他任务补齐。'}`);
  }
  const responses = new Map(node.reports.flatMap(item => item.observation_responses ?? []).map(item => [item.entry_id, item.response]));
  for (const entry of document.entries.filter(item => item.evolution_target?.node_id === nodeId)) {
    const response = responses.get(entry.id);
    addSources([{ key: { kind: 'entry', run_id: document.run_id, document_id: document.id, entry_id: entry.id }, excerpt: entry.task_context.text.slice(0, 240) }]);
    parts.push(`### 用户更正（针对解释修订 ${entry.evolution_target!.report_revision}）\n${statement(entry.task_context)}\n\n${response ? `整理回应（回应不等于已解决）：\n${statement(response)}` : '待后续整理回应；上方仍是此前解释。'}`);
  }
  parts.push(`### 仍待核对\n${report.remaining_questions.length ? report.remaining_questions.map(statement).join('\n\n') : '本次整理未列出疑问，不代表用户验收。'}`);
  const range = document.source_range;
  parts.push(`### 选材范围与时点\n用户选择的${kinds[node.kind]}解释 · 捕获于 ${capturedAt} · 解释修订 ${report.created_revision}。\n仅含本段当前解释、关联结果与更正，不是完整走向快照，不是执行指令或验收证明。\n不含其他阶段、完整历史判断或原始工具全文。${range ? `\n记录最近一次整理来源截至 ${range.captured_at}：${range.coverage === 'partial' ? '部分来源' : '当时保留的来源'}；不代表本段全部历史覆盖。${range.limitations.length ? `\n${range.limitations.join('\n')}` : ''}` : '\n没有保留整体来源范围，不能判断覆盖完整。'}`);
  const material: Extract<TaskNoteMaterial, { kind: 'experience' }> = { kind: 'experience', experience: {
    selection_id: crypto.randomUUID(), origin: 'user_selection',
    context: { kind: 'live', run_id: document.run_id, document_id: document.id, revision: document.revision },
    text: parts.join('\n\n'), sources,
  } };
  checkTaskNoteMaterialSize([material]);
  return material;
}

/** A saved collection is the provenance boundary, not permission to read its old task. */
export function taskNoteObservationSources(experience: TaskNoteExperience): TaskNoteSourceRef[] {
  const context = experience.context;
  if (context.kind !== 'collection') return structuredClone(experience.sources);
  const sources = experience.sources.filter(ref => ref.key.kind === 'artifact' && ref.key.artifact_id === context.artifact_id);
  if (!sources.length) throw new Error('缺少原藏品内容标识，请从博物馆重新选择；当前材料仍保留。');
  // Collection captions can be renamed; retain content identity, not a mutable
  // caption as an asserted verbatim excerpt. Original evidence stays in content.
  return sources.map(ref => ({ key: structuredClone(ref.key), excerpt: '' }));
}

/** User-selected discussion text is not a summary or execution evidence. */
export function captureScratchExperience(context: TaskNoteMaterial, messages: ScratchDiscussionMessage[], selectedIds: string[]): TaskNoteMaterial {
  const ids = new Set(selectedIds);
  const selected = messages.filter(message => message.id && ids.has(message.id));
  if (!ids.size || selected.length !== ids.size) throw new Error('所选侧聊内容已不存在，请重新选择。');
  if (selected.some(message => message.lifecycle === 'streaming')) throw new Error('所选回答尚未结束，请稍后核对。');
  if (selected.some(message => !message.content.trim())) throw new Error('所选内容为空，请重新选择。');
  const source = context.kind === 'task_note_selection' ? context.selection.source : context.experience.context;
  const sources: TaskNoteSourceRef[] = context.kind === 'experience' ? structuredClone(context.experience.sources) : context.selection.entries.map(entry => ({
    key: context.selection.source.kind === 'live'
      ? { kind: 'entry', run_id: context.selection.source.run_id, document_id: context.selection.source.document_id, entry_id: entry.id }
      : { kind: 'artifact', artifact_id: context.selection.source.artifact_id, content_id: entry.id },
    excerpt: entry.title,
  }));
  const material: TaskNoteMaterial = { kind: 'experience', experience: {
    selection_id: crypto.randomUUID(), context: structuredClone(source), origin: 'user_selection', sources,
    text: selected.map(message => `${message.role === 'user' ? '用户选择的发言' : '侧聊回答（未经核验）'}：\n${message.content}`).join('\n\n'),
  } };
  checkTaskNoteMaterialSize([material]);
  return material;
}

/** Only an explicit selection from this immutable collection becomes new material. */
export function captureCollectionSelection(collection: TaskNoteCollection, selected: Record<string, number>): TaskNoteMaterial {
  const content = structuredClone(collection.content);
  const source = { kind: 'collection' as const, artifact_id: collection.id };
  if (content.kind === 'task_note_snapshot') {
    const picked = captureTaskNoteSelection(content.document, selected);
    picked.selection.source = source;
    return picked;
  }
  if (content.kind === 'experience') {
    content.experience = { ...content.experience, selection_id: crypto.randomUUID(), context: source,
      sources: [{ key: { kind: 'artifact', artifact_id: collection.id, content_id: content.experience.selection_id }, excerpt: collection.title }, ...content.experience.sources] };
  } else {
    const entries = content.selection.entries.filter(entry => entry.id in selected);
    if (!entries.length || entries.length !== Object.keys(selected).length || entries.some(entry => entry.updated_revision !== selected[entry.id])) throw new Error('选中内容已变化，请重新核对。');
    content.selection = { selection_id: crypto.randomUUID(), selected_at: new Date().toISOString(), source, entries };
  }
  checkTaskNoteMaterialSize([content]);
  return content;
}

export function captureCollectionEvolutionMaterial(collection: TaskNoteCollection, nodeId: string): TaskNoteMaterial {
  if (collection.content.kind !== 'task_note_snapshot') throw new Error('该收藏没有完整历程。');
  const document = collection.content.document;
  const material = captureEvolutionMaterial(document, nodeId, new Date().toISOString());
  material.experience.context = { kind: 'collection', artifact_id: collection.id };
  material.experience.sources = [{ key: { kind: 'artifact', artifact_id: collection.id, content_id: document.id }, excerpt: '' }, ...material.experience.sources.map(ref =>
    ref.key.kind === 'entry' && ref.key.run_id === document.run_id && ref.key.document_id === document.id
      ? { ...ref, key: { kind: 'artifact' as const, artifact_id: collection.id, content_id: ref.key.entry_id } } : ref)];
  checkTaskNoteMaterialSize([material]);
  return material;
}

/** Edited output is a new draft, not the old saved identity or its proof. */
export function reviseTaskNoteExperience(experience: TaskNoteExperience, body: string): TaskNoteExperience {
  if (!body.trim()) throw new Error('具体内容不能为空。');
  const { reference: _reference, correction: _correction, ...draft } = structuredClone(experience);
  const content = { ...draft.content!, body, result: null };
  const changed = { ...draft, selection_id: crypto.randomUUID(), content, text: taskNoteExperienceText(content) };
  checkTaskNoteMaterialSize([{ kind: 'experience', experience: changed }]);
  return changed;
}

/** An explicit new collection, not a mutation or an inferred version relationship. */
export function taskNoteCollectionRevisionRequest(collection: TaskNoteCollection, changed: TaskNoteExperience): Extract<TaskNoteCollectRequest, { kind: 'experience' }> {
  if (collection.content.kind !== 'experience' || !collection.content.experience.content) throw new Error('原收藏不是具备具体内容的项目经验。');
  const material: Extract<TaskNoteMaterial, { kind: 'experience' }> = { kind: 'experience', experience: {
    ...changed, context: { kind: 'collection', artifact_id: collection.id }, sources: [
      { key: { kind: 'artifact', artifact_id: collection.id, content_id: collection.content.experience.selection_id }, excerpt: '' }, ...changed.sources,
    ],
  } };
  return { ...taskNoteCollectRequest(material) as Extract<TaskNoteCollectRequest, { kind: 'experience' }>, revises: collection.id };
}

export function taskNoteCollectRequest(material: TaskNoteMaterial): TaskNoteCollectRequest {
  checkTaskNoteMaterialSize([material]);
  const base = { request_id: taskNoteMaterialId(material), title: taskNoteMaterialLabel(material), room: '' };
  if (material.kind === 'experience') return { ...base, title: material.experience.content?.title ?? base.title, kind: 'experience', experience: material.experience };
  const { source, entries } = material.selection;
  if (source.kind !== 'live') throw new Error('这些事项已来自固定藏品，无需重复收藏。');
  return { ...base, title: entries[0].title, kind: 'entries', run_id: source.run_id, document_id: source.document_id, selected: entries.map(entry => ({ entry_id: entry.id, revision: entry.updated_revision })) };
}

export const taskNoteExperienceKinds: Record<TaskNoteExperienceContent['kind'], string> = {
  checklist: '检查清单', workflow: '流程改进', script: '脚本制作稿', prompt: '提示词', expert_method: '专家方法',
  decision: '设计／决策', rule: '规则差异', test: '测试／验收', pitfall: '避坑方法', prerequisite: '前置经验',
  periodic: '检查时机', content: '实操总结', project_memory: '项目记忆补充稿',
};
export const taskNoteExperienceCarriers: Record<TaskNoteExperienceContent['recommendation']['carrier'], string> = {
  document: '文档／清单', dialogue: '对话参考', skill: 'Skill 制作稿', agents: '原规则文件差异', workflow: '原工作流补充',
  script: '项目脚本', test: '测试用例', hook: '钩子制作建议', schedule: '定时检查建议', expert: '已有专家的方法补充', project_memory: '原项目记忆补充',
};
export function taskNoteExperienceMakeLabel(content: TaskNoteExperienceContent): string {
  const actions: Record<TaskNoteExperienceContent['kind'], string> = {
    checklist: '制作检查清单', workflow: '完善工作流程', script: '制作脚本', prompt: '整理为提示词',
    expert_method: '完善专家方法', decision: '整理决策文档', rule: '整理规则差异', test: '制作测试用例',
    pitfall: '整理避坑表', prerequisite: '制作前置清单', periodic: '整理检查方案', content: '整理方法文档',
    project_memory: '补充项目记忆',
  };
  return actions[content.kind];
}

/** This use is a new fixed selection, never an edit of the saved experience. */
export const taskNoteExperienceFitLabels: Record<TaskNoteExperienceComparison['fit'], string> = {
  reference: '可沿用步骤', adapt: '需调整后参考', not_applicable: '当前不适用', unknown: '依据不足',
};

export function taskNoteExperienceConditionText(content: TaskNoteExperienceContent, condition: TaskNoteExperienceCondition): string {
  return (condition.field === 'requirements' ? content.recommendation.requirements : content[condition.field])[condition.index];
}

export function taskNoteExperienceConditionLabel(condition: TaskNoteExperienceCondition): string {
  if (condition.state === 'unknown') return '还缺依据';
  const compatible = condition.state === (condition.field === 'not_applicable_when' ? 'unmet' : 'met');
  return compatible ? '条件相符' : '需要调整';
}

export function captureTaskNoteExperienceUse(material: TaskNoteMaterial, purpose: 'reference' | 'make', comparison?: { runId: string; candidate: TaskNoteExperienceComparison }): Extract<TaskNoteMaterial, { kind: 'experience' }> & { use: NonNullable<Extract<TaskNoteMaterial, { kind: 'experience' }>['use']> } {
  if (material.kind !== 'experience' || !material.experience.content) throw new Error('这份材料尚未提炼为具体经验，请先核对内容。');
  const experience = structuredClone(material.experience);
  const content = experience.content!;
  experience.selection_id = crypto.randomUUID();
  let text = purpose === 'reference'
    ? `参考「${content.title}」的具体做法。先对照当前任务的目标、适用条件与不适用情况，只采用相关步骤；不要把原任务的结果当作本次验证。`
    : `基于「${content.title}」${taskNoteExperienceMakeLabel(content)}（推荐：${taskNoteExperienceCarriers[content.recommendation.carrier]}）。先核对条件、位置、时机、前提与验证，保留未解问题；只准备和核验，不直接安装、启用规则／钩子或创建定时任务。`;
  if (comparison) {
    if (experience.context.kind !== 'collection' || experience.context.artifact_id !== comparison.candidate.artifact_id) throw new Error('适用判断不属于这张经验，请重新核对。');
    const candidate = comparison.candidate;
    text += `\n\n本次核对建议（不是执行或验证结果）：${taskNoteExperienceFitLabels[candidate.fit]}。`;
    if (candidate.reason) text += `\n关联理由：${candidate.reason.text}`;
    if (candidate.step) text += `\n拟采用步骤：${candidate.step}`;
    text += `\n条件对照：\n${candidate.conditions.map(condition => `- ${taskNoteExperienceConditionLabel(condition)}：${taskNoteExperienceConditionText(content, condition)}${condition.suggestion ? `；${condition.suggestion}` : ''}`).join('\n')}`;
    if (text.length > 2000) throw new Error('本次条件对照过长，请先缩小经验内容或不带核对建议参考；未截断条件。');
  }
  const refs = comparison ? [comparison.candidate.reason, ...comparison.candidate.conditions.map(item => item.target)].flatMap(item => item?.sources ?? []) : [];
  const sources = [...new Map(refs.map(ref => [JSON.stringify(ref), structuredClone(ref)])).values()];
  const captured = { kind: 'experience' as const, experience, use: { purpose, text, ...(comparison ? { target_run_id: comparison.runId, sources } : {}) } };
  checkTaskNoteMaterialSize([captured]);
  return captured;
}

/** Choosing a different task invalidates only its fit suggestion, never the fixed lesson. */
export function taskNoteExperienceForTarget(material: TaskNoteMaterial, targetRunId: string | null): TaskNoteMaterial {
  if (material.kind !== 'experience' || !material.use?.target_run_id || material.use.target_run_id === targetRunId) return material;
  return captureTaskNoteExperienceUse(material, material.use.purpose);
}
/** Same projection as the Python boundary: card edits cannot leave a stale text copy. */
export function taskNoteExperienceText(content: TaskNoteExperienceContent): string {
  const bullets = (items: string[]) => items.map(item => `- ${item}`).join('\n');
  const parts = [`## ${content.title}`, `${taskNoteExperienceKinds[content.kind]} · 素材草稿，适用性待核对`,
    `### 什么时候用\n${content.when_to_use}\n\n${content.scenario}`, `### 具体内容\n${content.body}`, `### 适用条件\n${bullets(content.applicable_when)}`];
  for (const [label, items] of [['不适用', content.not_applicable_when], ['不要重复的路径', content.failed_paths]] as const) if (items.length) parts.push(`### ${label}\n${bullets(items)}`);
  const recommendation = content.recommendation;
  parts.push(`### 推荐用法\n${taskNoteExperienceCarriers[recommendation.carrier]}：${recommendation.reason}`);
  if (recommendation.location) parts.push(`补充位置：${recommendation.location}`);
  if (recommendation.trigger) parts.push(`使用时机：${recommendation.trigger}`);
  if (recommendation.requirements.length) parts.push(`制作前提：\n${bullets(recommendation.requirements)}`);
  parts.push(`怎样核对：\n${bullets(recommendation.verification)}`);
  parts.push(`### 结果与边界\n${content.result?.text ?? '未记录同范围结果，不能当作已验证方法。'}`);
  if (content.unknowns.length) parts.push(bullets(content.unknowns));
  parts.push('保存的是可加工素材；不是规则生效、工具已安装或经验已有效。');
  return parts.join('\n\n');
}

/** Compare record metadata only; never replace a captured selection or certify its evidence. */
export function taskNoteMaterialSourceStatus(material: TaskNoteMaterial, document: TaskNotesDocument | null): string {
  const source = material.kind === 'task_note_selection' ? material.selection.source : material.experience.context;
  if (source.kind === 'collection') return '藏品来源核对尚未接入；固定摘录仍可使用。';
  if (source.kind === 'trace') return '轨迹来源须按具体引用核对，不以任务记录是否存在判断；固定摘录仍保留。';
  if (!document) return '来源记录已不存在，固定摘录仍保留。';
  if (document.id !== source.document_id || document.run_id !== source.run_id) return '来源记录已被替换，不能作为原记录定位；固定摘录仍保留。';
  if (material.kind === 'task_note_selection') {
    const revisions = new Map(document.entries.map(entry => [entry.id, entry.updated_revision]));
    if (material.selection.entries.some(entry => !revisions.has(entry.id))) return '所选事项已缺失，固定摘录仍保留。';
    if (material.selection.entries.some(entry => revisions.get(entry.id) !== entry.updated_revision)) return '所选事项已变化，仍使用选材时的固定内容。';
    return '来源记录仍在，所选事项修订一致；未核验原始消息、工具输出或结果。';
  }
  return `来源记录仍在${document.revision === source.revision ? '' : '，修订已变化'}；经验摘录未替换，未核验原始证据。`;
}

/** UI preflight follows the existing backend body-field/Unicode limits. */
export function checkTaskNoteMaterialSize(materials: readonly TaskNoteMaterial[]): void {
  const canonical = (value: TaskNoteMaterial) => JSON.stringify(value, (_key, child) => child && typeof child === 'object' && !Array.isArray(child) ? Object.fromEntries(Object.entries(child).sort(([a], [b]) => a.localeCompare(b))) : child);
  const fields = new Set(['title', 'text', 'excerpt', 'result', 'failure_reason']);
  const size = (value: unknown): number => {
    if (Array.isArray(value)) return value.reduce((sum, child) => sum + size(child), 0);
    if (!value || typeof value !== 'object') return 0;
    return Object.entries(value).reduce((sum, [key, child]) => sum + (fields.has(key) && typeof child === 'string' ? Array.from(child).length : size(child)), 0);
  };
  const unique = new Map<string, TaskNoteMaterial>();
  for (const material of materials) {
    const id = taskNoteMaterialId(material);
    const prior = unique.get(id);
    if (prior && canonical(prior) !== canonical(material)) throw new Error('同一选材 ID 的内容冲突，请重新选择。');
    unique.set(id, material);
  }
  const values = [...unique.values()];
  const count = values.reduce((sum, value) => sum + (value.kind === 'task_note_selection' ? value.selection.entries.length : 1), 0);
  if (count > 50 || size(values) > 40000) throw new Error('选材超过 50 项或 40,000 字符，请缩小选择；内容未被截断。');
}

export function captureTaskNoteSelection(document: TaskNotesDocument, selected: Record<string, number>): Extract<TaskNoteMaterial, { kind: 'task_note_selection' }> {
  const entries = document.entries.filter((entry) => entry.id in selected);
  if (!entries.length || entries.length !== Object.keys(selected).length || entries.some((entry) => selected[entry.id] !== entry.updated_revision)) {
    throw new Error('选中内容已变化，请重新核对。');
  }
  const material = { kind: 'task_note_selection', selection: {
    selection_id: crypto.randomUUID(),
    source: { kind: 'live', run_id: document.run_id, document_id: document.id, revision: document.revision },
    selected_at: new Date().toISOString(), entries: structuredClone(entries),
  } } satisfies TaskNoteMaterial;
  checkTaskNoteMaterialSize([material]);
  return material;
}

export function taskNoteMaterialAttachment(material: TaskNoteMaterial): Attachment {
  return { id: `task-record:${taskNoteMaterialId(material)}`, kind: 'task-record', name: taskNoteMaterialLabel(material), taskNoteMaterial: material };
}
