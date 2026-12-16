import { describe, expect, it } from 'vitest';
import {
  resolveAgentTypeFromDispatchTarget,
  findLaneIdForAgentType,
  collectHandoffLaneTranscripts,
  findLaneForDispatchSource,
  findLaneForDispatchTarget,
  isDispatchEntryTargetPending,
  parseInputAgentMention,
  resolveAgentFromDispatchTarget,
  resolveDispatchTargetAgent,
  removeLeadingInputMention,
  switchInputAgent,
  resolvePtyInjectWarmupMs,
  isPtyOutputReadyForInject,
  buildOptimisticDispatchEntry,
  buildHandoffSendToBarText,
  mergeDispatchLogs,
  OPTIMISTIC_DISPATCH_ID_PREFIX,
  orchestratorInputHasUserTask,
  isHandoffDispatchEntry,
  shouldWaitForHandoffSummary,
} from './commandDispatchUtils';
import type { PtyLane } from '../types';

it('does not show a cancelled CLI delivery as still starting', () => {
  expect(isDispatchEntryTargetPending({id:'cancelled', step_status:'cancelled'} as any, [], null, () => '')).toBe(false);
});

it('removes only the exact generated workflow prefix and retains manual content', () => {
  expect(removeLeadingInputMention('@Flow Name 正文\n@保留引用', 'Flow Name')).toBe('正文\n@保留引用');
  expect(removeLeadingInputMention('人工正文 @Flow Name 不删除', 'Flow Name')).toBe('人工正文 @Flow Name 不删除');
  expect(removeLeadingInputMention('@Flow Names 不删除', 'Flow Name')).toBe('@Flow Names 不删除');
});

const sampleLane = (overrides: Partial<PtyLane> = {}): PtyLane => ({
  lane_id: 'lane_a',
  agent_type: 'claude-cli',
  label: 'Task',
  status: 'running',
  focused: true,
  collapsed: false,
  run_id: 'run_1',
  ...overrides,
});

