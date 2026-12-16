import { afterEach, describe, expect, it, vi } from 'vitest';

import { clutchStore } from './clutchState';
import {
  approvalDecisionForRun,
  undoLatestConversationTurn,
} from './yunbaoRuntimeCommands';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Yunbao human-decision command adapter', () => {
  it('normalizes workflow approvals while preserving scoped MCP approvals', () => {
    expect(approvalDecisionForRun('workflow-review', 'once')).toBe('approve');
    expect(approvalDecisionForRun('workflow-review', 'session')).toBe('approve');
    expect(approvalDecisionForRun('', 'once')).toBe('approve_once');
    expect(approvalDecisionForRun('', 'session')).toBe('approve_session');
  });
});

describe('fixed G2 latest-turn undo command', () => {
  it('replaces local runtime state only after the guarded server undo succeeds', async () => {
    const remoteState = {
      ...clutchStore.getSnapshot(),
      run_id: 'run-edit',
      status: 'idle' as const,
      messages: [
        { id: 'user-previous', agent: 'User', text: '上一轮' },
        { id: 'assistant-previous', agent: '云宝助手', text: '上一轮回复' },
      ],
    };
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      undone: true,
      undone_turns: 1,
      removed_message_ids: ['user-latest', 'assistant-latest'],
      state: remoteState,
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }));
    vi.stubGlobal('fetch', fetchMock);
    clutchStore.replaceState({ ...clutchStore.getSnapshot(), run_id: 'run-edit' });
    const replaceState = vi.spyOn(clutchStore, 'replaceState');

    const result = await undoLatestConversationTurn('run-edit', 'user-latest');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toMatch(/\/api\/yunbao\/chat\/undo$/u);
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
      run_id: 'run-edit',
      message_id: 'user-latest',
      count: 1,
    });
    expect(replaceState).toHaveBeenCalledWith(remoteState);
    expect(result).toEqual({
      undoneTurns: 1,
      removedMessageIds: ['user-latest', 'assistant-latest'],
    });
  });

  it('does not mutate the local projection when the server rejects a stale edit target', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
      detail: { message: '最新消息已变化，请重试' },
    }), {
      status: 409,
      headers: { 'Content-Type': 'application/json' },
    })));
    const replaceState = vi.spyOn(clutchStore, 'replaceState');

    await expect(undoLatestConversationTurn('run-edit', 'stale-user'))
      .rejects.toThrow('最新消息已变化，请重试');
    expect(replaceState).not.toHaveBeenCalled();
  });
});
