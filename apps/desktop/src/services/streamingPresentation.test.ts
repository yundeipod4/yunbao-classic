import { describe, expect, it } from 'vitest';

import {
  resolveStreamingTextState,
  shouldShowLiveWorking,
} from './streamingPresentation';

describe('streaming presentation', () => {
  it('keeps Working visible while a plain-chat run emits assistant narration', () => {
    expect(shouldShowLiveWorking({
      isRunning: true,
      isPlainLlmChat: true,
      showWorkflowThinking: false,
    })).toBe(true);
  });

  it('hides Working only when the run has stopped', () => {
    expect(shouldShowLiveWorking({
      isRunning: false,
      isPlainLlmChat: true,
      showWorkflowThinking: false,
    })).toBe(false);
  });

  it('ports the reference cumulative text-node state machine without replaying settled text', () => {
    expect(resolveStreamingTextState({
      nextContent: '你好',
      persistedContent: '你',
      currentState: { settledContent: '你', streamedDelta: '' },
      streamingEnabled: true,
    })).toEqual({
      settledContent: '你',
      streamedDelta: '好',
      appended: true,
    });

    expect(resolveStreamingTextState({
      nextContent: '你好，云宝',
      persistedContent: '你好',
      currentState: { settledContent: '你', streamedDelta: '好' },
      streamingEnabled: true,
    })).toEqual({
      settledContent: '你好',
      streamedDelta: '，云宝',
      appended: true,
    });
  });

  it('settles rewrites and non-streaming replies immediately', () => {
    expect(resolveStreamingTextState({
      nextContent: '改写后的内容',
      persistedContent: '旧内容',
      currentState: { settledContent: '旧内容', streamedDelta: '' },
      streamingEnabled: true,
    })).toEqual({
      settledContent: '改写后的内容',
      streamedDelta: '',
      appended: false,
    });

    expect(resolveStreamingTextState({
      nextContent: '一次完成',
      currentState: { settledContent: '', streamedDelta: '' },
      streamingEnabled: false,
    })).toEqual({
      settledContent: '一次完成',
      streamedDelta: '',
      appended: false,
    });
  });
});
