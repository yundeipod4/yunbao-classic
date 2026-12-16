import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TaskNoteMaterial } from '../types';
vi.mock('./sidecarUrl', () => ({ sidecarHttpUrl: (path: string) => path, sidecarFetch: vi.fn() }));
import { sidecarFetch } from './sidecarUrl';
import { generateHandoffSummary } from './runApi';

beforeEach(() => vi.resetAllMocks());
describe('explicit handoff request', () => {
  it('carries explicit material, model and cancellation without losing the package', async () => {
    const material = { kind: 'experience' } as TaskNoteMaterial;
    const signal = new AbortController().signal;
    const response = { summary: '【任务计划】核验', package: '{"summary":{"plan":"核验"}}' };
    vi.mocked(sidecarFetch).mockResolvedValue(Response.json(response));
    expect(await generateHandoffSummary('source', { modelId: 'chosen', material, signal })).toEqual(response);
    expect(sidecarFetch).toHaveBeenCalledExactlyOnceWith('/api/yunbao/handoff/summary', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
      body: JSON.stringify({ run_id: 'source', model_id: 'chosen', task_note_materials: [material] }),
    });
  });
  it('does not downgrade selected material to plain text or hide model errors', async () => {
    vi.mocked(sidecarFetch).mockResolvedValueOnce(Response.json({ summary: 'plain' }));
    await expect(generateHandoffSummary('source', { modelId: 'chosen', material: {} as TaskNoteMaterial })).rejects.toThrow('材料');
    vi.mocked(sidecarFetch).mockResolvedValueOnce(Response.json({ detail: { message_zh: '额度不足' } }, { status: 503 }));
    await expect(generateHandoffSummary('source', { modelId: 'chosen' })).rejects.toThrow('额度不足');
  });
});