describe('commandDispatchUtils', () => {
  it('only replaces the current leading route when selecting a different agent', () => {
    expect(switchInputAgent('', '原助手', '新助手')).toBe('@新助手 ');
    expect(switchInputAgent('@原助手  补一份\n@file.log', '原助手', '新助手')).toBe('@新助手  补一份\n@file.log');
    expect(switchInputAgent('@Flow A 后续补充', 'Flow A', '新助手')).toBe('@新助手 后续补充');
    for (const body of ['@原助手组 内容', '正文 @原助手 文件', '/skill:paper\n正文', '  用户原文\n', '@文件 项目']) {
      expect(switchInputAgent(body, '原助手', '新助手')).toBe(body);
    }
  });
  it('resolves @OpenCode to the configured agent via dispatchTarget when name differs', () => {
    const agents = [
      { id: 'oc-1', name: 'Opencode', dispatchTarget: 'OpenCode' },
      { id: 'oc-2', name: 'Opencode2', dispatchTarget: 'OpenCode' },
    ];
    expect(parseInputAgentMention('@OpenCode 总结项目', agents)).toEqual({
      agentId: 'oc-1',
      name: 'Opencode',
    });
    expect(parseInputAgentMention('@Opencode2 继续', agents)).toEqual({
      agentId: 'oc-2',
      name: 'Opencode2',
    });
  });

  it('resolves canonical dispatch target when only one agent matches', () => {
    const agents = [{ id: 'oc-2', name: 'Opencode2', dispatchTarget: 'OpenCode' }];
    expect(parseInputAgentMention('@OpenCode 总结项目', agents)).toEqual({
      agentId: 'oc-2',
      name: 'Opencode2',
    });
    expect(resolveAgentFromDispatchTarget('OpenCode', agents)).toEqual({
      agentId: 'oc-2',
      name: 'Opencode2',
    });
  });

  it('resolves @Mimo via dispatch target', () => {
    const agents = [{ id: 'mimo-1', name: 'Mimo', dispatchTarget: 'Mimo' }];
    expect(parseInputAgentMention('@Mimo 你好', agents)).toEqual({
      agentId: 'mimo-1',
      name: 'Mimo',
    });
  });

  it('does not guess when multiple agents share the same dispatch target', () => {
    const agents = [
      { id: 'oc-1', name: 'Alpha', dispatchTarget: 'OpenCode' },
      { id: 'oc-2', name: 'Beta', dispatchTarget: 'OpenCode' },
    ];
    expect(parseInputAgentMention('@OpenCode task', agents)).toBeNull();
    expect(resolveAgentFromDispatchTarget('OpenCode', agents)).toBeNull();
  });

  it('resolves dispatch target from footer selection when @OpenCode is ambiguous', () => {
    const agents = [
      { id: 'oc-1', name: 'Opencode', dispatchTarget: 'OpenCode' },
      { id: 'oc-2', name: 'Opencode2', dispatchTarget: 'OpenCode' },
    ];
    expect(
      resolveDispatchTargetAgent('@OpenCode task', 'OpenCode', agents, 'oc-2'),
    ).toEqual({ agentId: 'oc-2', name: 'Opencode2' });
  });

  it('finds opencode source lane by configured agent name', () => {
    const lanes = [
      sampleLane({
        lane_id: 'lane_oc1',
        agent_type: 'opencode-cli',
        configured_agent_id: 'oc-1',
        configured_agent_name: 'Opencode',
      }),
      sampleLane({
        lane_id: 'lane_oc2',
        agent_type: 'opencode-cli',
        configured_agent_id: 'oc-2',
        configured_agent_name: 'Opencode2',
      }),
    ];
    expect(findLaneForDispatchSource(lanes, 'Opencode2')?.lane_id).toBe('lane_oc2');
  });

  it('resolves dispatch target from preview for graph syntax (@Target from @Source)', () => {
    const agents = [
      { id: 'claude-1', name: 'Claude Code', dispatchTarget: 'Claude Code' },
      { id: 'codex-1', name: 'Codex CLI', dispatchTarget: 'Codex CLI' },
    ];
    const text = '@Codex CLI from @Claude Code：继续';
    expect(
      resolveDispatchTargetAgent(text, 'Codex CLI', agents, 'claude-1'),
    ).toEqual({ agentId: 'codex-1', name: 'Codex CLI' });
  });

  it('uses preview target for graph handoff when footer selected agent is the source', () => {
    const agents = [
      { id: 'claude-1', name: 'Claude Code', dispatchTarget: 'Claude Code' },
      { id: 'oc-1', name: 'Opencode', dispatchTarget: 'OpenCode' },
    ];
    const text = '@Claude Code from @Opencode 总结成一句话';
    expect(
      resolveDispatchTargetAgent(text, 'Claude Code', agents, 'oc-1'),
    ).toEqual({ agentId: 'claude-1', name: 'Claude Code' });
  });

  it('collects handoff transcripts for source lanes', () => {
    const lanes = [
      sampleLane({ lane_id: 'lane_claude', agent_type: 'claude-cli' }),
      sampleLane({ lane_id: 'lane_oc', agent_type: 'opencode-cli' }),
    ];
    expect(findLaneForDispatchSource(lanes, 'Claude Code')?.lane_id).toBe('lane_claude');
    const transcripts = collectHandoffLaneTranscripts(
      ['Claude Code'],
      lanes,
      (laneId) => (laneId === 'lane_claude' ? 'summary output' : ''),
      'OpenCode',
    );
    expect(transcripts).toEqual([
      { lane_id: 'lane_claude', agent: 'Claude Code', transcript: 'summary output' },
    ]);
  });

  it('falls back to all upstream lanes when source chips miss', () => {
    const lanes = [
      sampleLane({ lane_id: 'lane_claude', agent_type: 'claude-cli' }),
      sampleLane({ lane_id: 'lane_oc', agent_type: 'opencode-cli' }),
    ];
    const transcripts = collectHandoffLaneTranscripts(
      ['工作区'],
      lanes,
      (laneId) => (laneId === 'lane_claude' ? 'summary output' : ''),
      'OpenCode',
    );
    expect(transcripts).toEqual([
      { lane_id: 'lane_claude', agent: 'Claude Code', transcript: 'summary output' },
    ]);
  });

  it('detects a real user task after an optional agent mention', () => {
    const agents = [{ id: 'a1', name: 'Claude Code', dispatchTarget: 'Claude Code' }];
    expect(orchestratorInputHasUserTask('', agents)).toBe(false);
    expect(orchestratorInputHasUserTask('@Claude Code ', agents)).toBe(false);
    expect(orchestratorInputHasUserTask('@Claude Code fix the bug', agents)).toBe(true);
    expect(orchestratorInputHasUserTask('summarize the repo', agents)).toBe(true);
  });

  it('detects handoff vs first-round switch dispatch entries', () => {
    expect(
      isHandoffDispatchEntry({
        dispatch_mode: 'switch',
        handoff_file: '',
        handoff_path: '',
      }),
    ).toBe(false);
    expect(
      isHandoffDispatchEntry({
        dispatch_mode: 'handoff',
        handoff_file: 'handoff-a→b.md',
        handoff_path: '.clutch/handoffs/handoff-a→b.md',
      }),
    ).toBe(true);
  });

  it('resolves dispatch target display names to agent types and lanes', () => {
    expect(resolveAgentTypeFromDispatchTarget('OpenCode')).toBe('opencode-cli');
    expect(resolveAgentTypeFromDispatchTarget('Codex CLI')).toBe('codex-cli');
    expect(resolveAgentTypeFromDispatchTarget('Cursor')).toBe('cursor-cli');
    const lanes = [
      sampleLane({ lane_id: 'lane_oc', agent_type: 'opencode-cli' }),
      sampleLane({ lane_id: 'lane_done', agent_type: 'claude-cli', status: 'completed' }),
    ];
    expect(findLaneIdForAgentType(lanes, 'opencode-cli')).toBe('lane_oc');
    expect(findLaneIdForAgentType(lanes, 'claude-cli')).toBeNull();
  });

  it('uses longer PTY inject warmup for OpenCode TUIs', () => {
    expect(resolvePtyInjectWarmupMs('claude-cli')).toBe(1500);
    expect(resolvePtyInjectWarmupMs('opencode-cli')).toBe(2800);
    expect(resolvePtyInjectWarmupMs('antigravity-cli')).toBe(3200);
    expect(resolvePtyInjectWarmupMs('ollama-cli')).toBe(3500);
    expect(resolvePtyInjectWarmupMs('opencode-cli', { attempt: 1 })).toBe(1200);
    expect(resolvePtyInjectWarmupMs('opencode-cli', { isHandoff: true })).toBe(3200);
  });

  it('detects agy and ollama PTY output ready for inject', () => {
    expect(isPtyOutputReadyForInject('antigravity-cli', 'Antigravity CLI 1.0\n? for shortcuts')).toBe(true);
    expect(isPtyOutputReadyForInject('antigravity-cli', 'booting…')).toBe(false);
    expect(isPtyOutputReadyForInject('ollama-cli', '>>> hello')).toBe(true);
    expect(isPtyOutputReadyForInject('claude-cli', 'x'.repeat(24))).toBe(false);
    expect(isPtyOutputReadyForInject('claude-cli', '> Ask a question')).toBe(true);
    expect(isPtyOutputReadyForInject('codex-cli', '> Write tests for this project')).toBe(true);
    expect(isPtyOutputReadyForInject('mimo-cli', '输入消息')).toBe(true);
    expect(isPtyOutputReadyForInject('dummy-cli', 'x'.repeat(24))).toBe(true);
  });

  it('builds optimistic handoff dispatch entry from preview', () => {
    const entry = buildOptimisticDispatchEntry({
      prompt: '@Claude Code from @OpenCode review summary',
      preview: {
        sources: ['OpenCode'],
        target: 'Claude Code',
        task: 'review summary',
        handoff_path: 'handoffs/pending.md',
        handoff_file: 'pending.md',
        file_refs: [],
        input_mode: 'graph',
        dispatch_mode: 'handoff',
        chips: [],
      },
      activeSources: ['OpenCode'],
      targetLabel: 'Claude Code',
    });
    expect(entry.id.startsWith(OPTIMISTIC_DISPATCH_ID_PREFIX)).toBe(true);
    expect(entry.sources_label).toBe('OpenCode');
    expect(entry.target).toBe('Claude Code');
    expect(entry.dispatch_mode).toBe('handoff');
    expect(entry.handoff_file).toBe('pending.md');
  });

  it('builds handoff send-to-bar text with graph file reference', () => {
    expect(
      buildHandoffSendToBarText({
        target: 'Claude Code',
        sourcesLabel: 'OpenCode',
        handoffFile: '20260703-Opencode-ClaudeCode.md',
        inputMode: 'graph',
      }),
    ).toBe('@Claude Code from @OpenCode @20260703-Opencode-ClaudeCode.md');
  });

  it('uses longer warmup for ollama PTY inject', () => {
    expect(resolvePtyInjectWarmupMs('ollama-cli', { isHandoff: true, attempt: 0 })).toBe(4500);
    expect(resolvePtyInjectWarmupMs('ollama-cli', { attempt: 0 })).toBe(3500);
  });

  it('detects dispatch target pending from PTY status, not lane booting label', () => {
    const entry = {
      id: 'd1',
      time: '10:00',
      sources_label: 'OpenCode',
      target: 'Ollama',
      prompt: 'task',
      handoff_file: '',
      handoff_path: '',
      lane_sessions: [{ lane_id: 'lane_b', label: 'Ollama', agent_type: 'ollama-cli', cli_session_id: 's1' }],
    };
    const bootingLane = sampleLane({
      lane_id: 'lane_b',
      agent_type: 'ollama-cli',
      status: 'booting',
      configured_agent_name: 'Ollama',
    });
    expect(isDispatchEntryTargetPending(entry, [bootingLane], null, () => '')).toBe(true);
    expect(isDispatchEntryTargetPending(entry, [bootingLane], null, () => 'booting')).toBe(true);
    expect(isDispatchEntryTargetPending(entry, [bootingLane], null, () => 'ready')).toBe(false);
    expect(
      isDispatchEntryTargetPending(
        entry,
        [sampleLane({ lane_id: 'lane_b', agent_type: 'ollama-cli', status: 'running', configured_agent_name: 'Ollama' })],
        null,
        () => 'ready',
      ),
    ).toBe(false);
  });

  it('uses the server dispatch step state as the pending authority', () => {
    const lane = sampleLane({ lane_id: 'lane_b', status: 'running' });
    const entry = {
      id: 'd-step',
      time: '10:00',
      sources_label: 'Claude Code',
      target: 'OpenCode',
      prompt: 'continue',
      handoff_file: 'handoff.md',
      handoff_path: '.clutch/handoffs/handoff.md',
      step_status: 'generating_handoff' as const,
      lane_sessions: [
        { lane_id: 'lane_b', label: 'OpenCode', agent_type: 'opencode-cli', cli_session_id: 's1' },
      ],
    };

    expect(isDispatchEntryTargetPending(entry, [lane], null, () => 'ready')).toBe(true);
    expect(
      isDispatchEntryTargetPending(
        { ...entry, step_status: 'done' },
        [lane],
        null,
        () => 'ready',
      ),
    ).toBe(false);
  });

  it('does not inject a handoff prompt before its summary is ready', () => {
    const pending = {
      lane_id: 'lane_b',
      prompt: 'continue',
      handoff_path: '.clutch/handoffs/handoff.md',
    };
    const entry = {
      id: 'd-handoff',
      time: '10:00',
      sources_label: 'Claude Code',
      target: 'OpenCode',
      prompt: 'continue',
      handoff_file: 'handoff.md',
      handoff_path: pending.handoff_path,
      step_status: 'generating_handoff' as const,
    };

    expect(shouldWaitForHandoffSummary(pending, [entry])).toBe(true);
    expect(
      shouldWaitForHandoffSummary(pending, [
        { ...entry, step_status: 'opening_terminal' },
      ]),
    ).toBe(false);
  });

  it('resolves dispatch target lane from lane_sessions', () => {
    const lanes = [
      sampleLane({ lane_id: 'lane_b', agent_type: 'ollama-cli', configured_agent_name: 'Ollama' }),
    ];
    const lane = findLaneForDispatchTarget(lanes, 'Ollama', [
      { lane_id: 'lane_b', label: 'Ollama', agent_type: 'ollama-cli', cli_session_id: 's1' },
    ]);
    expect(lane?.lane_id).toBe('lane_b');
  });

  it('replaces optimistic dispatch row when server confirms same prompt', () => {
    const optimistic = buildOptimisticDispatchEntry({
      prompt: 'task text',
      preview: {
        sources: ['OpenCode'],
        target: 'Claude Code',
        task: 'task',
        handoff_path: 'handoffs/a.md',
        handoff_file: 'a.md',
        file_refs: [],
        input_mode: 'graph',
        dispatch_mode: 'handoff',
        chips: [],
      },
      activeSources: ['OpenCode'],
      targetLabel: 'Claude Code',
    });
    const current = [optimistic];
    const server = [{
      id: 'dispatch_server_1',
      time: '02:17',
      sources_label: 'OpenCode',
      target: 'Claude Code',
      prompt: 'task text',
      handoff_file: 'a.md',
      handoff_path: 'handoffs/a.md',
      input_mode: 'graph' as const,
      dispatch_mode: 'handoff' as const,
    }];
    const merged = mergeDispatchLogs(current, server);
    expect(merged).toHaveLength(1);
    expect(merged[0].id).toBe('dispatch_server_1');
  });
});
