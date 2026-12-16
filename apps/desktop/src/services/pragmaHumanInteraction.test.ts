import { describe, expect, it } from 'vitest';
import { pragmaInteractionCard, pragmaInteractionResponse, pragmaInteractionReceipt } from './pragmaHumanInteraction';

const pending = { missionId: 'mission', executionId: 'execution', interactionId: 'question', interaction: {
  kind: 'question', title: '业务范围', prompt: '先核对，再执行', questions: [
    { header: '范围', question: '处理哪些文件？', kind: 'multiple_choice', options: [
      { label: '目录 A', value: 'wire-a', description: '当前目录' }, { label: '目录 B', value: 'wire-b' },
    ] },
    { header: '用途', question: '用于什么？', kind: 'text', options: [] },
  ],
} };

describe('native interaction adapted to the existing question owner', () => {
  it('omits the generated flow selection heading without rewriting authored titles, choices or saved responses', () => {
    const step = { ...pending, interactionId: 'human:review', origin: { invocationId: 'review' },
      interaction: { kind: 'question', prompt: '是否接受？', questions: [
        { header: 'Selection', question: '是否接受？', kind: 'single_choice',
          options: [{ label: '接受', value: 'accept' }, { label: '返工', value: 'revise' }] },
      ] } };
    const answer = { answers: { '是否接受？': '返工' } };
    const shown = pragmaInteractionCard(step).questions![0];
    expect(shown).toMatchObject({ header: '', question: '是否接受？', allowOther: true });
    expect(pragmaInteractionResponse(step, { answers: { q_1: { kind: 'single', optionId: 'option_2' } } })).toEqual(answer);
    expect(pragmaInteractionReceipt(step, answer).questions![0]).toEqual(shown);
    expect(pragmaInteractionCard({ ...step, interactionId: 'authored' }).questions![0].header).toBe('Selection');
    expect(pragmaInteractionCard({ ...step, origin: { invocationId: 'other' } }).questions![0].header).toBe('Selection');
    const choice = step.interaction.questions[0];
    expect(pragmaInteractionCard({ ...step, interaction: { ...step.interaction,
      questions: [{ ...choice, header: '选择复核人' }] } }).questions![0].header).toBe('选择复核人');
  });

  it('presents prepared saving scope before optional technical review without changing native decisions', () => {
    const approval = { ...pending, interaction: { kind: 'approval', title: 'Tool approval',
      prompt: 'Commit this validated DSL change-set', approveOption: 'approve',
      options: [{ label: 'approve' }, { label: 'reject' }],
      data: { toolName: 'commit_dsl_changes', input: { changeSetId: 'prepared-id' } } },
    authoringReview: { status: 'ready' as const, changeSetId: 'prepared-id', projectRevision: 2,
      changes: [{ ref: 'expert:one', action: 'updated' as const, resourceKind: 'Expert', name: '材料核查专家' },
        { ref: 'capability:read', action: 'created' as const, resourceKind: 'Capability', name: '读取材料' }],
      review: { effectivePreviewAvailable: true,
        summary: { fieldsAdded: 1, fieldsChanged: 2, fieldsRemoved: 1, errorCount: 0, warningCount: 1 },
        fieldChanges: [{ ref: 'expert:one', path: ['spec', 'instructions'], change: 'changed',
          before: { type: 'string', preview: '旧方法' }, after: { type: 'string', preview: '新方法' } }],
        omittedFields: [{ ref: 'expert:one', path: ['spec', 'tools'], effect: 'defaulted' }],
        diagnostics: [{ severity: 'warning', message: '请核对方法' }],
        truncation: { fieldChanges: { total: 4, returned: 1, omitted: 3 },
          omittedFields: { total: 1, returned: 1, omitted: 0 }, diagnostics: { total: 1, returned: 1, omitted: 0 },
          hostDependencies: { total: 1, returned: 1, omitted: 0 } } } } };
    const card = pragmaInteractionCard(approval);
    expect(card.question).toBe('确认保存专家配置');
    const question = card.questions![0];
    expect(question.header).toBe('');
    expect(question.body).toContain('更新 · 专家 · 材料核查专家');
    expect(question.body).not.toContain('prepared-id');
    expect(question.body).not.toContain('Commit this');
    expect(question.body).toContain('1 项警告');
    expect(question.disclosures?.map(item => item.title)).toContain('关联能力与模型（1）');
    const details = question.disclosures!.map(item => item.body).join('\n');
    expect(details).toContain('读取材料');
    expect(details).toContain('已显示 1 / 4 项');
    expect(details).toContain('原值');
    expect(details).toContain('旧方法');
    expect(details).toContain('新方法');
    expect(details).toContain('恢复默认');
    expect(details).toContain('prepared-id');
    expect(card.answers).toEqual({});
    const readable = pragmaInteractionCard(approval, 'original-run');
    expect(readable.questions![0].preparedDefinitions).toEqual({ runId: 'original-run',
      executionId: pending.executionId, interactionId: pending.interactionId,
      resources: approval.authoringReview.changes.map(({ ref, name }) => ({ ref, name })) });
    expect(pragmaInteractionReceipt(approval, { approved: true }, 'original-run').questions![0].preparedDefinitions)
      .toEqual(readable.questions![0].preparedDefinitions);
    for (const [optionId, approved, decision] of [['option_1', true, 'approve'], ['option_2', false, 'reject']] as const) {
      const response = pragmaInteractionResponse(approval, { answers: { q_1: { kind: 'single', optionId } } });
      expect(response).toEqual({ approved, decision });
      expect(pragmaInteractionReceipt(approval, response).questions).toEqual(card.questions);
    }
    const missing = pragmaInteractionCard({ ...approval,
      authoringReview: { status: 'unavailable' as const, message: 'Candidate missing' } });
    expect(missing.questions![0].body).toContain('无法读取本次保存内容');
    expect(missing.questions![0].disclosures!.map(item => item.body).join('\n')).toContain('Candidate missing');
    expect(missing.questions![0].options).toEqual(question.options);
    const created = pragmaInteractionCard({ ...approval, authoringReview: { ...approval.authoringReview,
      changes: approval.authoringReview.changes.map(item => ({ ...item, action: 'created' as const })) } });
    expect(created.questions![0].body).toContain('新建定义不计入字段差异');
    expect(created.questions![0].body).not.toContain('已有定义的字段');
  });
  it('keeps original member origin on questions and receipts without changing native answers', () => {
    const request = { ...pending, origin: { invocationId: 'member-b', name: '原研发专家', task: '核对材料 B' } };
    const source = { id: 'member-b', label: '原研发专家', detail: '核对材料 B' };
    expect(pragmaInteractionCard(request).source).toEqual(source);
    const response = pragmaInteractionResponse(request, { answers: {
      q_1: { kind: 'multi', optionIds: ['option_1'] }, q_2: { kind: 'other', text: '审阅' },
    } });
    expect(response).toEqual({ answers: { '处理哪些文件？': ['目录 A'], '用于什么？': '审阅' } });
    expect(pragmaInteractionReceipt(request, response).source).toEqual(source);
    expect(pragmaInteractionCard({ ...pending, origin: { invocationId: 'member-a' } }).source)
      .toEqual({ id: 'member-a', label: 'member-a' });
    expect(pragmaInteractionCard(pending).source).toBeUndefined();
  });
  it('shows native patch approval in readable Chinese while sending and replaying the exact native decision', () => {
    const patch = '*** Begin Patch\n*** Add File: .clutch/artifacts/report.md\n+报告\n+~~~\n*** End Patch';
    const approval = { ...pending, interaction: { kind: 'approval', title: 'Tool approval', prompt: '研发专家 · /project',
      approveOption: 'approve', options: [{ label: 'approve', description: 'Allow the tool call.' }, { label: 'reject', description: 'Reject the tool call.' }],
      data: { toolName: 'apply_patch', toolCallId: 'patch-1', input: { patch } } } };
    const card = pragmaInteractionCard(approval);
    expect(card.questions![0].header).toBe('确认文件修改');
    expect(card.questions![0].options.map(option => option.label)).toEqual(['批准本次修改', '拒绝本次修改']);
    expect(card.questions![0].body).toContain(patch);
    expect(card.questions![0].body).toContain('~~~~diff\n');
    expect(card.questions![0].body).not.toContain('\\n');
    expect(card.answers).toEqual({});
    for (const [optionId, approved, decision] of [['option_1', true, 'approve'], ['option_2', false, 'reject']] as const) {
      const response = pragmaInteractionResponse(approval, { answers: { q_1: { kind: 'single', optionId } } });
      expect(response).toEqual({ approved, decision });
      expect(pragmaInteractionReceipt(approval, response).answers).toEqual({ q_1: { kind: 'single', optionId } });
    }
  });
  it('shows the exact command as code without changing the one-call approval response', () => {
    const command = "printf 'first\\n'; printf '~~~~'\nprintf 'second'";
    const approval = { ...pending, interaction: { kind: 'approval', title: 'Tool approval', prompt: '交付专家 · /project',
      approveOption: 'approve', options: [{ label: 'approve' }, { label: 'reject' }],
      data: { toolName: 'run_command', toolCallId: 'command-1', input: { command } } } };
    const card = pragmaInteractionCard(approval);
    expect(card.question).toBe('确认命令执行');
    expect(card.questions![0].header).toBe('');
    expect(card.questions![0].body).toContain('交付专家 · /project');
    expect(card.questions![0].options.map(option => option.label)).toEqual(['批准本次执行', '拒绝本次执行']);
    expect(card.questions![0].body).toContain(`~~~~~bash\n${command}\n~~~~~`);
    expect(card.questions![0].body).not.toContain('toolCallId');
    expect(card.answers).toEqual({});
    expect(card.questions![0].allowOther).toBe(false);
    for (const [optionId, approved, decision] of [['option_1', true, 'approve'], ['option_2', false, 'reject']] as const) {
      const response = pragmaInteractionResponse(approval, { answers: { q_1: { kind: 'single', optionId } } });
      expect(response).toEqual({ approved, decision });
      expect(pragmaInteractionReceipt(approval, response).questions).toEqual(card.questions);
    }
  });
  it('keeps native question order, body, stable identity and mandatory response', () => {
    const card = pragmaInteractionCard(pending);
    expect(card).toMatchObject({ status: 'pending', allowSkip: false, questionId: expect.any(String) });
    expect(card.questions).toHaveLength(2);
    expect(card.questions![0]).toMatchObject({ question: '处理哪些文件？', multiSelect: true, body: '先核对，再执行' });
    expect(card.questions![1]).toMatchObject({ options: [], allowOther: true });
    expect(pragmaInteractionCard({ ...pending, interaction: { ...pending.interaction } }).questionId).toBe(card.questionId);
    expect(pragmaInteractionCard({ ...pending, executionId: 'new' }).questionId).not.toBe(card.questionId);
  });

  it('uses original question text keys and labels, not optional wire values or UI option IDs', () => {
    expect(pragmaInteractionResponse(pending, { answers: {
      q_1: { kind: 'multiWithOther', optionIds: ['option_2', 'option_1'], otherText: '目录 C' },
      q_2: { kind: 'other', text: '审阅版本' },
    } })).toEqual({ answers: { '处理哪些文件？': ['目录 B', '目录 A', '目录 C'], '用于什么？': '审阅版本' } });
  });

  it('does not turn skipped, stale options, missing or wrong-kind answers into successful responses', () => {
    for (const answer of [{ kind: 'skipped' }, { kind: 'single', optionId: 'no-such-option' },
      { kind: 'other', text: '' }]) {
      expect(() => pragmaInteractionResponse(pending, { answers: { q_1: answer as never } })).toThrow();
    }
  });

  it('maps only the explicit approval option to a one-time tool approval, never a session grant', () => {
    const approval = { ...pending, interaction: { kind: 'approval', title: '允许工具操作？', approveOption: '允许本次',
      options: [{ label: '拒绝', value: 'deny' }, { label: '允许本次', value: 'allow' }], data: { toolName: 'edit' } } };
    const card = pragmaInteractionCard(approval);
    expect(card.answers).toEqual({}); // No recommendation-derived approval selection.
    expect(card.questions![0].allowOther).toBe(false);
    expect(card.questions![0].body).toContain('edit');
    expect(pragmaInteractionResponse(approval, { answers: { q_1: { kind: 'single', optionId: 'option_2' } } }))
      .toEqual({ approved: true, decision: '允许本次' });
    expect(pragmaInteractionResponse(approval, { answers: { q_1: { kind: 'single', optionId: 'option_1' } } }))
      .toEqual({ approved: false, decision: '拒绝' });
  });

  it('keeps review/manual free-text as original notes and no approve/complete inference', () => {
    for (const kind of ['review_gate', 'manual_intervention']) {
      const request = { ...pending, interaction: { kind, title: '下一步', prompt: '请核查产物' } };
      expect(pragmaInteractionResponse(request, { answers: { q_1: { kind: 'other', text: '修改第二段后再审阅' } } }))
        .toEqual({ notes: '修改第二段后再审阅' });
    }
  });

  it('offers an explicit binary approval when native request has no options, without a preselected grant', () => {
    const approval = { ...pending, interaction: { kind: 'approval', title: '确认本次操作', options: [] } };
    expect(pragmaInteractionCard(approval).questions![0].options.map(option => option.label)).toEqual(['批准本次操作', '拒绝本次操作']);
    expect(() => pragmaInteractionResponse(approval, { answers: {} })).toThrow();
    expect(pragmaInteractionResponse(approval, { answers: { q_1: { kind: 'single', optionId: 'option_2' } } }))
      .toEqual({ approved: false, decision: '拒绝本次操作' });
  });

  it('adapts only an original confirmed answer into the same question receipt and preserves custom text', () => {
    const response = { answers: { '处理哪些文件？': ['目录 B', '目录 C'], '用于什么？': '审阅版本' } };
    expect(pragmaInteractionReceipt(pending, response)).toMatchObject({ status: 'answered',
      questionId: pragmaInteractionCard(pending).questionId,
      answers: { q_1: { kind: 'multiWithOther', optionIds: ['option_2'], otherText: '目录 C' }, q_2: { kind: 'other', text: '审阅版本' } } });
    const approval = { ...pending, interaction: { kind: 'approval', title: '原操作' } };
    expect(pragmaInteractionReceipt(approval, { approved: false })).toMatchObject({ status: 'answered',
      answers: { q_1: { kind: 'single', optionId: 'option_2' } } });
  });
});
