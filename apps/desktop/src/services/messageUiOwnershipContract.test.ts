import { existsSync, readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { G2_LIVE_DIST_JS } from '../testSupport/g2LiveDistTestReference';

const component = (name: string) => readFileSync(
  new URL(`../components/${name}`, import.meta.url),
  'utf8',
);

const service = (name: string) => readFileSync(
  new URL(`./${name}`, import.meta.url),
  'utf8',
);

const ledger = JSON.parse(readFileSync(
  new URL('../../../../docs/upstream-message-sync.v1.json', import.meta.url),
  'utf8',
)) as {
  presentation_routes?: Record<string, { owner: string; host: string }>;
};

describe('message UI single-owner contract', () => {
  it('does not retain the dead Clutch API re-export facade', () => {
    expect(existsSync(new URL('./api.ts', import.meta.url))).toBe(false);
  });

  it('keeps Clutch runtime state behind the Yunbao adapter boundary', () => {
    const presentationOwners = new Map([
      ['components/ChatFeed.tsx', component('ChatFeed.tsx')],
      ['components/chatFeedProjection.ts', component('chatFeedProjection.ts')],
      ['components/ChatMessageStructuredContent.tsx', component('ChatMessageStructuredContent.tsx')],
      ['components/ChatFeedWorkingIdentity.tsx', component('ChatFeedWorkingIdentity.tsx')],
      ['components/chat/ChatDock.tsx', component('chat/ChatDock.tsx')],
    ]);
    const forbidden = /\b(?:ClutchState|clutchStore|useClutchState|USER_CHAT_AVATAR)\b/u;
    const violations = Array.from(presentationOwners.entries())
      .filter(([, source]) => forbidden.test(source))
      .map(([file]) => file);

    expect(violations).toEqual([]);
    expect(service('yunbaoRuntimeAdapter.ts')).toContain(
      'adaptClutchStateToYunbaoRunSnapshot',
    );
  });

  it('owns the user chat identity outside the Clutch transport store', () => {
    const settings = component('SystemPreferencesModal.tsx');
    const app = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');
    const transport = service('clutchState.ts');

    expect(app).toContain("from './services/chatIdentity'");
    expect(app).toContain('setUserChatAvatar(userAvatar)');
    expect(settings).toContain('setUserAvatar(avatar)');
    expect(settings).not.toContain('setUserChatAvatar(');
    expect(settings).not.toMatch(/from ['"][^'"]*clutchState['"]/u);
    expect(transport).toContain("from './chatIdentity'");
    expect(transport).not.toMatch(/export let USER_CHAT_AVATAR|export function setUserChatAvatar/u);
  });

  it('accepts decoded product facts without importing a provider decoder into the sole reducer', () => {
    const reducer = service('yunbaoRunSnapshotReducer.ts');
    const snapshotContract = readFileSync(
      new URL('../../../../packages/shared-types/src/yunbaoRunSnapshot.ts', import.meta.url),
      'utf8',
    );

    expect(reducer).not.toMatch(/clutchRuntimeDecoder|DecodedClutchRuntime/u);
    expect(reducer).toContain('decoded: YunbaoRunSnapshotInput');
    expect(snapshotContract).toContain('export interface YunbaoRunSnapshotInput');
    expect(snapshotContract).not.toMatch(/\bClutchState\b/u);
  });

  it('owns the presentation lifecycle in YunbaoRunSnapshot instead of leaking Clutch status', () => {
    const app = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');
    const snapshotContract = readFileSync(
      new URL('../../../../packages/shared-types/src/yunbaoRunSnapshot.ts', import.meta.url),
      'utf8',
    );
    const projection = component('chatFeedProjection.ts');
    const presentationOwners = new Map([
      ['RightPanel.tsx', component('RightPanel.tsx')],
      ['ChatInputBar.tsx', component('ChatInputBar.tsx')],
      ['sidebar.tsx', readFileSync(new URL('../sidebar.tsx', import.meta.url), 'utf8')],
    ]);

    expect(snapshotContract).toContain('export type YunbaoRunStatus =');
    expect(snapshotContract).toContain('status: YunbaoRunStatus;');
    expect(snapshotContract).not.toContain('ClutchRunStatus');
    expect(projection).toContain('YunbaoRunStatus');
    expect(projection).not.toContain('ClutchRunStatus');
    expect(app).toContain('const runStatus = yunbaoRunSnapshot.status;');
    expect(app).not.toContain('const chatMessages = yunbaoRunSnapshot.messages;');
    expect(app).toContain('const terminalLogs = yunbaoRunSnapshot.terminalLogs;');
    expect(app).not.toMatch(/clutchState\.(?:messages|terminal_logs|session_tokens|context_used|context_window|dispatch_log)/u);
    expect(app).not.toContain('resolveChatTerminalSyncTarget(step, clutchState)');
    expect(app).not.toContain('sessionHasTerminalHistory(clutchState)');
    expect(app).not.toContain('isArchivedTerminalHistoryView(clutchState');
    expect(app).not.toContain('shouldConfirmLeavingTerminal(clutchState');
    expect(app).not.toContain('shouldConfirmLeavingTerminalForNewChat(clutchState');
    expect(app).not.toContain('shouldConfirmLeavingTerminalOrchestra(');
    expect(snapshotContract).toContain('focusedPtyLaneId: string | null;');
    expect(Array.from(presentationOwners.entries())
      .filter(([, source]) => /\bclutchStatus\b|\bClutchRunStatus\b/u.test(source))
      .map(([file]) => file)).toEqual([]);
  });

  it('keeps legacy sealed aliases at the Runtime decode boundary instead of mirroring them into canonical blocks', () => {
    const snapshotContract = readFileSync(
      new URL('../../../../packages/shared-types/src/yunbaoRunSnapshot.ts', import.meta.url),
      'utf8',
    );
    const orderedBlockBase = snapshotContract.match(
      /interface YunbaoOrderedBlockBase \{([\s\S]*?)\n\}/u,
    )?.[1] ?? '';
    const decoder = service('clutchRuntimeDecoder.ts');
    const legacyNormalizer = service('clutchStateUtils.ts');
    const reducer = service('yunbaoRunSnapshotReducer.ts');
    const projection = component('chatFeedProjection.ts');

    expect(orderedBlockBase).toContain('lifecycle: YunbaoRunBlockLifecycle;');
    expect(orderedBlockBase).not.toMatch(/\bsealed\s*:/u);
    expect(reducer).not.toContain('sealed: isTerminalBlockLifecycle(lifecycle)');
    expect(projection).not.toMatch(/\bblock\.sealed\b/u);
    expect(decoder).toContain("return block.sealed ? 'sealed' : 'delta';");
    expect(legacyNormalizer).toContain('block?.sealed');
  });

  it('projects workflow and agent identity through the product snapshot before rendering', () => {
    const app = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');
    const snapshotContract = readFileSync(
      new URL('../../../../packages/shared-types/src/yunbaoRunSnapshot.ts', import.meta.url),
      'utf8',
    );
    const adapter = service('yunbaoRuntimeAdapter.ts');
    const decoder = service('clutchRuntimeDecoder.ts');

    expect(snapshotContract).toContain('coordination: YunbaoRunCoordination;');
    expect(decoder).toContain('coordination: {');
    expect(adapter).toContain('decodeClutchRuntime(state)');
    expect(app).toContain('const runCoordination = yunbaoRunSnapshot.coordination;');
    expect(app).not.toMatch(/clutchState\.(?:workflow_id|active_node_id|active_agent|current_instruction|refine_agent_id)/u);
  });

  it('keeps legacy UI primitives and raw stream state out of the canonical message core', () => {
    const owners = new Map([
      ['ChatFeedWorkingIdentity.tsx', component('ChatFeedWorkingIdentity.tsx')],
      ['chatFeedProjection.ts', component('chatFeedProjection.ts')],
      ['ChatMessageStructuredContent.tsx', component('ChatMessageStructuredContent.tsx')],
      ['chat/ChatDock.tsx', component('chat/ChatDock.tsx')],
    ]);
    const retired = /\bLegacyIcon\b|TypingDots|TaskActivityStrip|legacy-assistant-document/u;

    expect(Array.from(owners.entries())
      .filter(([, source]) => retired.test(source))
      .map(([file]) => file)).toEqual([]);
    expect(component('ChatFeed.tsx')).not.toMatch(/assistant_stream|live_response/u);
    expect(component('ChatFeedWorkingIdentity.tsx')).not.toContain('ChatFeedLiveFrames');
    expect(component('chatFeedProjection.ts')).toContain(
      'orderedPresentation: ChatFeedStructuredMessagePresentation | null;',
    );
    expect(component('ChatFeedWorkingIdentity.tsx')).not.toContain(
      'projection.liveOrderedFrames',
    );
    expect(component('ChatFeedWorkingIdentity.tsx')).not.toContain(
      'projection.assistantStream.blocks',
    );
    expect(service('clutchRuntimeDecoder.ts')).toContain(
      'activeTurn: decodeActiveTurn(state.status, assistantStream, pendingToolSteps)',
    );
    expect(service('clutchRuntimeDecoder.ts')).not.toMatch(
      /live(?:Reasoning|Response): state\.live_/u,
    );
    expect(component('chatFeedProjection.ts')).not.toMatch(
      /snapshot\.live(?:Reasoning|Response)|compatibilityReasoning/u,
    );
    expect(component('chatFeedProjection.ts')).not.toContain('snapshot.assistantStream');
    expect(component('chatFeedProjection.ts')).toContain('snapshot.activeTurn?.blocks');
    expect(service('yunbaoRunSnapshotReducer.ts')).toContain('materializeActiveTurn(');
    expect(component('ChatFeedWorkingIdentity.tsx')).not.toContain(
      'projection.liveResponse',
    );
    const snapshotContract = readFileSync(
      new URL('../../../../packages/shared-types/src/yunbaoRunSnapshot.ts', import.meta.url),
      'utf8',
    );
    expect(snapshotContract).not.toMatch(/\bliveReasoning:|\bliveResponse:/u);
    expect(component('chatFeedProjection.ts')).not.toMatch(
      /liveText\.includes|messageText\.includes|hiddenLiveDuplicateMessageIds/u,
    );
    expect(component('chatFeedProjection.ts')).toContain('sealedTextBlockIds');
  });

  it('keeps recovery messages and provider stream cursors out of the public Runtime snapshot', () => {
    const snapshotContract = readFileSync(
      new URL('../../../../packages/shared-types/src/yunbaoRunSnapshot.ts', import.meta.url),
      'utf8',
    );
    const decoder = service('clutchRuntimeDecoder.ts');
    const reducer = service('yunbaoRunSnapshotReducer.ts');
    const projection = component('chatFeedProjection.ts');

    expect(snapshotContract).not.toContain('messages: readonly ChatMessage[];');
    expect(snapshotContract).not.toContain('sealedEvidence:');
    expect(snapshotContract).not.toContain('pendingToolSteps:');
    expect(snapshotContract).not.toContain('assistantStream:');
    expect(snapshotContract).toContain('sourceRevision: number;');
    expect(decoder).toContain('activeTurn: decodeActiveTurn(');
    expect(reducer).not.toMatch(
      /\bAssistantStream(?:Block|Snapshot)\b|\bToolStep\b|activeStreamBlockSeed|compatibilityToolSeed/u,
    );
    expect(projection).not.toContain('snapshot.pendingToolSteps');
    expect(projection).not.toContain('projectTranscriptShadowCompatibility');
    expect(projection).not.toContain('transcriptCompatibility:');
  });

  it('keeps pending work behind activeState without mirrored top-level owners', () => {
    const snapshotContract = readFileSync(
      new URL('../../../../packages/shared-types/src/yunbaoRunSnapshot.ts', import.meta.url),
      'utf8',
    );
    const snapshotBody = snapshotContract.match(
      /export interface YunbaoRunSnapshot \{([\s\S]*?)\n\}/u,
    )?.[1] ?? '';
    const reducer = service('yunbaoRunSnapshotReducer.ts');
    const referenceRuntime = service('inMemoryYunbaoRuntimePort.ts');

    expect(snapshotBody).toContain('activeState: YunbaoActiveRunState;');
    for (const duplicate of [
      'pendingInteraction:',
      'artifacts:',
      'todos:',
      'goal:',
      'pendingSubtasks:',
      'backgroundJobs:',
      'foregroundShell:',
    ]) {
      expect(snapshotBody).not.toContain(duplicate);
    }
    expect(reducer).not.toMatch(
      /^ {4}(?:pendingInteraction|artifacts|todos|goal|pendingSubtasks|backgroundJobs|foregroundShell),$/mu,
    );
    expect(referenceRuntime).toContain('activeState: {');
    expect(referenceRuntime).not.toMatch(/snapshot\.(?:pendingInteraction|artifacts|todos|goal|pendingSubtasks|backgroundJobs|foregroundShell)/u);
  });

  it('keeps context usage behind usage without mirrored top-level owners', () => {
    const snapshotContract = readFileSync(
      new URL('../../../../packages/shared-types/src/yunbaoRunSnapshot.ts', import.meta.url),
      'utf8',
    );
    const snapshotBody = snapshotContract.match(
      /export interface YunbaoRunSnapshot \{([\s\S]*?)\n\}/u,
    )?.[1] ?? '';
    const usageBody = snapshotContract.match(
      /export interface YunbaoRunUsage \{([\s\S]*?)\n\}/u,
    )?.[1] ?? '';
    expect(usageBody).toContain('contextUsed: number;');
    expect(usageBody).toContain('contextWindow: number;');
    expect(snapshotBody).not.toContain('contextUsed: number;');
    expect(snapshotBody).not.toContain('contextWindow: number;');
  });

  it('scopes cumulative G2 assistant snapshots to one stable turn identity', () => {
    const transport = service('clutchState.ts');
    const normalization = service('clutchStateUtils.ts');
    const shared = readFileSync(
      new URL('../../../../packages/shared-types/index.ts', import.meta.url),
      'utf8',
    );

    expect(shared).toContain('turn_id?: string;');
    expect(normalization).toContain('firstString(snapshot.turn_id)?.trim()');
    expect(transport).toContain('assistantStreamTurnId(previous) === assistantStreamTurnId(item)');
    expect(transport).toContain('currentAssistantTurnId !== incomingAssistantTurnId');
  });

  it('uses one stable optimistic message id across plain, workflow and refine sends', () => {
    const app = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');
    const feed = component('ChatFeed.tsx');
    const transport = service('clutchState.ts');
    const driver = service('clutchYunbaoRuntimePort.ts');
    const commands = service('yunbaoRuntimeCommands.ts');

    expect(app).not.toContain('optimisticChatSend(');
    expect(app).toContain('clientMessageId,');
    expect(feed).toContain('reservePlainChatMessageId(');
    expect(feed).toContain('clientMessageId,');
    expect(app).toContain('sendYunbaoConversationMessage(runtimeCommands, {');
    expect(driver).toContain('request.clientMessageId');
    expect(driver).toContain('store.optimisticChatSend(trimmed, {');
    expect(driver).toContain('await store.send(payload)');
    expect(driver).not.toContain('submitChatMessage');
    expect(transport).toContain('optimisticChatSend(');
    expect(transport).not.toContain('optimisticPlainChatSend');
    expect(commands).toContain('yunbaoRuntimePort.commands.reserveMessageId(text)');
    expect(commands).not.toContain('clutchStore');
    expect(commands).not.toContain('optimisticPlainChatSend');
  });

  it('passes one neutral feed projection to both main chat and Notes', () => {
    const app = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');
    const feed = component('ChatFeed.tsx');

    expect(app).toContain('projection={chatFeedProjection}');
    expect(app).toContain('const chatFeedProjection = useMemo');
    expect(feed).toContain('projection: ChatFeedStateProjection');
    expect(app).toContain("chatPane={renderChatFeed('absolute')}");
    expect(app).not.toMatch(/hybridExecutions=\{clutchState\.|shellSessionStatus=\{clutchState\.|shellPoolBlockerRunIds=\{clutchState\.|shellPoolBlockers=\{clutchState\.|shellPoolQueuePosition=\{clutchState\.|shellPoolQueueDepth=\{clutchState\./u);
    expect(feed).not.toMatch(/^\s+(?:hybridExecutions|terminalLogs|shellSessionStatus|shellPoolBlockerRunIds|shellPoolBlockers|shellPoolQueuePosition|shellPoolQueueDepth)\?:/gmu);
  });

  it('normalizes Hybrid output at the adapter instead of keeping a Clutch message owner', () => {
    const adapter = service('yunbaoRuntimeAdapter.ts');
    const decoder = service('clutchRuntimeDecoder.ts');
    const snapshotContract = readFileSync(
      new URL('../../../../packages/shared-types/src/yunbaoRunSnapshot.ts', import.meta.url),
      'utf8',
    );
    const feed = component('ChatFeed.tsx');

    expect(decoder).toContain('materializeHybridMessage');
    expect(adapter).toContain('decodeClutchRuntime(state)');
    expect(snapshotContract).not.toContain('hybridExecutions:');
    expect(feed).not.toMatch(/\bhybridExecutions\b|HybridExecutionDetails|\boutputEvents\b/u);
  });

  it('keeps cross-session Composer references behind the Yunbao snapshot loader', () => {
    const composer = component('ChatInputBar.tsx');
    const reference = readFileSync(new URL('./conversationReference.ts', import.meta.url), 'utf8');
    const loader = readFileSync(new URL('./yunbaoRunSnapshotApi.ts', import.meta.url), 'utf8');

    expect(composer).toContain('loadConversationReferenceSnapshot');
    expect(composer).not.toMatch(/fetchYunbaoRunSnapshot|\bYunbaoRunSnapshot\b|\bsnapshot\.(?:messageEnvelopes|turns)\b|\bfetchRunState\b|\bnormalizeClutchState\b/u);
    expect(reference).toContain('fetchYunbaoRunSnapshot(input.runId, port)');
    expect(reference).toContain('buildConversationReferenceSnapshot({');
    expect(loader).toContain('port.commands.readRunSnapshot(runId)');
    expect(loader).not.toMatch(/\bClutchState\b|fetchRunState|adaptClutchState/u);
  });

  it('projects YunbaoRunSnapshot once before every presentation owner consumes it', () => {
    const app = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');
    const feed = component('ChatFeed.tsx');
    const projection = component('chatFeedProjection.ts');
    const renderFactory = app.slice(
      app.indexOf('const renderChatFeed ='),
      app.indexOf('const renderChatFeed =') + 5000,
    );

    expect(feed).not.toContain('messages: ChatMessage[];');
    expect((app.match(/createChatFeedProjector\(/gu) ?? [])).toHaveLength(1);
    expect((app.match(/projectChatFeed\(/gu) ?? [])).toHaveLength(1);
    expect(feed).not.toContain('projectChatFeedState(');
    expect(feed).not.toContain('createChatFeedProjector(');
    expect(feed).toContain('const messages = chatFeedProjection.messageEnvelopes;');
    expect(feed).toContain('const runStatus = chatFeedProjection.status;');
    expect(feed).not.toContain('const messages = runSnapshot.messages;');
    expect(feed).not.toContain('const runStatus = runSnapshot.status;');
    expect(feed).not.toContain('runSnapshot.contextUsed');
    expect(feed).not.toContain('runSnapshot.contextWindow');
    expect(feed).not.toContain('runSnapshot.pendingChatQueue');
    expect(feed).not.toContain('runSnapshot.awaitingContinue');
    expect(feed).not.toMatch(/runSnapshot\.(?:shellSessionStatus|shellPoolBlockerRunIds|shellPoolBlockers|shellPoolQueuePosition|shellPoolQueueDepth|worktreeIsolation)/u);
    expect(feed).not.toMatch(/runSnapshot\./u);
    expect(renderFactory).not.toContain('messages={chatMessages}');
    expect(projection).not.toContain('legacyTerminalLogs');
    expect(feed).not.toContain('runSnapshot.terminalLogs');
    expect(projection).not.toMatch(/messages\?: readonly ChatMessage\[\]|transcript\?: ChatTranscriptTurn\[\]/u);
    expect(projection).not.toContain('snapshot.messages');
    expect(projection).toContain('snapshot.turns');
    expect(projection).not.toContain('transcriptOwner');
    expect(feed).not.toContain('const pendingApprovalMessage = useMemo');
    expect(feed).not.toContain('const pendingQuestionMessage = useMemo');
    expect(feed).not.toContain('let contextUsed = runSnapshot.contextUsed');
    expect(projection).toContain('pendingInteraction:');
    expect(projection).toContain('const activeInteraction = snapshot.activeState.pendingInteraction;');
    expect(projection).toContain('const messageEnvelopes = snapshot.messageEnvelopes;');
    expect(projection).toContain(
      'projectPendingInteraction(activeInteraction, awaitingHuman)',
    );
    expect(projection).not.toContain('projectPendingInteraction(snapshot.pendingInteraction');
    expect(projection).not.toContain('projectPendingInteraction(sourceMessages');
    expect(projection).toContain('contextUsage:');
    expect(projection).toContain('queuedPrompts:');
    expect(projection).toContain('latestUserPromptText:');
    expect(projection).toContain('shell: {');
    expect(projection).toContain('worktreeIsolation: snapshot.worktreeIsolation');
    expect(projection).toContain('commandActivity: {');
    expect(projection).toContain('timelineContentRevision:');
    expect(projection).toContain('latestTurnOutputFiles:');
    expect(feed).toContain('chatFeedProjection.latestUserPromptText');
    expect(feed).toContain('chatFeedProjection.timelineContentRevision');
    expect(feed).toContain('chatFeedProjection.latestTurnOutputFiles');
    expect(feed).not.toContain('chatFollowContentSignature(messages)');
    expect(feed).not.toContain("messages[index]?.agent === 'User'");
    expect(feed).not.toContain("messages[index]?.text ?? ''");
    expect(feed).not.toContain('last.filesChanged');
    expect(feed).not.toContain('chatFeedProjection.canonicalMessages');
  });

  it('groups fixed G2 turns once at the runtime adapter boundary', () => {
    const adapter = service('yunbaoRuntimeAdapter.ts');
    const decoder = service('clutchRuntimeDecoder.ts');
    const reducer = service('yunbaoRunSnapshotReducer.ts');
    const projection = component('chatFeedProjection.ts');

    expect(decoder).toContain("return 'assistant'");
    expect(decoder).toContain("return 'compaction'");
    expect(reducer).toContain("current?.origin === 'assistant'");
    expect(adapter).toContain('reduceYunbaoRunSnapshot(decodeClutchRuntime(state), previous)');
    expect(projection).toContain('projectTimelinePresentation(');
    expect(projection).not.toContain('projectChatTranscript');
  });

  it('owns compaction provenance in one compatibility boundary', () => {
    const owners = new Map([
      ['messageProvenance.ts', service('messageProvenance.ts')],
      ['yunbaoRuntimeAdapter.ts', service('yunbaoRuntimeAdapter.ts')],
      ['clutchStateUtils.ts', service('clutchStateUtils.ts')],
      ['chatFeedProjection.ts', component('chatFeedProjection.ts')],
    ]);

    expect(owners.get('messageProvenance.ts')).toContain(
      'export function isCompactionSummaryMessage',
    );
    expect(Array.from(owners.entries())
      .filter(([file, source]) => (
        file !== 'messageProvenance.ts'
        && /function isCompaction(?:Message|DigestMessage|SummaryMessage)/u.test(source)
      ))
      .map(([file]) => file)).toEqual([]);
  });

  it('owns legacy message provenance in one compatibility boundary', () => {
    const owners = new Map([
      ['messageProvenance.ts', service('messageProvenance.ts')],
      ['clutchStateUtils.ts', service('clutchStateUtils.ts')],
      ['workflowAgentSteps.ts', service('workflowAgentSteps.ts')],
      ['chatFeedProjection.ts', component('chatFeedProjection.ts')],
    ]);
    const provenance = owners.get('messageProvenance.ts') ?? '';

    expect(provenance).toContain('export function isLegacyOperationalMessage');
    expect(provenance).toContain('export function isFailedChatMessage');
    expect(provenance).toContain('export function legacyApprovalMergeKey');
    for (const [file, source] of owners) {
      if (file === 'messageProvenance.ts') continue;
      expect(source).not.toMatch(/function isPureOperationalMessage/u);
      expect(source).not.toMatch(/function isWorkflowStepMessageFailed/u);
      expect(source).not.toContain("message.badgeText?.includes('FAILED')");
      expect(source).not.toContain("message.badgeText?.includes('NEEDS')");
      expect(source).not.toContain("message.agent === 'Supervisor' && typeof approvalKey");
    }
  });

  it('materializes aggregate message order only at the runtime adapter boundary', () => {
    const adapter = service('yunbaoRuntimeAdapter.ts');
    const decoder = service('clutchRuntimeDecoder.ts');
    const activity = component('chat/activityProjection.ts');
    const activityRun = component('chat/ActivityRun.tsx');
    const structured = component('ChatMessageStructuredContent.tsx');

    expect(decoder).toContain('materializeDisplayMessages');
    expect(adapter).toContain('decodeClutchRuntime(state)');
    expect(activity).not.toContain('compatibilityBlocks');
    expect(activity).toContain('projectCanonicalActivity(');
    expect(activity).toContain('blocks: readonly YunbaoOrderedBlock[]');
    expect(activity).not.toContain('ChatMessage');
    expect(activity).not.toContain('message.contentBlocks');
    expect(activityRun).not.toContain('normalizeToolStepsForDisplay');
    expect(activityRun).not.toContain('reasoningContent');
    expect(structured).toContain("unit.type === 'activity'");
    expect(structured).toContain('items={unit.items}');
    expect(structured).toContain('<ActivityRun');
    expect(structured).not.toContain('AgentLiveActivity');
    expect(structured).not.toContain("import { AgentLiveActivity }");
    expect(structured).not.toContain('!activityProjection && !message.planCard');
    expect(service('agentActivitySteps.ts')).not.toContain('toolStepsFromActivityLogs');
    expect(component('chatFeedProjection.ts')).not.toContain('snapshot.terminalLogs');
  });

  it('forbids legacy structured-message fields in presentation owners', () => {
    const presentationOwners = new Map([
      ['chatFeedProjection.ts', component('chatFeedProjection.ts')],
      ['chat/activityProjection.ts', component('chat/activityProjection.ts')],
      ['chat/toolDiffDetail.ts', component('chat/toolDiffDetail.ts')],
    ]);
    // The canonical projection is allowed to *name* its own trailing view-model
    // fields (for example `structured.trailing.filesChanged`). What is forbidden
    // is reaching back into a transport/message envelope for the retired fields.
    const legacyStructuredField = /\b(?:message|envelope|snapshot)\.(?:planCard|questionCard|todoList|verificationReport|subtaskCards|bgJob|contentBlocks|filesChanged)\b/u;
    const legacyMessageSemanticField = /\bmessage\.(?:toolSteps|diffSummary|skillActivation)\b/u;

    for (const [file, source] of presentationOwners) {
      expect(source, file).not.toMatch(legacyStructuredField);
      expect(source, file).not.toMatch(legacyMessageSemanticField);
    }
    expect(component('chatFeedProjection.ts')).toContain(
      'projectCanonicalStructuredMessagePresentation(message.messageId, canonicalBlocks',
    );
  });

  it('uses canonical turns for references, exports, Notes and side-chat text actions', () => {
    const reference = service('conversationReference.ts');
    const markdown = service('sessionMarkdown.ts');
    const noteActions = service('chatNoteActions.ts');
    const input = component('ChatInputBar.tsx');
    const feed = component('ChatFeed.tsx');
    const app = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');

    expect(reference).toContain('turns: readonly YunbaoRunTurn[];');
    expect(reference).toContain('projectCanonicalConversationEntries(');
    expect(reference).not.toContain('ChatMessage');
    expect(reference).not.toMatch(/\.(?:planCard|questionCard|todoList|contentBlocks|filesChanged)\b/u);
    expect(markdown).toContain('turns: readonly YunbaoRunTurn[]');
    expect(markdown).not.toContain('ChatMessage');
    expect(noteActions).not.toContain('ChatMessage');
    expect(reference).toContain('loadConversationReferenceSnapshot(');
    expect(reference).toContain('turns: snapshot.turns');
    expect(input).toContain('loadConversationReferenceSnapshot({');
    expect(input).not.toContain('fetchYunbaoRunSnapshot');
    expect(input).not.toContain('YunbaoRunSnapshot');
    expect(input).not.toContain('snapshot.turns');
    expect(input).not.toContain('snapshot.messageEnvelopes');
    expect(input).not.toContain('messages: snapshot.messages');
    expect(feed).toContain('chatFeedProjection.conversationTextByMessageId');
    expect(feed).not.toContain('resolveWorkspaceNoteMessageText');
    expect(app).toContain('chatFeedProjection.canonicalTurns');
    expect(app).not.toContain('buildSessionMarkdown(sessionTitle, chatFeedProjection.canonicalMessages)');
  });

  it('keeps workflow status and the right panel on canonical run history', () => {
    const workflow = service('workflowAgentSteps.ts');
    const rightPanel = component('RightPanel.tsx');
    const app = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');

    expect(workflow).toContain("'messageEnvelopes' | 'turns'");
    expect(workflow).not.toContain('ChatMessage');
    expect(workflow).not.toContain('isFailedChatMessage');
    expect(rightPanel).not.toContain('ChatMessage');
    expect(rightPanel).toContain('messageEnvelopes?: readonly YunbaoMessageEnvelope[];');
    expect(rightPanel).toContain('canonicalTurns?: readonly YunbaoRunTurn[];');
    expect(app).not.toContain('const chatMessages = yunbaoRunSnapshot.messages;');
    expect(app).toContain('messageEnvelopes={chatFeedProjection.messageEnvelopes}');
    expect(app).toContain('canonicalTurns={chatFeedProjection.canonicalTurns}');
  });

  it('separates the Clutch decoder from the sole snapshot reducer without a second Store', () => {
    const adapter = service('yunbaoRuntimeAdapter.ts');
    const decoder = service('clutchRuntimeDecoder.ts');
    const reducer = service('yunbaoRunSnapshotReducer.ts');
    const driver = service('clutchYunbaoRuntimePort.ts');
    const projection = component('chatFeedProjection.ts');

    expect(decoder).toContain('ClutchState');
    expect(driver).toContain('ClutchState');
    expect(adapter).not.toMatch(/import type \{[^}]*\bClutchState\b/gu);
    expect(reducer).not.toMatch(/\bClutchState\b|\bChatMessage\b/u);
    expect(projection).not.toMatch(/\bClutchState\b|\bChatMessage\b/u);
    expect(reducer).toContain('activeState: {');
    expect(reducer).toContain('const turns = materializeTurns(');
    expect(decoder).not.toContain('activeState: {');
    expect(adapter).toContain('reduceYunbaoRunSnapshot(decodeClutchRuntime(state), previous)');
    for (const source of [decoder, reducer, adapter]) {
      expect(source).not.toMatch(/useSyncExternalStore|new WebSocket|\.subscribe\(/u);
    }
  });

  it('projects sealed ActivityRun units in projectChatFeedState instead of the renderer', () => {
    const feed = component('ChatFeed.tsx');
    const projection = component('chatFeedProjection.ts');
    const structured = component('ChatMessageStructuredContent.tsx');

    expect(projection).not.toContain('messageActivityById');
    expect(projection).toContain('messagePresentationById:');
    expect(projection).toContain('projectCanonicalActivity(blocks');
    expect(projection).toContain('projectCanonicalStructuredMessagePresentation(');
    expect(feed).toContain('presentation={timelineMessagePresentation.structured}');
    expect(feed).not.toContain('activityProjection=');
    expect(structured).not.toContain('projectMessageActivity(');
    expect(structured).toContain('presentation: ChatFeedStructuredMessagePresentation;');
    expect(structured).not.toMatch(/\bmessage\s*:/u);
    expect(structured).not.toContain('message.');
  });

  it('hosts sealed, live and Dock projections only from ChatFeed', () => {
    const chatFeed = component('ChatFeed.tsx');
    const dock = component('chat/ChatDock.tsx');

    expect(chatFeed.match(/<ChatMessageStructuredContent\b/gu)?.length ?? 0).toBeGreaterThan(0);
    expect(chatFeed).not.toContain('<ChatFeedLiveFrames');
    expect(chatFeed).toContain('presentation={row.orderedPresentation}');
    expect(chatFeed.match(/<ChatFeedWorkingIdentity\b/gu)).toHaveLength(1);
    expect(chatFeed.match(/<ChatDock\b/gu)).toHaveLength(1);
    expect(chatFeed).toContain('projection={chatFeedProjection.dock}');
    expect(chatFeed).not.toContain('jobs={bgJobs}');
    expect(chatFeed).not.toContain('todos={liveTodos}');
    expect(chatFeed).not.toContain('subtasks={liveSubtasks}');
    expect(chatFeed).not.toContain('outputFiles={dockOutputFiles}');
    expect(dock).toContain('projection: ChatDockStateProjection;');
    expect(dock).toContain('projection.pendingInteraction');
    expect(component('NotesMode.tsx')).not.toMatch(/<ChatMessageStructuredContent\b/u);
    expect(component('NotesMode.tsx')).not.toMatch(/<ChatDock\b/u);
  });

  it('routes structured evidence through the sealed or Dock owner', () => {
    const sealed = component('ChatMessageStructuredContent.tsx');
    const dock = component('chat/ChatDock.tsx');

    expect(sealed).toContain('<PlanPanel');
    expect(sealed).not.toContain('<PlanCardView');
    expect(sealed).not.toContain('<QuestionCardView');
    expect(dock).toContain('<QuestionCardView');
    expect(sealed).toContain('<VerificationReportCardView');
    expect(sealed).toContain('<TodoCard');
    expect(sealed).toContain('<ActivityRun');
    expect(sealed).not.toContain('<TasksPane');
    expect(sealed).not.toContain('<SubagentGrid');
    expect(dock).toContain('<TasksPane');
    expect(dock).toContain('<TodoCard');
    expect(dock).toContain('<SubagentGrid');
  });

  it('carries a G2 file line target through the canonical open-file chain', () => {
    const app = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');
    const feed = component('ChatFeed.tsx');
    const structured = component('ChatMessageStructuredContent.tsx');
    const activity = component('chat/ActivityRun.tsx');
    const filePreview = component('G2FilePreview.tsx');
    const rightPanel = component('RightPanel.tsx');

    expect(feed).toContain('onOpenWorkspaceFile?: OpenMessageFile;');
    expect(structured).toContain('renderHandlers?.onOpenExplicitPath');
    expect(structured).toContain("(path: string, line?: number) => onOpenWorkspaceFile(path, workspaceRunId, line, {kind:'cwd-assumed',path})");
    expect(activity).toContain('onOpenFile?: (path: string, line?: number) => void;');
    expect(app).toContain("const handleOpenWorkspaceFile = useCallback(async (path: string, owningRunId = sessionRunId, line?: number, resolution?: import('./services/workspacePathLinks').MessagePathResolution) =>");
    expect(app).toContain('onOpenWorkspaceFile={handleOpenWorkspaceFile}');
    expect(app).not.toContain('onOpenWorkspaceFile={(path, runId, line) => { void handleOpenWorkspaceFile(path, runId, line); }}');
    expect(app).toContain('openWorkspaceDetail(loadingTarget)');
    expect(app).toContain('workspacePanel.updateDetail(');
    expect(rightPanel).toContain('<G2FilePreview');
    expect(filePreview).toContain('data-preview-line={lineNumber}');
    expect(filePreview).not.toContain('scrollIntoView');
    expect(filePreview).toContain("target?.closest<HTMLElement>('.g2-file-preview-body')");
  });

  it('declares every product presentation route in the machine ledger', () => {
    expect(ledger.presentation_routes).toEqual({
      sealed_message: {
        owner: 'apps/desktop/src/components/ChatMessageStructuredContent.tsx',
        host: 'apps/desktop/src/components/ChatFeed.tsx',
      },
      live_activity: {
        owner: 'apps/desktop/src/components/ChatMessageStructuredContent.tsx',
        host: 'apps/desktop/src/components/ChatFeed.tsx',
      },
      command_activity_overview: {
        owner: 'apps/desktop/src/components/chat/CommandActivityOverview.tsx',
        host: 'apps/desktop/src/components/RightPanel.tsx',
      },
      dock_work: {
        owner: 'apps/desktop/src/components/chat/ChatDock.tsx',
        host: 'apps/desktop/src/components/ChatFeed.tsx',
      },
      assistant_identity: {
        owner: 'apps/desktop/src/components/chat/WorkingIndicator.tsx',
        host: 'apps/desktop/src/components/ChatFeedWorkingIdentity.tsx',
      },
      annotations: {
        owner: 'apps/desktop/src/components/chat/AnnotationsManagerPanel.tsx',
        host: 'apps/desktop/src/components/RightPanel.tsx',
      },
      annotation_selection: {
        owner: 'apps/desktop/src/components/chat/AnnotationAffordances.tsx',
        host: 'apps/desktop/src/components/ChatFeed.tsx',
      },
      annotation_composer: {
        owner: 'apps/desktop/src/components/ComposerAnnotationsPopover.tsx',
        host: 'apps/desktop/src/components/ChatInputBar.tsx',
      },
      message_selection: {
        owner: 'apps/desktop/src/components/chat/MessageSelectionToolbar.tsx',
        host: 'apps/desktop/src/components/ChatFeed.tsx',
      },
      side_chat: {
        owner: 'apps/desktop/src/components/ScratchDiscussionPanel.tsx',
        host: 'apps/desktop/src/components/RightPanel.tsx',
      },
      thinking_detail: {
        owner: 'apps/desktop/src/components/chat/ThinkingPanel.tsx',
        host: 'apps/desktop/src/components/RightPanel.tsx',
      },
      compaction_detail: {
        owner: 'apps/desktop/src/components/chat/ThinkingPanel.tsx',
        host: 'apps/desktop/src/components/RightPanel.tsx',
      },
      agent_detail: {
        owner: 'apps/desktop/src/components/chat/AgentDetailPanel.tsx',
        host: 'apps/desktop/src/components/RightPanel.tsx',
      },
      tool_diff_detail: {
        owner: 'apps/desktop/src/components/chat/ToolDiffPanel.tsx',
        host: 'apps/desktop/src/components/RightPanel.tsx',
      },
      diff_summary_detail: {
        owner: 'apps/desktop/src/components/chat/DiffSummaryDetailPanel.tsx',
        host: 'apps/desktop/src/components/RightPanel.tsx',
      },
      repository_diff_detail: {
        owner: 'apps/desktop/src/components/chat/RepositoryDiffPanel.tsx',
        host: 'apps/desktop/src/components/RightPanel.tsx',
      },
      file_detail: {
        owner: 'apps/desktop/src/components/G2FilePreview.tsx',
        host: 'apps/desktop/src/components/RightPanel.tsx',
      },
      handoff: {
        owner: 'apps/desktop/src/components/HandoffCard.tsx',
        host: 'apps/desktop/src/App.tsx',
      },
      handoff_detail: {
        owner: 'apps/desktop/src/components/HandoffDetailPanel.tsx',
        host: 'apps/desktop/src/components/RightPanel.tsx',
      },
      notes: {
        owner: 'apps/desktop/src/components/NotesMode.tsx',
        host: 'apps/desktop/src/App.tsx',
      },
      museum: {
        owner: 'apps/desktop/src/components/YunbaoFeaturePanel.tsx',
        host: 'apps/desktop/src/App.tsx',
      },
    });
  });

  it('keeps Notes on the canonical ChatFeed and removes the unreachable duplicate Notes renderer', () => {
    const notes = component('NotesMode.tsx');
    const featurePanel = component('YunbaoFeaturePanel.tsx');

    expect(notes).toContain('{chatPane}');
    expect(notes).not.toContain('clutchMarkUrl');
    expect(featurePanel).not.toContain("type Feature = 'museum' | 'cloudmap' | 'notes'");
    expect(featurePanel).not.toContain('listWorkspaceNotes');
    expect(featurePanel).not.toContain('function NotesView');
  });

  it('uses canonical message, thinking and G2 first-token primitives in side chat', () => {
    const scratch = component('ScratchDiscussionPanel.tsx');
    const messageSurface = component('chat/ConversationMessageSurface.tsx');

    expect(G2_LIVE_DIST_JS).toContain('__name:"SideChatPanel"');
    expect(G2_LIVE_DIST_JS).toContain('conversation.requesting');
    expect(G2_LIVE_DIST_JS).toContain('__name:"WorkingIndicator"');
    expect(scratch).toContain("import { ConversationMessageSurface }");
    expect(scratch).toContain("import { ThinkingBlock }");
    expect(scratch).toContain("import { WorkingIndicator }");
    expect(messageSurface).toContain("import { chatMessagePresentation }");
    expect(messageSurface).toContain('data-message-content');
    expect(messageSurface).toContain("'compact-user'");
    expect(messageSurface).toContain("'open-assistant'");
    expect(scratch).toContain("item.lifecycle === 'streaming'");
    expect(scratch).toContain('<WorkingIndicator');
    expect(scratch).not.toContain("import { YunbaoMascot }");
    expect(scratch).not.toContain('size={18}');
    expect(scratch).not.toMatch(/max-w-\[88%\]|bg-neutral-100|yunbao-thinking-breath/u);
  });

  it('does not keep an archived dispatch conversation as a second Timeline owner', () => {
    const app = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');
    const feed = component('ChatFeed.tsx');
    const overview = component('chat/CommandActivityOverview.tsx');

    expect(app).not.toContain('workspaceViewMode');
    expect(feed).not.toContain('TerminalDispatchHistoryFeed');
    expect(feed).not.toContain('TerminalOrchestraWorkspace');
    expect(overview).toContain('data-testid="overview-dispatch-log"');
    expect(overview).not.toContain('className="u-turn"');
    expect(overview).not.toContain('className="u-bub"');
  });

  it('parses Markdown blocks only in the shared G2 renderer', () => {
    const feed = component('ChatFeed.tsx');
    const renderer = component('chatContentRender.tsx');

    expect(renderer).toContain('parseMarkdownBlocks,');
    expect(renderer).toContain('renderCodeBlock?:');
    expect(renderer).toContain('renderNoteBlock?:');
    expect(feed).not.toContain('parseMarkdownBlocks');
    expect(feed).not.toContain('<ChatCodeBlock');
    expect(feed).not.toContain('<ChatMarkdownTable');
    expect(feed).not.toContain('export const renderMarkdown = renderChatMarkdown');
    expect(feed).toContain('renderCodeBlock:');
    expect(feed).toContain('renderNoteBlock:');
  });

  it('keeps inline Markdown images in the shared renderer and attachment markers in ChatFeed', () => {
    const feed = component('ChatFeed.tsx');
    const media = service('chatMediaContent.ts');
    const renderer = component('chatContentRender.tsx');

    expect(media).not.toContain('parseMarkdownImages');
    expect(media).not.toContain('MD_IMAGE_RE');
    expect(renderer).toContain('function ChatMarkdownImage');
    expect(feed).toContain('function ChatAttachmentImage');
    expect(feed).not.toContain('function ChatBubbleImage');
  });

  it('projects command execution through G2 ActivityRun, tool rows and Dock work owners', () => {
    const activity = component('chat/ActivityRun.tsx');
    const tool = component('toolRenderers/ToolStepRenderer.tsx');
    const dock = component('chat/ChatDock.tsx');

    expect(activity).toContain('data-testid="activity-run"');
    expect(tool).toContain('ToolLine');
    expect(dock).toContain('projection.jobs');
    expect(dock).toContain('foregroundShell');
    expect(`${activity}\n${tool}\n${dock}`).not.toContain('TerminalOrchestraWorkspace');
  });

  it('renders one source-ordered row list with one active/sealed assistant owner', () => {
    const feed = component('ChatFeed.tsx');
    const workingIdentity = component('ChatFeedWorkingIdentity.tsx');
    const projection = component('chatFeedProjection.ts');

    expect(feed).toContain('chatFeedProjection.presentationRows');
    expect(feed).not.toContain('chatFeedProjection.workingIndicatorAnchor');
    expect(feed).toContain('chatPresentationRows.map');
    expect(feed).not.toContain('timelineMessages.map');
    expect(feed).toContain('data-turn-id={turn.turnId}');
    expect(feed).toContain("turn.origin === 'assistant' ? 'a-msg is-assistant yunbao-chat-assistant-turn'");
    expect(feed).toContain('&& turn.footerVisible');
    expect(feed).toMatch(/ownsTurnFooter\s*&&\s*footerContentText\.trim\(\)/u);
    expect(projection).not.toContain("kind: 'before-message'");
    expect(projection).toContain('messageId: string');
    expect(projection).toContain('structured: ChatFeedStructuredMessagePresentation;');
    expect(projection).toContain('presentationRows');
    expect(projection).toContain("kind: 'turn'");
    expect(projection).toContain("kind: 'working'");
    expect(projection).toContain('orderedPresentation: ChatFeedStructuredMessagePresentation | null;');
    expect(projection).not.toContain("kind: 'message';");
    expect(projection).not.toContain("kind: 'live';");
    expect(feed).not.toContain('<ChatFeedLiveFrames');
    expect(feed).toContain('presentation={row.orderedPresentation}');
    expect(feed).toContain('<ChatFeedWorkingIdentity');
    expect(workingIdentity).toContain('data-reference-layout="trailing-working-identity"');
    expect(workingIdentity).toContain('data-chat-frame-surface="working-identity"');
    expect(workingIdentity).not.toContain('leading-working-identity');
    expect(workingIdentity).not.toContain('AgentChatAvatar');
    expect(workingIdentity).not.toContain('g2-live-external');
    expect(feed).not.toContain('external-agent-turn');
    expect(feed).not.toContain('isBuiltinAssistantAgent');
    expect(feed).not.toContain('userAvatar?: string;');
    expect(feed).not.toContain('currentUserChatAvatar');
  });

  it('keeps the live Yunbao identity out of the Composer surface', () => {
    const composer = component('ChatInputBar.tsx');
    const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8');

    expect(composer).not.toContain('yunbao-breathe-ring');
    expect(composer).not.toContain('yunbao-breathe-glow');
    expect(css).not.toContain('.yunbao-breathe-ring');
    expect(css).not.toContain('@keyframes yunbao-breathe-ring');
    expect(css).not.toContain('.yunbao-breathe-glow');
    expect(css).not.toContain('@keyframes yunbao-breathe-glow');
  });

  it('keeps product chrome on shared surfaces while preserving visualization colors as data', () => {
    const annotations = component('ComposerAnnotationsPopover.tsx');
    const handoff = component('HandoffCard.tsx');
    const featurePanel = component('YunbaoFeaturePanel.tsx');
    const files = component('FilesChangedChips.tsx');

    expect(annotations).toContain('g2-annotation-editor');
    expect(annotations).toContain("from './ui/Textarea'");
    expect(annotations).toContain('<Textarea');
    expect(handoff).toContain("from './ui/Textarea'");
    expect(handoff).toContain('<Textarea');
    expect(handoff).toContain('<Dialog');
    expect(handoff).not.toContain('<FullscreenModalOverlay');
    expect(handoff).not.toContain('yunbao-agent-logo');
    expect(handoff).not.toMatch(/\bbg-black\b|\bbg-white\b/u);
    expect(featurePanel).toContain('data-surface-kind="visualization"');
    expect(featurePanel).toContain('g2-museum-cover-action');
    expect(featurePanel).toContain('<IconButton');
    expect(featurePanel).not.toContain('yunbao-cover-action');
    expect(featurePanel).toContain("from './ui/Card'");
    expect(featurePanel).toContain("from './ui/EmptyState'");
    expect(featurePanel).not.toContain('yunbao-surface-card');
    expect(files).toContain('g2-output-row');
  });
});
