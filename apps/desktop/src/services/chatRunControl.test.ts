import { describe, expect, it } from 'vitest';
import { resolvePlainChatControl } from './chatRunControl';

describe('resolvePlainChatControl', () => {
  it('allows Stop retry after cleanup failure or reconnect without enabling Continue', () => {
    expect(resolvePlainChatControl({
      isRunning: true, isPlainLlmChat: true, stopPending: false,
      awaitingContinue: true, canContinue: true,
    })).toBe('stop');
    expect(resolvePlainChatControl({
      isRunning: true, isPlainLlmChat: true, stopPending: true,
      awaitingContinue: true, canContinue: true,
    })).toBe('stopping');
  });
  it('moves Stop through stopping to Continue using canonical runner state', () => {
    expect(resolvePlainChatControl({
      isRunning: true,
      isPlainLlmChat: true,
      stopPending: false,
      awaitingContinue: false,
      canContinue: true,
    })).toBe('stop');
    expect(resolvePlainChatControl({
      isRunning: true,
      isPlainLlmChat: true,
      stopPending: true,
      awaitingContinue: false,
      canContinue: true,
    })).toBe('stopping');
    expect(resolvePlainChatControl({
      isRunning: false,
      isPlainLlmChat: true,
      stopPending: false,
      awaitingContinue: true,
      canContinue: true,
    })).toBe('continue');
  });

  it('keeps the normal send control outside plain-chat run control states', () => {
    expect(resolvePlainChatControl({
      isRunning: false,
      isPlainLlmChat: true,
      stopPending: false,
      awaitingContinue: false,
      canContinue: true,
    })).toBe('send');
    expect(resolvePlainChatControl({
      isRunning: true,
      isPlainLlmChat: false,
      stopPending: false,
      awaitingContinue: false,
      canContinue: true,
    })).toBe('send');
  });
});
