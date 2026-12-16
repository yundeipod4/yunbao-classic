import { describe, expect, it } from 'vitest';

describe('artifact job timing', () => {
  it('derives the polling deadline from the backend stream budget plus grace', async () => {
    const api = await import('./yunbaoApi') as Record<string, unknown>;
    const deadline = api.artifactJobDeadlineMs;

    expect(deadline).toBeTypeOf('function');
    if (typeof deadline !== 'function') return;
    expect(deadline(1_000, 540)).toBe(601_000);
  });
});
