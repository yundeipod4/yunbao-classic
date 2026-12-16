import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadModelVerifyState, saveModelVerifyResult } from './modelsApi';

describe('model connection probe receipts', () => {
  beforeEach(() => {
    const values = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('retains connection-only evidence without making the model failed or ready', () => {
    expect(saveModelVerifyResult('probe', true, 'Generation not verified', false)).toBe('connected');
    expect(loadModelVerifyState()).toEqual({
      verifyByModel: { probe: 'connected' },
      verifyMessageByModel: { probe: 'Generation not verified' },
    });
  });

  it('keeps a complete response, legacy success and actual failure distinct', () => {
    saveModelVerifyResult('complete', true, 'ok', true);
    saveModelVerifyResult('legacy', true, 'ok');
    saveModelVerifyResult('failed', false, 'unauthorized');
    expect(loadModelVerifyState().verifyByModel).toEqual({
      complete: 'ok', legacy: 'ok', failed: 'failed',
    });
    saveModelVerifyResult('complete', true, 'limited', false);
    saveModelVerifyResult('legacy', false, 'unreachable');
    expect(loadModelVerifyState().verifyByModel).toEqual({
      complete: 'connected', legacy: 'failed', failed: 'failed',
    });
  });
});
