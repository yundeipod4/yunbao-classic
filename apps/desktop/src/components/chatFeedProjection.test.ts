import { describe, expect, it, vi } from 'vitest';

import type {
  ChatMessage,
  ClutchState,
  QuestionCard,
  YunbaoCanonicalRunBlockKind,
  YunbaoOrderedBlock,
  YunbaoRunSnapshot,
} from '../types';
import { adaptClutchStateToYunbaoRunSnapshot } from '../services/yunbaoRuntimeAdapter';
import { normalizeClutchStatePatch } from '../services/clutchStateUtils';
import { messagePathEvidenceByTurn, projectChatFeedState, createChatFeedProjector, prepareQueuedPromptComposerEdit, prepareTimelineMessageComposerEdit, restoreQueuedPromptSourceText } from './chatFeedProjection';
import { formatComposerNoteContexts } from '../services/noteComposerContext';
import { formatComposerMessageQuotes } from '../services/composerTransfer';
import { formatComposerAnnotations, type AnnotationRecord } from '../services/annotationApi';
import { formatScratchDiscussionForMain } from '../services/scratchDiscussionApi';
import { projectConversationPromptEnvelope } from '../services/conversationPromptEnvelope';
import { buildCurrentConversationContext } from '../services/currentConversationContext';
import { routeCanonicalBlockToG2 } from './chat/canonicalBlockRoute';
import * as toolRegistry from './toolRenderers/toolRegistry';
import * as chatMediaContent from '../services/chatMediaContent';
import { createPragmaRuntimeObservation } from '../services/pragmaRuntimeObservation';
import { reduceYunbaoRunSnapshot } from '../services/yunbaoRunSnapshotReducer';
import type { PragmaMissionRead } from '../services/pragmaRuntimeDecoder';
import { resolveMessagePath } from '../services/workspacePathLinks';

function runtimeState(overrides: Partial<ClutchState> = {}): ClutchState {
  return {
    run_id: 'run-projection',
    workflow_id: '',
    current_instruction: '',
    active_node_id: '',
    active_agent: '云宝助手',
    status: 'idle',
    messages: [],
    terminal_logs: [],
    changed_files: [],
    ...overrides,
  };
}

function canonicalPresentationOnly(snapshot: YunbaoRunSnapshot): YunbaoRunSnapshot {
  return snapshot;
}

it('links ordinary Skill citations to prior saved results without adopting future reads or live files', () => {
  const make = (status: 'completed' | 'failed' = 'completed', retained: 'complete' | 'withheld' = 'complete') =>
    projectChatFeedState(adaptClutchStateToYunbaoRunSnapshot(runtimeState(normalizeClutchStatePatch({messages: [
      { id: 'before', agent: 'Assistant', turnId: 'before', text: '先前回答 workflows.md' },
      { id: 'read', agent: 'Assistant', turnId: 'read', text: '', toolSteps: [{ id: 'call', kind: 'read', tool: 'clutch-tools__read_skill', status,
        title: 'read method', arguments: { key: 'exact/research' },
        skillRead: { key: 'exact/research', path: '/package/references/workflows.md', readAt: '2026-11-10', declaredVersion: null, bodyCharacters: 50, source: 'registered_skill_file' },
        result: { status: retained, characters: 50, retainedCharacters: retained === 'withheld' ? 0 : 50, turnId: 'read' } }],
        contentBlocks: [{id:'read-block',seq:0,kind:'tool',lifecycle:'sealed',toolStepId:'call'}] },
      { id: 'later', agent: 'Assistant', turnId: 'later', text: '见 workflows.md' },
    ]}))));
  const projection = make();
  const evidence = messagePathEvidenceByTurn(projection);
  const forMessage = (id: string) => evidence.get(projection.canonicalTurns.find(turn => turn.messageIds.includes(id))!.turnId) ?? [];
  expect(resolveMessagePath('workflows.md', '/work', forMessage('before')).kind).toBe('cwd-assumed');
  expect(resolveMessagePath('workflows.md', '/work', forMessage('later'))).toEqual({ kind:'skill-result', path:'/package/references/workflows.md',
    target:{turnId:'read',toolId:'call',key:'exact/research',truncated:false} });
  for (const invalid of [make('failed'), make('completed', 'withheld')]) {
    expect([...messagePathEvidenceByTurn(invalid).values()].flat().some(item => item.skillResult)).toBe(false);
  }
});

it('uses the saved research read for a later citation, without inventing a new read or mixing same-named logs', () => {
  const reading = (id: string, dir: string) => {
    const tools = [
      {id:'method-'+id,kind:'read',tool:'read_skill',status:'completed',title:'method',
        skillRead:{key:'yunbao-builtin/ctyun-research',path:'/pkg/SKILL.md',readAt:'2026-11-25',declaredVersion:null,bodyCharacters:3,source:'registered_skill_file'}},
      {id:'file-'+id,kind:'read',tool:'read_file',status:'completed',title:'read',arguments:{path:'/work/'+dir+'/compatibility.log'},
        result:{status:'complete',characters:5,retainedCharacters:5,turnId:id}},
    ];
    return {id,agent:'Assistant',turnId:id,text:'读出材料',toolSteps:tools,contentBlocks:tools.map((step,seq) =>
      ({id:'block-'+step.id,seq,kind:'tool',lifecycle:'sealed',toolStepId:step.id}))};
  };
  const cite = (id: string) => ({id,agent:'Assistant',turnId:id,text:'依据 compatibility.log'});
  const projection = projectChatFeedState(adaptClutchStateToYunbaoRunSnapshot(runtimeState(normalizeClutchStatePatch({
    messages:[cite('before'),reading('one','A'),cite('after'),reading('two','B'),cite('both')],
  }))));
  const evidence = messagePathEvidenceByTurn(projection);
  const at = (id: string) => evidence.get(projection.canonicalTurns.find(turn => turn.messageIds.includes(id))!.turnId)!;
  const resolve = (id: string, path = 'compatibility.log') => resolveMessagePath(path, '/work', at(id));
  expect(resolve('before').kind).toBe('cwd-assumed');
  expect(resolve('after')).toEqual({kind:'saved-result',path:'/work/A/compatibility.log',
    target:{turnId:'one',toolId:'file-one',truncated:false}});
  expect(at('after').some(item => item.receipt)).toBe(false);
  expect(resolve('both').kind).toBe('ambiguous');
  expect(resolve('both','B/compatibility.log')).toMatchObject({kind:'saved-result',target:{turnId:'two'}});
});

