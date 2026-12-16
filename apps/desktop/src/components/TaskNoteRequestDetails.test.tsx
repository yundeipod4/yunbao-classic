import { describe, expect, it } from 'vitest';
import type { ModelInputComposition, ModelRequestMeasurement } from '@yunbao/workstation-shared-types';
import { compareInputSources } from './TaskNoteRequestDetails';

type Source = NonNullable<ModelInputComposition['sources']>['items'][number];
const source = (kind: Source['kind'], id: string, characters: number, messageIndex = 0): Source => ({ kind, id, characters, messageIndex });
const request = (sequence: number, items: Source[]): ModelRequestMeasurement => ({
  id: `request-${sequence}`, sequence, provider: 'fixture', model: 'model', purpose: 'chat', status: 'completed', attempts: [],
  inputComposition: { measurement: 'text_heuristic_v1', parts: [], unmeasuredBlocks: 0,
    sources: { items, omitted: 0, unattributedMessages: 0 } },
});

describe('retained request input source comparison', () => {
  it('does not double count nested components or treat new coverage as added input', () => {
    const before = request(1, [source('prompt_layer', 'rules', 80)]);
    const after = request(2, [{ ...source('prompt_layer', 'rules', 80), components: {
      items: [{ kind: 'rule_file', id: 'AGENTS.md', characters: 50, truncated: true }], omitted: 0,
    } }]);
    expect(compareInputSources(before, after)).toMatchObject({
      state: 'compared', beforeCharacters: 80, afterCharacters: 80, changes: [],
    });
  });
  it('compares actual IDs and sizes without using message positions or mutating requests', () => {
    const before = request(1, [source('message', 'u', 10), source('attachment', '/file', 20), source('task_record', 'selection', 30), source('tool_result', 'old-call', 5)]);
    const after = request(2, [source('task_record', 'selection', 60, 8), source('message', 'u', 10, 9), source('tool_result', 'new-call', 15)]);
    const original = structuredClone([before, after]);
    const result = compareInputSources(before, after);
    expect(result.state).toBe('compared');
    if (result.state !== 'compared') throw Error('comparison unavailable');
    expect(result.beforeCharacters).toBe(65);
    expect(result.afterCharacters).toBe(85);
    expect(result.changes.map(item => [item.kind, item.id, item.change])).toEqual([
      ['attachment', '/file', 'removed'], ['task_record', 'selection', 'changed'],
      ['tool_result', 'old-call', 'removed'], ['tool_result', 'new-call', 'added'],
    ]);
    expect([before, after]).toEqual(original);
  });

  it('keeps repeated inclusions while separating source kinds and ignoring reorder', () => {
    const before = request(1, [source('attachment', 'same', 10), source('attachment', 'same', 20), source('message', 'same', 30)]);
    const after = request(2, [source('message', 'same', 30, 9), source('attachment', 'same', 30, 10)]);
    const result = compareInputSources(before, after);
    if (result.state !== 'compared') throw Error('comparison unavailable');
    expect(result.changes).toEqual([{
      kind: 'attachment', id: 'same', change: 'changed',
      before: { count: 2, characters: 30 }, after: { count: 1, characters: 30 },
    }]);
    expect(compareInputSources(after, { ...after, id: 'next', sequence: 3, inputComposition: {
      ...after.inputComposition!, sources: { ...after.inputComposition!.sources!, items: [...after.inputComposition!.sources!.items].reverse() },
    } })).toMatchObject({ state: 'compared', changes: [] });
  });

  it('does not treat equal character sizes under different IDs as the same material', () => {
    const result = compareInputSources(request(1, [source('message', 'old', 4)]), request(2, [source('message', 'new', 4)]));
    if (result.state !== 'compared') throw Error('comparison unavailable');
    expect(result.changes.map(item => item.change)).toEqual(['removed', 'added']);
  });

  it('keeps role provenance without treating the layer size comparison as a role comparison', () => {
    const before = request(1, [{ ...source('prompt_layer', 'protocol', 80),
      role: { executionAgentId: 'execution', expertId: 'role-a', definitionUpdatedAt: 'version-a' } }]);
    const after = request(2, [{ ...source('prompt_layer', 'protocol', 80),
      role: { executionAgentId: 'execution', expertId: 'role-b', definitionUpdatedAt: 'version-b' } }]);
    const retained = structuredClone([before, after]);
    expect(compareInputSources(before, after)).toMatchObject({
      state: 'compared', changes: [], beforeCharacters: 80, afterCharacters: 80,
    });
    expect([before, after]).toEqual(retained);
  });

  it.each(['before', 'after'] as const)('declines missing or truncated %s sources', side => {
    const before = request(1, [source('message', 'u', 10)]);
    const after = request(2, []);
    const target = side === 'before' ? before : after;
    target.inputComposition!.sources!.omitted = 1;
    expect(compareInputSources(before, after)).toEqual({ state: 'unavailable', reason: 'truncated' });
    delete target.inputComposition!.sources;
    expect(compareInputSources(before, after)).toEqual({ state: 'unavailable', reason: 'missing' });
  });

  it('does not compare unrelated purposes, replayed identities or invalid order', () => {
    const before = request(1, []);
    expect(compareInputSources(undefined, before)).toEqual({ state: 'unavailable', reason: 'first' });
    expect(compareInputSources(before, { ...request(2, []), purpose: 'task_record_update' })).toEqual({ state: 'unavailable', reason: 'purpose' });
    expect(compareInputSources(before, { ...request(2, []), id: before.id })).toEqual({ state: 'unavailable', reason: 'order' });
    expect(compareInputSources(request(3, []), before)).toEqual({ state: 'unavailable', reason: 'order' });
  });

  it('retains uncovered messages, sequence gaps and model changes without inventing their causes', () => {
    const before = request(1, []);
    const after = request(4, [source('attachment', '/source', 5)]);
    before.inputComposition!.sources!.unattributedMessages = 2;
    after.inputComposition!.sources!.unattributedMessages = 3;
    after.model = 'another-model';
    expect(compareInputSources(before, after)).toMatchObject({
      state: 'compared', beforeCharacters: 0, afterCharacters: 5,
      untrackedBefore: 2, untrackedAfter: 3, missingRequests: 2, modelChanged: true,
    });
  });

  it('keeps all bounded changes available for paged disclosure', () => {
    const before = request(1, Array.from({ length: 128 }, (_, i) => source('message', `old-${i}`, i)));
    const after = request(2, Array.from({ length: 128 }, (_, i) => source('message', `new-${i}`, i)));
    const result = compareInputSources(before, after);
    if (result.state !== 'compared') throw Error('comparison unavailable');
    expect(result.changes).toHaveLength(256);
    expect(result.beforeCharacters).toBe(result.afterCharacters);
  });
});