it('exposes exact saved file and command results only for the research execution that read the method', () => {
  const tools = [
    {id:'method',kind:'read',tool:'read_skill',status:'completed',title:'method',
      skillRead:{key:'yunbao-builtin/ctyun-research',path:'/pkg/SKILL.md',readAt:'2026-11-25',declaredVersion:null,bodyCharacters:3,source:'registered_skill_file'}},
    {id:'file',kind:'read',tool:'read_file',status:'completed',title:'read',arguments:{path:'logs/bench.md'},
      result:{status:'truncated',characters:5,retainedCharacters:3,turnId:'query'}},
    {id:'catalog',kind:'command',tool:'run_command',status:'completed',title:'query',arguments:{command:'cli-kyzs ide flavors --table'},
      detail:'exit_code=0\n库存信息：目录未提供库存台数，当前能开几台未知。\n结果',
      result:{status:'complete',characters:4,retainedCharacters:4,turnId:'query'}},
  ];
  const make = (steps: ReadonlyArray<{id: string} & Record<string, unknown>> = tools) => projectChatFeedState(adaptClutchStateToYunbaoRunSnapshot(runtimeState(normalizeClutchStatePatch({messages: [
    {id:'query',agent:'Assistant',turnId:'query',text:'选型结果',toolSteps:steps,contentBlocks:steps.map((step,seq) =>
      ({id:'block-'+step.id,seq,kind:'tool',lifecycle:'sealed',toolStepId:step.id}))},
    {id:'later',agent:'Assistant',turnId:'another-execution',text:'另一个问题'},
  ]}))));
  const resultFacts = (projection: ReturnType<typeof make>) => [...messagePathEvidenceByTurn(projection).values()].flat().filter(item => item.receipt);
  expect(resultFacts(make())).toEqual([
    {path:'bench.md',toolId:'file',receipt:{turnId:'query',toolId:'file',truncated:true}},
    {path:'规格目录',toolId:'catalog',sourceNote:'目录未提供库存台数，当前能开几台未知。',receipt:{turnId:'query',toolId:'catalog',truncated:false}},
  ]);
  expect(resultFacts(make(tools.slice(1)))).toEqual([]);
  const protectedRead = {id:'method', kind:'read', tool:'read_skill', status:'completed', title:'read_skill',
    result:{status:'withheld',turnId:'query',characters:0,retainedCharacters:0}};
  const packagedQuery = {...tools[2],tool:'run_terminal_cmd',
    arguments:{command:'bash "/package root/ctyun-research/cli-kyzs/cli-kyzs" ide flavors --all-regions --table'}};
  expect(resultFacts(make([protectedRead, tools[1], packagedQuery])).map(fact => fact.receipt?.toolId)).toEqual(['catalog']);
  expect(resultFacts(make([protectedRead, {...packagedQuery, result:{...packagedQuery.result!,status:'withheld'}}]))).toEqual([]);
  expect(resultFacts(make([protectedRead, {...packagedQuery, result:{...packagedQuery.result!,turnId:'other'}}]))).toEqual([]);
  expect(resultFacts(make([protectedRead, {...packagedQuery, arguments:{command:packagedQuery.arguments.command + ' --help'}}]))).toEqual([]);
  expect(resultFacts(make([tools[0],{...tools[1],status:'failed'},{...tools[2],result:{...tools[2].result!,status:'withheld'}}]))).toEqual([]);
  expect(resultFacts({...make(),runId:'other-run'})).toEqual([]);
});

it('scopes file evidence to execution identity across display segments and replaces failed receipts', () => {
  const tool = (id: string, path: string, status: 'running' | 'completed' | 'failed' = 'completed', runId = 'owned'): YunbaoOrderedBlock => ({
    runId, blockId:id, messageId:'message', turnId:'segment', seq:0, ordinal:0, lifecycle:'sealed', source:'canonical',
    kind:'tool', payload:{id,kind:'read',tool:'read',status,title:'title is not evidence',arguments:{path}},
  });
  const turn = (turnId: string, sourceTurnId: string | undefined, blocks: YunbaoOrderedBlock[]): YunbaoRunSnapshot['turns'][number] => ({
    turnId,sourceTurnId,blocks,ordinal:0,origin:'assistant',messageIds:[],
  });
  const canonicalTurns = [turn('before','execution',[tool('old','/work/a.md'),tool('replaced','/work/replaced.md')]),
    turn('after','execution',[tool('new','/work/b.md'),tool('foreign','/wrong.md','completed','another-run')]),
    turn('other','other-execution',[tool('else','/else/a.md')]),
    turn('legacy-a',undefined,[tool('legacy','/legacy/a.md')]), turn('legacy-b',undefined,[])];
  const activeTurn = {...turn('after','execution',[tool('replaced','/work/replaced.md','failed'),tool('relative','guess/a.md')]),sourceTurnId:'execution',sourceRevision:1};
  const evidence = messagePathEvidenceByTurn({runId:'owned',canonicalTurns,activeTurn});
  expect(evidence.get('before')).toEqual([{toolId:'old',path:'/work/a.md'},{toolId:'new',path:'/work/b.md'}]);
  expect(evidence.get('after')).toEqual(evidence.get('before'));
  expect(evidence.get('other')).toEqual([{toolId:'else',path:'/else/a.md'}]);
  expect(evidence.get('legacy-b')).toEqual([]);
});

it('shares exact-input parsing within one projection without retaining stale content across snapshots', () => {
  const text = 'A unique assistant body with [image: data:image/png;base64,YQ==] retained media';
  const make = (body: string) => adaptClutchStateToYunbaoRunSnapshot(runtimeState({messages: [
    {id: 'parse-user', agent: 'User', text: 'Synthetic question'},
    {id: 'parse-answer', agent: 'Assistant', text: body},
  ]}));
  const parse = vi.spyOn(chatMediaContent, 'parseChatContent');
  try {
    const first = projectChatFeedState(make(text));
    expect(parse.mock.calls.filter(([source]) => source === text)).toHaveLength(1);
    expect(first.messagePresentationById['parse-answer'].content.parsed.images).toHaveLength(1);
    expect(first.conversationTextByMessageId['parse-answer']).toBe(first.messagePresentationById['parse-answer'].content.copyText);
    parse.mockClear();
    const second = projectChatFeedState(make(text.replace('unique', 'edited')));
    expect(second.messagePresentationById['parse-answer'].content.displayText).toContain('edited');
    expect(parse.mock.calls.filter(([source]) => source === text)).toHaveLength(0);
    expect(parse.mock.calls.filter(([source]) => source === text.replace('unique', 'edited'))).toHaveLength(1);
  } finally { parse.mockRestore(); }
});

it('projects saved web calls through the real canonical turn without assistant-claim inference', () => {
  const snapshot = adaptClutchStateToYunbaoRunSnapshot(runtimeState({
    messages:[{id:'web-message',agent:'Assistant',turnId:'web-turn',text:'已验证全部网站',
      toolSteps:[{id:'web-call',kind:'fetch',tool:'web_fetch',status:'completed',title:'Fetch',
        arguments:{url:'https://example.com'},result:{status:'complete',characters:100,retainedCharacters:100}}],
      contentBlocks:[{id:'web-block',seq:0,kind:'tool',lifecycle:'sealed',toolStepId:'web-call'}],
    }],
  }));
  const projected = projectChatFeedState(snapshot);
  const calls = Object.values(projected.webSourceCallsByTurnId).flat();
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({id:'web-call',kind:'fetch',url:'https://example.com/'});
  expect(calls[0]).not.toHaveProperty('verified');
});

describe('canonical projectChatFeedState route table', () => {
  it('keeps mixed attachments in selected order, including repeated image bytes when editing', () => {
    const source = `.clutch/attachments/documents/${'f'.repeat(32)}/方案%5B终%5D.md`;
    const text = `[file: ${source}]\n[image: data:image/png;base64,YQ==]\n[file: old.md]\n[image: data:image/png;base64,YQ==]\nquestion`;
    const edit = prepareTimelineMessageComposerEdit({ messageId: 'mixed', transportText: text });
    expect(edit.text).toBe('question');
    expect(edit.attachments.map(att => att.kind)).toEqual(['file', 'image', 'file', 'image']);
    expect(edit.attachments[0]).toMatchObject({ name: '方案[终].md', path: source });
  });

  it.each(['image: data:image/png;base64,YQ==', 'video: https://example.test/a.mp4'])(
    'replaces the projected edit tail once with internal %s and blank lines', marker => {
      const parts = [
        { client_message_id: 'first', text: `Before\n[${marker}]\n\n  After` },
        { client_message_id: 'second', text: 'Second question' },
      ];
      const edit = prepareTimelineMessageComposerEdit({ messageId: 'combined',
        transportText: parts.map(part => part.text).join('\n\n'), sourcePrompts: parts });
      expect(restoreQueuedPromptSourceText(edit.sourceItem, 'Edited')).toBe('Edited');
    });
  it.each([2, 3])('preserves %s fixed inputs across submission, consumption, cold read and edit', count => {
    const note = (index: number) => formatComposerNoteContexts([{
      id: `n${index}`, name: 'same.md', path: '/tmp/same.md',
      content: `FIXED ${index} [file: /tmp/example-inside-note] [image: data:image/png;base64,EXAMPLE]`,
    }], `[file: /tmp/real-${index}.pdf]\n[image: data:image/png;base64,IMAGE${index}]\nQuestion ${index}`);
    const parts = Array.from({ length: count }, (_, index) => ({
      client_message_id: `u${index}`,
      text: index === 0 ? formatScratchDiscussionForMain({ anchor: 'anchor', focus: 'focus', conclusion: 'fixed conclusion' },
        formatComposerAnnotations([{
          id: 'comment', workspace: '/tmp', source_type: 'message', run_id: 'source', message_id: 'source',
          note_path: '', quote: 'fixed quote', range_start: 0, range_end: 5, comment: 'fixed comment',
          status: 'open', created_at: '', updated_at: '',
        } as AnnotationRecord], formatComposerMessageQuotes([{
          sourceRunId: 'source', sourceTitle: 'Source', text: 'fixed cross-chat quote',
        }], note(index)))) : note(index),
    }));
    const text = parts.map(part => part.text).join('\n\n');
    const state = runtimeState({ pending_chat_queue: [{
      client_message_id: 'merged', text, source_prompts: parts, submitted_at: 123,
    }] });
    const submitted = projectChatFeedState(adaptClutchStateToYunbaoRunSnapshot(state)).submittedPrompts[0];
    expect(submitted.text).toBe(parts.map((_, i) => `Question ${i}`).join('\n\n'));
    expect(submitted.attachments).toHaveLength(count * 2);
    state.messages = [{ id: 'merged', agent: 'User', text, source_prompts: parts }];
    state.pending_chat_queue = [];
    const cold = projectChatFeedState(adaptClutchStateToYunbaoRunSnapshot(JSON.parse(JSON.stringify(state))));
    expect(cold.conversationTextByMessageId.merged).not.toContain('FIXED');
    expect(cold.conversationTextByMessageId.merged).not.toContain('【云宝笔记材料】');
    expect(cold.messagePresentationById.merged.content.promptContexts).toContainEqual(
      expect.objectContaining({ id: 'notes', label: `${count} 份笔记材料` }));
    const context = buildCurrentConversationContext({ runId: 'run', scope: 'task', sessionTitle: 'Test',
      messages: cold.messageEnvelopes, conversationTextByMessageId: cold.conversationTextByMessageId,
      contextUsed: 0, contextWindow: 10000, engineLabel: 'Test' });
    expect(context.messages[0].text).not.toContain('FIXED');
    expect(context.messages[0].explicitContexts).toContainEqual({ kind: 'note_snapshot', label: `${count} 份笔记材料` });
    for (const edit of [prepareQueuedPromptComposerEdit(submitted), prepareTimelineMessageComposerEdit(cold.messageEnvelopes[0])]) {
      expect(edit.attachments).toHaveLength(count * 2);
      const resent = restoreQueuedPromptSourceText(edit.sourceItem, 'Edited question');
      const projected = projectConversationPromptEnvelope(resent);
      expect(projected.visibleText).toBe('Edited question');
      expect(projected.noteCount).toBe(count);
      expect(projected.messageQuoteCount).toBe(1);
      expect(projected.annotationCount).toBe(1);
      expect(projected.scratchCount).toBe(1);
      parts.forEach((_, i) => expect(resent.split(`FIXED ${i}`)).toHaveLength(2));
      expect(resent).toContain('[file: /tmp/example-inside-note]');
      expect(resent).toContain('[image: data:image/png;base64,EXAMPLE]');
      expect(resent).not.toContain('/tmp/real-');
    }
  });
  it('preserves a real consumed steer receipt across reload without inferring one for normal users', () => {
    const state = runtimeState({ messages: [
      { id: 'normal', agent: 'User', text: '普通消息' },
      { id: 'steer', agent: 'User', text: '补充', metadata: { steer: { turnId: 'original-turn' } } },
    ] });
    const project = () => projectChatFeedState(adaptClutchStateToYunbaoRunSnapshot(JSON.parse(JSON.stringify(state))));
    expect(project().messageEnvelopes[1].steerTurnId).toBe('original-turn');
    expect(project().messageEnvelopes[0].steerTurnId).toBeUndefined();
    expect(project().steerReceiptsByMessageId).toEqual({ steer: { turnId: 'original-turn', responseStarted: false } });
    expect(project().messageEnvelopes).toEqual(project().messageEnvelopes);
  });
  it('retains the same consumption round when paging back to the full transcript', () => {
    const state = runtimeState({ messages: [
      { id: 'a1', agent: 'Assistant', text: '第一轮', turnId: 'original-1' },
      { id: 'a2', agent: 'Assistant', text: '第二轮', turnId: 'segment', executionTurnId: 'original-2' },
      { id: 'steer', agent: 'User', text: '补充', metadata: { steer: { turnId: 'original-2' } } },
    ] });
    const full = adaptClutchStateToYunbaoRunSnapshot(state);
    const paged = { ...full, turns: full.turns.slice(1), messagePageStart: 1,
      messagePageExecutions: { count: 2, ordinals: { 'original-2': 2 } } };
    expect(projectChatFeedState(paged).steerReceiptsByMessageId.steer.executionNumber).toBe(2);
    expect(projectChatFeedState(full).steerReceiptsByMessageId.steer.executionNumber).toBe(2);
  });
  it.each(['narration', 'thinking', 'tool'] as const)('associates consumed steering with subsequent %s in its actual execution', kind => {
    const state = runtimeState({ messages: [
      { id:'before', agent:'Assistant', text:'Earlier output', turnId:'segment-before', executionTurnId:'execution' },
      { id:'steer', agent:'User', text:'补充', metadata:{steer:{turnId:'execution'}} },
    ] });
    const project = () => projectChatFeedState(adaptClutchStateToYunbaoRunSnapshot(JSON.parse(JSON.stringify(state))));
    expect(project().steerReceiptsByMessageId.steer.responseStarted).toBe(false);
    state.messages.push({ id:'after', agent:'Assistant', turnId:'segment-after', executionTurnId:'execution', text:'',
      contentBlocks:[kind === 'tool' ? {id:'tool-block',kind:'tool',toolStepId:'read'} : {id:'text-block',kind,text:'Response'}],
      ...(kind === 'tool' ? {toolSteps:[{id:'read',tool:'Read',kind:'read',status:'running',title:'Read'}]} : {}),
    });
    expect(project().steerReceiptsByMessageId.steer.responseStarted).toBe(true);
    state.messages[2].executionTurnId = 'unrelated';
    expect(project().steerReceiptsByMessageId.steer.responseStarted).toBe(false);
  });
  it('never attributes an empty response, failure, or next user execution to an earlier supplement', () => {
    const state = runtimeState({ status:'failed', messages:[
      {id:'steer',agent:'User',text:'补充',metadata:{steer:{turnId:'execution'}}},
      {id:'notice', agent:'Assistant', text:'', turnId:'execution', contentBlocks:[{id:'notice',kind:'notification',
        items:[{ id:'background-done', type:'task.completed', sourceKind:'task', sourceId:'unrelated-job', title:'Done',
          severity:'info', raw:'', status:'completed' }]}]},
      {id:'empty',agent:'Assistant',text:'',turnId:'execution'},
      {id:'error',agent:'Assistant',text:'',turnId:'execution',contentBlocks:[{id:'err',kind:'error',payload:{message:'Network failure'}}]},
    ] });
    const project = () => projectChatFeedState(adaptClutchStateToYunbaoRunSnapshot(state));
    expect(project().steerReceiptsByMessageId.steer.responseStarted).toBe(false);
    state.messages.push({id:'normal',agent:'User',text:'New request'}, {id:'next',agent:'Assistant',text:'Next response',turnId:'execution'});
    expect(project().steerReceiptsByMessageId.steer.responseStarted).toBe(false);
  });
  it('uses the complete displayed assistant turn for actions without altering source-message text', () => {
    const projection = projectChatFeedState(adaptClutchStateToYunbaoRunSnapshot(runtimeState({ messages: [
      { id: 'user', agent: 'User', text: 'Analyse then answer' },
      { id: 'narration', turnId: 'shared-turn', agent: 'Assistant', text: 'I will inspect.',
        contentBlocks: [{ id: 'narration-block', seq: 0, kind: 'narration', text: 'I will inspect.', lifecycle: 'sealed' }] },
      { id: 'answer', turnId: 'shared-turn', agent: 'Assistant', text: 'FINAL ANSWER: 42.',
        contentBlocks: [{ id: 'answer-block', seq: 1, kind: 'answer', text: 'FINAL ANSWER: 42.', lifecycle: 'sealed' }] },
    ] })));
    expect(projection.displayActionsByMessageId.narration).toEqual({ text: 'I will inspect.\n\nFINAL ANSWER: 42.', forkMessageId: 'answer', ownerMessageId: 'narration' });
    expect(projection.displayActionsByMessageId.answer).toEqual(projection.displayActionsByMessageId.narration);
    expect(projection.conversationTextByMessageId.narration).toBe('I will inspect.');
  });
  it.each([false, true])('includes visible errors in shared turn actions (legacy: %s)', legacy => {
    const projection = projectChatFeedState(adaptClutchStateToYunbaoRunSnapshot(runtimeState({ messages: [
      { id: 'narration', turnId: 'shared-turn', agent: 'Assistant', text: 'Inspecting.',
        contentBlocks: [{ id: 'narration-block', seq: 0, kind: 'narration', text: 'Inspecting.', lifecycle: 'sealed' }] },
      { id: 'failed', turnId: 'shared-turn', agent: 'Assistant', text: 'Tool failure', status: 'FAILED',
        ...(!legacy ? { contentBlocks: [{ id: 'failure-block', seq: 1, kind: 'error' as const, payload: {message: 'Tool failure'}, lifecycle: 'failed' as const }] } : {}) },
    ] })));
    expect(projection.displayActionsByMessageId.narration.text).toContain('Inspecting.');
    expect(projection.displayActionsByMessageId.narration.text).toContain('Tool failure');
    expect(projection.displayActionsByMessageId.narration.text.match(/Tool failure/g)).toHaveLength(1);
    expect(projection.displayActionsByMessageId.failed).toEqual(projection.displayActionsByMessageId.narration);
  });
  it.each(['running', 'awaiting_human'] as const)('uses the same merged sealed and live text for display actions (%s)', status => {
    const projection = projectChatFeedState(adaptClutchStateToYunbaoRunSnapshot(runtimeState({
      status, messages: [
        { id: 'user', agent: 'User', text: 'Inspect' },
        { id: 'narration', turnId: 'shared-turn', agent: 'Assistant', text: 'Inspecting.',
          contentBlocks: [{ id: 'narration-block', seq: 0, kind: 'narration', text: 'Inspecting.', lifecycle: 'sealed' }] },
      ], assistant_stream: { turn_id: 'shared-turn', last_seq: 1, blocks: [
        { block_id: 'answer-block', seq: 1, kind: 'answer', text: 'LIVE ANSWER', lifecycle: 'delta', sealed: false },
      ] },
    })));
    expect(projection.displayActionsByMessageId.narration.text).toBe('Inspecting.\n\nLIVE ANSWER');
    expect(projection.displayActionsByMessageId.narration.forkMessageId).toBe('');
  });
  it.each([false, true])('preserves repeated commands and the live/sealed handoff (same ID: %s)', sameId => {
    const tool = (id: string, status: 'failed' | 'running') => ({ id, tool: 'bash', kind: 'execute' as const, title: 'pwd', status, arguments: { command: 'pwd' } });
    const oldId = 'tool-old', newId = sameId ? oldId : 'tool-new';
    const messages: ChatMessage[] = [
      { id: 'old-user', agent: 'User', text: 'Run pwd' },
      { id: 'old-answer', turnId: 'old-turn', agent: 'Assistant', text: 'failed', toolSteps: [tool(oldId, 'failed')],
        contentBlocks: [{ id: 'old-block', seq: 0, kind: 'tool', toolStepId: oldId, lifecycle: 'failed' }] },
    ];
    if (!sameId) messages.push({ id: 'new-user', agent: 'User', text: 'Run it again' });
    const projection = projectChatFeedState(adaptClutchStateToYunbaoRunSnapshot(runtimeState({
      status: 'running', messages, pending_tool_steps: [tool(newId, 'running')],
      assistant_stream: { turn_id: sameId ? 'old-turn' : 'new-turn', last_seq: 3,
        blocks: [{ block_id: sameId ? 'old-block' : 'new-block', seq: 0, kind: 'tool', tool_step_id: newId, lifecycle: 'delta', sealed: false }] },
    })));
    const ids = projection.presentationRows.flatMap(row => row.kind === 'turn'
      ? row.orderedPresentation?.leading?.orderedUnits.flatMap(unit => unit.type === 'activity'
        ? unit.items.flatMap(item => item.type === 'tool' ? [item.step.id] : []) : unit.type === 'tool' ? [unit.step.id] : []) ?? [] : []);
    expect(ids).toEqual(sameId ? [oldId] : [oldId, newId]);
  });
  it.each(['delta', 'started'] as const)('keeps native canonical %s blocks live without inventing an activeTurn or reviving old turns', lifecycle => {
    const source: PragmaMissionRead = { runId: 'task', missionId: 'mission', workspacePath: '/workspace',
      scope: { kind: 'invocation', invocationId: 'member' },
      execution: { executionId: 'execution', rootInvocationId: 'root', status: 'running', lastAppliedSequence: 1 },
      invocations: [{ invocationId: 'member', contextId: 'context', status: 'running' }],
      histories: [{ invocationId: 'member', contextId: 'context', messages: [{ sequence: 1, runId: 'old-model',
        message: { role: 'assistant', timestamp: 1, stopReason: 'stop', content: [{ type: 'text', text: 'earlier result' }] } }] }],
      issues: [], pendingInteraction: null };
    const observation = createPragmaRuntimeObservation(source);
    observation.consume({ kind: 'output', value: { sourceEventId: 'delta', executionId: 'execution', invocationId: 'member',
      contextId: 'context', runId: 'current-model', source: { kind: 'runtime' }, channel: 'message', delta: 'native live', occurredAt: '2026-10-08T00:00:00Z' } });
    const snapshot = reduceYunbaoRunSnapshot(observation.decode());
    expect(snapshot.activeTurn).toBeNull();
    snapshot.turns.at(-1)!.blocks.forEach(block => { block.lifecycle = lifecycle; });
    const rows = projectChatFeedState(snapshot).presentationRows.filter(row => row.kind === 'turn');
    expect(rows.map(row => row.orderedPresentation?.live)).toEqual([false, true]);
    const sealed = { ...snapshot, turns: snapshot.turns.map(turn => ({ ...turn,
      blocks: turn.blocks.map(block => ({ ...block, lifecycle: 'sealed' as const })) })) };
    expect(projectChatFeedState(sealed).presentationRows.filter(row => row.kind === 'turn')
      .map(row => row.orderedPresentation?.live)).toEqual([false, false]);
    expect(projectChatFeedState(snapshot, { executionBlocked: true }).presentationRows.filter(row => row.kind === 'turn')
      .map(row => row.orderedPresentation?.live)).toEqual([false, false]);
  });
  it.each(['running', 'refining', 'awaiting_human', 'idle', 'failed'] as const)(
    'keeps the owning turn live across a completed thinking gap: %s', (status) => {
      const snapshot = adaptClutchStateToYunbaoRunSnapshot(runtimeState({
        status,
        assistant_stream: { turn_id: 'thinking-gap', last_seq: 2, blocks: [
          { block_id: 'thought', seq: 0, kind: 'thinking', text: '核对问题', sealed: true, lifecycle: 'sealed' },
        ] },
      }));
      const row = projectChatFeedState(snapshot).presentationRows.find(
        (item) => item.kind === 'turn' && item.orderedPresentation,
      );
      expect(row?.kind === 'turn' && row.orderedPresentation?.live)
        .toBe(status === 'running' || status === 'refining');
    },
  );

  it.each([
    { status: 'idle', done: false, boundary: true, blocked: false, workflow: false, expected: true },
    { status: 'idle', done: true, boundary: true, blocked: false, workflow: false, expected: false },
    { status: 'running', done: false, boundary: true, blocked: false, workflow: false, expected: false },
    { status: 'awaiting_human', done: false, boundary: true, blocked: false, workflow: false, expected: false },
    { status: 'idle', done: false, boundary: false, blocked: false, workflow: false, expected: false },
    { status: 'idle', done: false, boundary: true, blocked: true, workflow: false, expected: false },
    { status: 'idle', done: false, boundary: true, blocked: false, workflow: true, expected: false },
  ] as const)('offers explicit unfinished-goal continuation without inventing a runtime pause: %j', (sample) => {
    const snapshot = adaptClutchStateToYunbaoRunSnapshot(runtimeState({
      status: sample.status, awaiting_continue: false, workflow_id: sample.workflow ? 'flow' : '',
      agent_goal: { title: '用户目标', progress: sample.done ? 100 : 10, done: sample.done,
        ...(sample.boundary ? { startMessageId: 'goal-start' } : {}) },
    }));
    const projection = projectChatFeedState(snapshot, { executionBlocked: sample.blocked });
    expect(projection.dock.awaitingContinue).toBe(sample.expected);
    expect(snapshot.awaitingContinue).toBe(false);
    expect(snapshot.status).toBe(sample.status);
    expect(projection.presentationRows.some((row) => row.kind === 'working'))
      .toBe(sample.status === 'running' && !sample.blocked);
  });

  it.each(['running', 'awaiting_human'] as const)('does not promote a previous goal plan during %s', (status) => {
    const state = runtimeState({
      status,
      agent_goal: { title: '新目标', progress: 0, done: false, startMessageId: 'new-goal' },
      agent_todos: [],
      messages: [
        { id: 'old-plan', agent: 'Agent', text: '旧计划', planCard: {
          title: '旧目标计划', steps: ['旧步骤'], status: 'approved', kind: 'plan_review',
        } },
        { id: 'new-goal', agent: 'User', text: '新目标' },
      ],
    });
    const normalizedGoal = normalizeClutchStatePatch({ agent_goal: state.agent_goal }).agent_goal;
    expect(normalizedGoal?.startMessageId).toBe('new-goal');
    const snapshot = adaptClutchStateToYunbaoRunSnapshot({ ...state, agent_goal: normalizedGoal });
    expect(snapshot.activeState.goal?.startMessageId).toBe('new-goal');
    const projection = projectChatFeedState(snapshot);
    expect(projection.dock.plan).toBeNull();
    expect(projection.messagePresentationById['old-plan']?.structured.trailing?.plan?.title).toBe('旧目标计划');

    state.messages.push({ id: 'new-plan', agent: 'Agent', text: '新计划', planCard: {
      title: '新目标计划', steps: ['新步骤'], status: 'approved', kind: 'plan_review',
    } });
    const updated = projectChatFeedState(adaptClutchStateToYunbaoRunSnapshot(state));
    expect(updated.dock.plan?.title).toBe('新目标计划');
    expect(updated.messagePresentationById['new-plan']?.structured.trailing?.plan).toBeFalsy();
  });

  it('lets an already queued input proceed without adding goal continuation or a pause fact', () => {
    const snapshot = adaptClutchStateToYunbaoRunSnapshot(runtimeState({
      status: 'idle', awaiting_continue: false,
      agent_goal: { title: '目标', progress: 20, done: false, startMessageId: 'goal-start' },
      pending_chat_queue: [{ text: '用户排队的输入', client_message_id: 'queued' }],
    }));
    expect(projectChatFeedState(snapshot).dock.awaitingContinue).toBe(false);
    expect(snapshot.awaitingContinue).toBe(false);
    expect(snapshot.pendingChatQueue.map((item) => item.clientMessageId)).toEqual(['queued']);
  });

  it('separates submitted user input from drafts without claiming canonical consumption', () => {
    const projection = projectChatFeedState(adaptClutchStateToYunbaoRunSnapshot(runtimeState({
      status: 'running', chat_steer_available: true,
      pending_chat_queue: [
        { text: 'A', client_message_id: 'a', steer: true },
        { text: 'B', client_message_id: 'b' },
      ],
    })));
    expect(projection.queuedPrompts.map(item => item.id)).toEqual(['b']);
    expect(projection.submittedPrompts.map(item => item.id)).toEqual(['a']);
    expect(projection.steerablePromptCount).toBe(1);
    expect(projection.messageEnvelopes).toEqual([]);
  });
  it('retains a submitted input after stop and replaces it only with its canonical receipt', () => {
    const state = runtimeState({ status: 'idle', awaiting_continue: true,
      pending_chat_queue: [{ text: 'A', client_message_id: 'a', submitted_at: 1234 }],
    });
    const pending = projectChatFeedState(adaptClutchStateToYunbaoRunSnapshot(state));
    expect(pending.submittedPrompts.map(item => item.id)).toEqual(['a']);
    expect(pending.steerablePromptCount).toBe(0);
    const received = projectChatFeedState(adaptClutchStateToYunbaoRunSnapshot({ ...state,
      messages: [{ id: 'a', agent: 'User', text: 'A' }], pending_chat_queue: [],
    }));
    expect(received.submittedPrompts).toEqual([]);
    expect(received.messageEnvelopes.map(item => item.messageId)).toEqual(['a']);
  });

  it('keeps plans as historical evidence when the explicit goal boundary is not retained', () => {
    const projection = projectChatFeedState(adaptClutchStateToYunbaoRunSnapshot(runtimeState({
      status: 'running',
      agent_goal: { title: '目标', progress: 40, done: false, startMessageId: 'not-retained' },
      messages: [{ id: 'plan', agent: 'Agent', text: '计划证据', planCard: {
        title: '历史计划', steps: ['待核对归属'], status: 'approved', kind: 'plan_review',
      } }],
    })));
    expect(projection.dock.plan).toBeNull();
    expect(projection.messagePresentationById.plan?.structured.trailing?.plan?.title).toBe('历史计划');
  });

  it('preserves legacy plan placement when there is no explicit goal boundary', () => {
    const projection = projectChatFeedState(adaptClutchStateToYunbaoRunSnapshot(runtimeState({
      status: 'running',
      messages: [{ id: 'plan', agent: 'Agent', text: '计划', planCard: {
        title: '原计划', steps: ['继续'], status: 'approved', kind: 'plan_review',
      } }],
    })));
    expect(projection.dock.plan?.title).toBe('原计划');
  });

  it('projects a resumable stop without Working or losing the failed tool and partial reply', () => {
    const snapshot = adaptClutchStateToYunbaoRunSnapshot(runtimeState({
      status: 'idle', awaiting_continue: true,
      messages: [{
        id: 'stopped-answer', turnId: 'stopped-turn', agent: '云宝助手',
        text: '阶段结果尚未完成', timestamp: '2026-09-22T00:00:00Z',
        toolSteps: [{ id: 'unknown-tool', tool: 'cluptools__read_file', kind: 'read',
          status: 'failed', title: 'Read', detail: 'Unknown tool alias: cluptools__read_file' }],
      }],
    }));
    const projection = projectChatFeedState(snapshot);
    expect(projection.dock.awaitingContinue).toBe(true);
    expect(projection.presentationRows.some((row) => row.kind === 'working')).toBe(false);
    expect(projection.timelineMessages.map((message) => message.messageId)).toContain('stopped-answer');
    expect(projection.toolDetailSteps).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'unknown-tool', status: 'failed' }),
    ]));
  });

  it('keeps a stopped workflow measurement-only step out of the visible Timeline', () => {
    const snapshot = adaptClutchStateToYunbaoRunSnapshot(runtimeState({
      workflow_id: 'fixture', status: 'refining', messages: [{
        id: 'stopped-step', turnId: 'workflow-turn-one', agent: 'Builder', text: '',
        timestamp: '2026-09-20T00:00:00Z', contentBlocks: [],
        metadata: { workflow: { startMessageId: '', nodeId: 'build', completed: false } },
        modelRequests: { requests: [], omitted: 0, incomplete: 1 },
      }],
    }));
    expect(projectChatFeedState(snapshot).timelineMessages).toEqual([]);
  });

  it('routes a tool using one registry projection instead of rebuilding it for the media predicate', () => {
    const metadata = vi.spyOn(toolRegistry, 'toolRegistryEntryForStep');
    try {
      const route = routeCanonicalBlockToG2({
        runId: 'run-route', turnId: 'turn-route', blockId: 'tool-route', messageId: 'answer-route',
        kind: 'tool', seq: 0, ordinal: 0, lifecycle: 'sealed', source: 'canonical',
        payload: {
          id: 'read-route', tool: 'Read', kind: 'read', status: 'completed',
          title: 'Read', arguments: {path:'README.md'},
        },
      });
      expect(route).toEqual({blockId:'tool-route',destination:'activity-run',directOpen:'file'});
      expect(metadata).toHaveBeenCalledTimes(1);
    } finally {
      metadata.mockRestore();
    }
  });

  it.each(['running', 'refining', 'awaiting_human', 'idle', 'failed'] as const)(
    'keeps a completed tool visible only while its owning turn is executing: %s', (status) => {
      const snapshot = adaptClutchStateToYunbaoRunSnapshot(runtimeState({
        status,
        assistant_stream: { turn_id: 'tool-pause', last_seq: 2, blocks: [
          { block_id: 'tool-block:ls', seq: 0, kind: 'tool', tool_step_id: 'ls', sealed: true, lifecycle: 'sealed' },
        ] },
        pending_tool_steps: [{ id: 'ls', tool: 'list_dir', kind: 'list', title: 'List', status: 'completed' }],
      }));
      const projection = projectChatFeedState(snapshot);
      const row = projection.presentationRows.find((item) => item.kind === 'turn' && item.orderedPresentation);
      expect(row?.kind === 'turn' && row.orderedPresentation?.live).toBe(status === 'running' || status === 'refining');
      if (row?.kind === 'turn') {
        expect(row.orderedPresentation?.leading?.foldedUnits).toMatchObject([
          { type: 'tool', step: { id: 'ls', status: 'completed' } },
        ]);
      }
    },
  );

  it('assigns every canonical kind to exactly one fixed-G2 destination', () => {
    const routeCases = {
      'user-text': [{ text: '用户输入' }, 'timeline-prose'],
      narration: [{ text: '旁白' }, 'timeline-prose'],
      thinking: [{ text: '思考' }, 'activity-run'],
      answer: [{ text: '回答' }, 'timeline-prose'],
      tool: [{
        id: 'read-route',
        kind: 'read',
        tool: 'Read',
        status: 'completed',
        title: 'Read contract',
      }, 'activity-run'],
      'skill-activation': [{
        id: 'skill-route',
        name: 'frontend-design',
        source: 'user-slash',
      }, 'timeline-standalone'],
      notification: [[{
        id: 'notice-route',
        type: 'task.completed',
        sourceKind: 'task',
        sourceId: 'task-route',
        title: '完成',
        severity: 'info',
        raw: '{}',
        status: 'completed',
      }], 'activity-notice'],
      'interaction-receipt': [{
        questionId: 'question-route',
        question: '继续？',
        options: [{ id: 'yes', label: '继续' }],
        status: 'answered',
      }, 'work-panel'],
      'todo-receipt': [[{
        id: 'todo-route',
        content: '完成契约',
        status: 'completed',
      }], 'timeline-evidence'],
      verification: [{
        title: '验证',
        conclusion: 'passed',
        steps: [{ id: 'verify-route', name: 'tests', status: 'passed' }],
      }, 'timeline-evidence'],
      diff: [{ title: '变更', files: [{ path: 'src/App.tsx', status: 'M' }] }, 'timeline-evidence'],
      subtask: [[{
        id: 'subtask-route',
        type: 'explore',
        title: '审计',
        status: 'running',
      }], 'work-panel'],
      'background-job': [{
        id: 'job-route',
        command: 'pnpm test',
        title: '测试',
        status: 'running',
      }, 'work-panel'],
      'artifact-ref': [{ paths: ['src/App.tsx'] }, 'timeline-evidence'],
      compaction: [{ text: '压缩摘要' }, 'timeline-prose'],
      error: [{ message: '失败', code: 'runtime.failed' }, 'timeline-prose'],
      system: [{ text: '系统提示' }, 'timeline-prose'],
    } satisfies Record<YunbaoCanonicalRunBlockKind, readonly [unknown, string]>;

    const routed = Object.entries(routeCases).map(([kind, [payload, destination]], seq) => {
      const block = {
        runId: 'run-route',
        turnId: 'turn-route',
        messageId: 'message-route',
        blockId: `block-route-${seq}`,
        seq,
        ordinal: seq,
        kind,
        payload,
        lifecycle: 'sealed',
        sealed: true,
        source: 'canonical',
      } as YunbaoOrderedBlock;
      return routeCanonicalBlockToG2(block, { activeArtifact: false });
    });

    expect(routed.map((route) => route.destination)).toEqual(
      Object.values(routeCases).map(([, destination]) => destination),
    );
    expect(new Set(routed.map((route) => route.blockId)).size).toBe(routed.length);
    expect(routed.every((route) => route.destination.length > 0)).toBe(true);
  });

  it('routes media, pending interaction, and active artifacts without a second placement', () => {
    const base = {
      runId: 'run-special-route',
      turnId: 'turn-special-route',
      messageId: 'message-special-route',
      seq: 0,
      ordinal: 0,
      lifecycle: 'awaiting' as const,
      sealed: false,
      source: 'canonical' as const,
    };
    const media = {
      ...base,
      blockId: 'media-route',
      kind: 'tool' as const,
      payload: {
        id: 'media-step-route',
        kind: 'other' as const,
        tool: 'Image',
        status: 'completed' as const,
        title: 'Preview image',
        arguments: { path: 'preview.png', mime_type: 'image/png' },
      },
    } satisfies YunbaoOrderedBlock;
    const pending = {
      ...base,
      blockId: 'pending-route',
      kind: 'interaction-receipt' as const,
      payload: {
        questionId: 'pending-question-route',
        question: '继续？',
        options: [{ id: 'yes', label: '继续' }],
        status: 'pending' as const,
      },
    } satisfies YunbaoOrderedBlock;
    const artifact = {
      ...base,
      blockId: 'artifact-route',
      kind: 'artifact-ref' as const,
      payload: { paths: ['preview.png'] },
    } satisfies YunbaoOrderedBlock;
    const activeTodo = {
      ...base,
      blockId: 'todo-active-route',
      kind: 'todo-receipt' as const,
      payload: [{
        id: 'todo-active-route',
        content: '继续执行',
        status: 'in_progress' as const,
      }],
    } satisfies YunbaoOrderedBlock;
    const approvedPlan = {
      ...base,
      blockId: 'plan-active-route',
      kind: 'interaction-receipt' as const,
      payload: {
        title: '执行计划',
        steps: ['RED', 'GREEN'],
        status: 'approved' as const,
        kind: 'plan_review' as const,
      },
    } satisfies YunbaoOrderedBlock;

    expect(routeCanonicalBlockToG2(media).destination).toBe('standalone-media');
    expect(routeCanonicalBlockToG2(pending).destination).toBe('dock-interaction');
    expect(routeCanonicalBlockToG2(activeTodo, { activeWork: true }).destination)
      .toBe('work-panel');
    expect(routeCanonicalBlockToG2(activeTodo, { activeWork: false }).destination)
      .toBe('timeline-evidence');
    expect(routeCanonicalBlockToG2(artifact, { activeArtifact: true }).destination)
      .toBe('work-panel');
    expect(routeCanonicalBlockToG2(artifact, { activeArtifact: false }).destination)
      .toBe('timeline-evidence');
    expect(routeCanonicalBlockToG2(approvedPlan, { activePlan: true }).destination)
      .toBe('work-panel');
    expect(routeCanonicalBlockToG2(approvedPlan, { activePlan: false }).destination)
      .toBe('timeline-evidence');
  });

  it.each([
    ['Read', 'completed', { path: 'src/App.tsx' }, 'activity-run', 'file'],
    ['Write', 'completed', { path: 'src/new.ts', content: 'export {}' }, 'activity-run', 'diff'],
    ['Bash', 'running', { command: 'pnpm test' }, 'activity-run', 'output'],
    ['Agent', 'running', { description: '审计契约' }, 'activity-run', 'agent'],
    ['AgentSwarm', 'running', { items: [{}, {}] }, 'activity-run', null],
    ['GenerateImage', 'running', { path: 'outputs/live.png', mime_type: 'image/png' }, 'activity-run', null],
    ['GenerateImage', 'completed', { path: 'outputs/final.png', mime_type: 'image/png' }, 'standalone-media', 'media'],
  ] as const)(
    'routes %s %s through the registry-owned destination and %s action',
    (tool, status, args, destination, directOpen) => {
      const block = {
        runId: 'run-tool-route',
        turnId: 'turn-tool-route',
        messageId: 'message-tool-route',
        blockId: `block:${tool}:${status}`,
        seq: 0,
        ordinal: 0,
        kind: 'tool' as const,
        payload: {
          id: `step:${tool}:${status}`,
          kind: 'other' as const,
          tool,
          status,
          title: tool,
          arguments: args,
        },
        lifecycle: status === 'running' ? 'delta' as const : 'sealed' as const,
        source: 'canonical' as const,
      } satisfies YunbaoOrderedBlock;

      expect(routeCanonicalBlockToG2(block)).toMatchObject({
        destination,
        directOpen,
      });
    },
  );

  it('routes sealed activity and evidence from typed blocks without legacy card fields', () => {
    const snapshot = canonicalPresentationOnly(adaptClutchStateToYunbaoRunSnapshot(runtimeState({
      messages: [
        { id: 'user-1', agent: 'User', text: '检查实现' },
        {
          id: 'assistant-1',
          agent: '云宝助手',
          status: 'COMPLETED',
          text: '检查完成',
          toolSteps: [{
            id: 'read-1',
            kind: 'read',
            tool: 'Read',
            title: 'Read package.json',
            status: 'completed',
          }],
          contentBlocks: [
            { id: 'thinking-1', kind: 'thinking', text: '先核对契约' },
            { id: 'tool-1', kind: 'tool', toolStepId: 'read-1' },
            { id: 'answer-1', kind: 'text', text: '检查完成' },
          ],
          filesChanged: ['src/contract.ts'],
          planCard: {
            title: '执行计划',
            steps: ['核对'],
            status: 'approved',
            kind: 'plan_review',
          },
          questionCard: {
            questionId: 'question-1',
            question: '是否继续？',
            options: [{ id: 'yes', label: '继续' }],
            status: 'answered',
          },
          todoList: [{ id: 'todo-1', content: '核对', status: 'completed' }],
          verificationReport: {
            title: '验证',
            conclusion: 'passed',
            steps: [{ id: 'verify-1', name: '测试', status: 'passed' }],
            summary: '通过',
          },
          diffSummary: {
            title: '变更',
            files: [{ path: 'src/contract.ts', status: 'M' }],
          },
        },
      ],
    })));

    const projection = projectChatFeedState(snapshot);
    const presentation = projection.messagePresentationById['assistant-1'];

    expect(presentation?.structured.leading?.orderedUnits).toMatchObject([
      {
        type: 'activity',
        items: [
          { type: 'thinking', blockId: 'thinking-1' },
          { type: 'tool', blockId: 'tool-1', step: { id: 'read-1' } },
        ],
      },
      { type: 'text', blockId: 'answer-1', text: '检查完成' },
    ]);
    expect(presentation?.structured.trailing).toMatchObject({
      filesChanged: ['src/contract.ts'],
      plan: { title: '执行计划', status: 'approved' },
      todos: [{ id: 'todo-1', status: 'completed' }],
      verificationReport: { title: '验证', conclusion: 'passed' },
      diffSummary: { title: '变更' },
    });
    expect(projection.dock.questionReceipts).toMatchObject([
      { id: 'question:question-1', card: { questionId: 'question-1', status: 'answered' } },
    ]);
    expect(projection.toolDetailSteps).toMatchObject([{ id: 'read-1' }]);
    expect(Object.values(projection.toolDiffDetailById)).toContainEqual(expect.objectContaining({
      kind: 'summary',
      title: '变更',
    }));
    expect(projection.timelineMessages.map((message) => message.messageId)).toEqual([
      'user-1',
      'assistant-1',
    ]);
  });

  it('keeps identical canonical block identity and grouping across live and sealed projection', () => {
    const toolStep = {
      id: 'read-shared-route',
      kind: 'read' as const,
      tool: 'Read',
      title: 'Read contract',
      status: 'completed' as const,
    };
    const running = projectChatFeedState(adaptClutchStateToYunbaoRunSnapshot(runtimeState({
      status: 'running',
      assistant_stream: {
        turn_id: 'provider-shared-route',
        last_seq: 3,
        blocks: [
          {
            block_id: 'thinking-shared-route',
            seq: 0,
            kind: 'thinking',
            lifecycle: 'sealed',
            text: '先分析',
            sealed: true,
          },
          {
            block_id: 'tool-block:read-shared-route',
            seq: 1,
            kind: 'tool',
            lifecycle: 'sealed',
            tool_step_id: 'read-shared-route',
            sealed: true,
          },
          {
            block_id: 'answer-shared-route',
            seq: 2,
            kind: 'answer',
            lifecycle: 'delta',
            text: '完成',
            sealed: false,
          },
        ],
      },
      pending_tool_steps: [toolStep],
    })));
    const sealedSnapshot = adaptClutchStateToYunbaoRunSnapshot(runtimeState({
      status: 'idle',
      messages: [{
        id: 'assistant-shared-route',
        agent: '云宝助手',
        status: 'COMPLETED',
        text: '完成',
        toolSteps: [toolStep],
        contentBlocks: [
          {
            id: 'thinking-shared-route',
            seq: 0,
            lifecycle: 'sealed',
            kind: 'thinking',
            text: '先分析',
          },
          {
            id: 'tool-block:read-shared-route',
            seq: 1,
            lifecycle: 'sealed',
            kind: 'tool',
            toolStepId: 'read-shared-route',
          },
          {
            id: 'answer-shared-route',
            seq: 2,
            lifecycle: 'sealed',
            kind: 'text',
            text: '完成',
          },
        ],
      }],
    }));
    const sealed = projectChatFeedState(sealedSnapshot);
    const runningUnits = running.presentationRows.flatMap((row) => (
      row.kind === 'turn'
        ? row.orderedPresentation?.leading?.orderedUnits ?? []
        : []
    ));
    const liveBlockIds = runningUnits.flatMap((unit) => {
      if (unit.type === 'activity') return unit.items.map((item) => item.blockId);
      if ('blockId' in unit) return [unit.blockId];
      return [];
    });
    const sealedBlockIds = sealed.messagePresentationById['assistant-shared-route']
      ?.structured.leading?.orderedUnits.flatMap((unit) => {
        if (unit.type === 'activity') return unit.items.map((item) => item.blockId);
        if ('blockId' in unit) return [unit.blockId];
        return [];
      });

    expect(liveBlockIds).toEqual(sealedBlockIds);
    expect(runningUnits[0]).toMatchObject({
      type: 'activity',
      items: [
        { blockId: 'thinking-shared-route' },
        { blockId: 'tool-block:read-shared-route' },
      ],
    });
  });

  it('uses the same standalone media route while the provider turn is live', () => {
    const projection = projectChatFeedState(adaptClutchStateToYunbaoRunSnapshot(runtimeState({
      status: 'running',
      assistant_stream: {
        turn_id: 'provider-media-route',
        last_seq: 1,
        blocks: [{
          block_id: 'tool-block:media-live-route',
          seq: 0,
          kind: 'tool',
          lifecycle: 'sealed',
          tool_step_id: 'media-live-route',
          sealed: true,
        }],
      },
      pending_tool_steps: [{
        id: 'media-live-route',
        kind: 'other',
        tool: 'Image',
        title: 'Preview',
        status: 'completed',
        arguments: { path: 'preview.png', mime_type: 'image/png' },
      }],
    })));

    const orderedUnits = projection.presentationRows.flatMap((row) => (
      row.kind === 'turn'
        ? row.orderedPresentation?.leading?.orderedUnits ?? []
        : []
    ));
    expect(orderedUnits).toMatchObject([{
      type: 'media',
      blockId: 'tool-block:media-live-route',
    }]);
  });

  it('routes pending work only from activeState when compatibility aliases are absent', () => {
    const snapshot = canonicalPresentationOnly(adaptClutchStateToYunbaoRunSnapshot(runtimeState({
      status: 'awaiting_human',
      messages: [{ id: 'user-1', agent: 'User', text: '继续' }],
      question_card: {
        questionId: 'question-live',
        question: '允许继续吗？',
        options: [{ id: 'yes', label: '允许' }],
        status: 'pending',
      },
      agent_todos: [{ id: 'todo-live', content: '等待确认', status: 'in_progress' }],
      agent_goal: { title: '完成契约', progress: 40, done: false },
      pending_subtasks: [{
        id: 'agent-live',
        type: 'implement',
        title: '修复投影',
        status: 'running',
        runInBackground: true,
      }],
      bg_jobs: [{
        id: 'job-live',
        command: 'pnpm test',
        title: '测试',
        status: 'running',
      }],
      foreground_shell: {
        command: 'pnpm lint',
        title: '类型检查',
        status: 'running',
      },
    })));

    const projection = projectChatFeedState(snapshot);

    expect(projection.pendingInteraction).toMatchObject({
      kind: 'question',
      card: { questionId: 'question-live' },
    });
    expect(projection.dock.todos).toMatchObject([{ id: 'todo-live' }]);
    expect(projection.dock.goal).toMatchObject({ title: '完成契约' });
    expect(projection.dock.jobs).toMatchObject([{ id: 'job-live' }]);
    expect(projection.dock.subtasks).toMatchObject([{ id: 'agent-live' }]);
    expect(projection.dock.foregroundShell).toMatchObject({ command: 'pnpm lint' });
  });
});

describe('Questions use the existing Dock receipt owner', () => {
  const card: QuestionCard = {
    questionId: 'ask-1', question: '选择方向？',
    options: [{ id: 'safe', label: '保持数据' }], status: 'answered',
    selectedId: 'safe', selectedLabel: '保持数据',
  };
  const tool = {
    id: 'ask-1', tool: 'ask_user', kind: 'other' as const,
    title: '选择方向？', status: 'completed' as const,
    arguments: { question: card.question, options: card.options },
    detail: JSON.stringify({ answers: { [card.question]: '保持数据' } }),
  };

  it.each(['running', 'refining', 'awaiting_human', 'idle', 'failed'] as const)(
    'keeps one canonical receipt in Dock, not duplicated in tool or Timeline: %s', status => {
      const snapshot = adaptClutchStateToYunbaoRunSnapshot(runtimeState({ status, messages: [
        { id: 'prompt', agent: 'User', text: '检查' },
        { id: 'receipt', agent: 'Assistant', text: '', questionCard: card },
        { id: 'tool', agent: 'Assistant', text: '', toolSteps: [tool] },
        { id: 'answer', agent: 'Assistant', text: '继续执行。' },
      ] }));
      const original = JSON.stringify(snapshot);
      const projection = projectChatFeedState(snapshot);
      expect(projection.dock.questionReceipts).toMatchObject([
        { id: 'question:ask-1', messageId: 'receipt', card },
      ]);
      expect(projection.timelineMessages.map(message => message.messageId)).toEqual(['prompt', 'answer']);
      expect(projection.messagePresentationById.receipt?.renderSurface).toBe(false);
      expect(projection.messagePresentationById.tool?.renderSurface).toBe(false);
      expect(projection.toolDetailSteps).toHaveLength(1);
      expect(JSON.stringify(snapshot)).toBe(original);
    },
  );

  it('preserves repeated wording with distinct IDs and legacy block identities', () => {
    const projection = projectChatFeedState(adaptClutchStateToYunbaoRunSnapshot(runtimeState({ messages: [
      { id: 'one', agent: 'Assistant', text: '', questionCard: card },
      { id: 'two', agent: 'Assistant', text: '', questionCard: { ...card, questionId: 'ask-2', status: 'cancelled', note: '用户取消' } },
      { id: 'legacy-one', agent: 'Assistant', text: '', questionCard: { ...card, questionId: undefined } },
      { id: 'legacy-two', agent: 'Assistant', text: '', questionCard: { ...card, questionId: undefined } },
    ] })));
    expect(projection.dock.questionReceipts.map(receipt => receipt.messageId)).toEqual(['one', 'two', 'legacy-one', 'legacy-two']);
    expect(new Set(projection.dock.questionReceipts.map(receipt => receipt.id)).size).toBe(4);
    expect(projection.dock.questionReceipts[1]?.card).toMatchObject({ status: 'cancelled', note: '用户取消' });
  });

  it('keeps the tool-only receipt key across live to sealed and retains failed tool evidence', () => {
    const live = adaptClutchStateToYunbaoRunSnapshot(runtimeState({ status: 'running',
      assistant_stream: { turn_id: 'live', last_seq: 1, blocks: [
        { block_id: 'ask-tool', seq: 0, kind: 'tool', tool_step_id: tool.id, sealed: true },
      ] }, pending_tool_steps: [tool],
    }));
    const liveProjection = projectChatFeedState(live);
    expect(liveProjection.dock.questionReceipts).toMatchObject([{ id: 'question:ask-1', card: { status: 'answered' } }]);
    expect(liveProjection.presentationRows.filter(row => row.kind === 'turn').every(row => (
      row.kind === 'turn' && row.orderedPresentation === null
    ))).toBe(true);
    const sealed = projectChatFeedState(adaptClutchStateToYunbaoRunSnapshot(runtimeState({ messages: [
      { id: 'sealed', agent: 'Assistant', text: '', toolSteps: [tool] },
      { id: 'failed', agent: 'Assistant', text: '', toolSteps: [{ ...tool, id: 'ask-failed', status: 'failed', detail: '连接失败' }] },
    ] }), live));
    expect(sealed.dock.questionReceipts.map(receipt => receipt.id)).toEqual(['question:ask-1']);
    expect(sealed.timelineMessages.map(message => message.messageId)).toEqual(['failed']);
    expect(sealed.messagePresentationById.failed?.renderSurface).toBe(true);
  });

  it('keeps pending input in the original interaction slot and does not create a receipt early', () => {
    const pending = projectChatFeedState(adaptClutchStateToYunbaoRunSnapshot(runtimeState({
      status: 'awaiting_human', question_card: { ...card, status: 'pending', selectedId: undefined, selectedLabel: undefined },
    })));
    expect(pending.dock.pendingInteraction).toMatchObject({ kind: 'question', card: { status: 'pending' } });
    expect(pending.dock.questionReceipts).toEqual([]);
  });
});


it('reuses only current-run exact parsing and releases removed text without freezing actions', () => {
  const project = createChatFeedProjector();
  const make = (text:string,run='cache-run') => adaptClutchStateToYunbaoRunSnapshot(runtimeState({run_id:run,messages:[
    {id:'cache-message',agent:'Assistant',text,toolSteps:[{id:'tool',kind:'read',tool:'read',status:'completed',title:'Read',arguments:{path:text}}]},
  ]}));
  const parse = vi.spyOn(chatMediaContent,'parseChatContent');
  try {
    const first = make('Saved body'); project(first); parse.mockClear();
    project({...first,usage:{...first.usage,contextWindow:9000}},{executionBlocked:true});
    expect(parse.mock.calls.filter(([text])=>text==='Saved body')).toHaveLength(0);
    for(const next of [make('Edited body'),make('Saved body'),make('Saved body','other')]) {
      parse.mockClear(); const result=project(next);
      expect(parse.mock.calls.filter(([text])=>text===next.messageEnvelopes[0].transportText)).toHaveLength(1);
      expect(result).toEqual(projectChatFeedState(next));
    }
  } finally {parse.mockRestore();}
});
