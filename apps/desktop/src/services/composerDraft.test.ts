import { describe, expect, it, vi } from 'vitest';
import { readComposerDraft, subscribeComposerDraft, updateComposerDraft } from './composerDraft';

describe('Composer text, materials and unsent role share one run-scoped draft', () => {
  it('keeps an unacknowledged expert submit identity with its original session draft', () => {
    const attempt = { key: 'research-draft', id: 'research-user', delivery: 'submit' as const };
    updateComposerDraft('research-submit', draft => ({ ...draft, inputValue: '检查环境', inputAttempt: attempt }));
    for (let index = 0; index < 45; index += 1) {
      updateComposerDraft(`submit-other-${index}`, draft => ({ ...draft, inputValue: 'another session' }));
    }
    expect(readComposerDraft('research-submit').inputAttempt).toBe(attempt);
    expect(readComposerDraft('research-submit').inputValue).toBe('检查环境');
    updateComposerDraft('research-submit', draft => ({ ...draft, inputAttempt: undefined }));
    expect(readComposerDraft('research-submit').inputValue).toBe('检查环境');
  });
  it('distinguishes typing the same text again from the draft awaiting its receipt', () => {
    updateComposerDraft('retyped', draft => ({ ...draft, inputValue: 'same' }));
    const original = readComposerDraft('retyped');
    updateComposerDraft('retyped', draft => ({ ...draft, inputValue: '' }));
    updateComposerDraft('retyped', draft => ({ ...draft, inputValue: 'same' }));
    expect(readComposerDraft('retyped').textRevision).not.toBe(original.textRevision);
    const typed = readComposerDraft('retyped');
    updateComposerDraft('retyped', draft => ({ ...draft, inputAttempt: { key: 'same', id: 'old', delivery: 'submit' } }));
    expect(readComposerDraft('retyped').textRevision).toBe(typed.textRevision);
  });
  it('retains an unresolved ordinary send identity across editing and draft eviction', () => {
    updateComposerDraft('pending-send', draft => ({ ...draft, inputValue: 'A',
      inputAttempt: { key: 'original', id: 'request-send', delivery: 'submit' } }));
    updateComposerDraft('pending-send', draft => ({ ...draft, inputValue: 'B' }));
    for (let index = 0; index < 45; index += 1) {
      updateComposerDraft(`send-ordinary-${index}`, draft => ({ ...draft, inputValue: 'ordinary' }));
    }
    expect(readComposerDraft('pending-send')).toMatchObject({
      inputValue: 'B', inputAttempt: { key: 'original', id: 'request-send', delivery: 'submit' },
    });
  });
  it('retains an unresolved steer identity across draft edits and ordinary draft eviction', () => {
    updateComposerDraft('pending-steer', draft => ({ ...draft, inputValue: 'A',
      inputAttempt: { key: 'original', id: 'request-a', delivery: 'steer' } }));
    updateComposerDraft('pending-steer', draft => ({ ...draft, inputValue: 'B' }));
    for (let index = 0; index < 45; index += 1) {
      updateComposerDraft(`ordinary-${index}`, draft => ({ ...draft, inputValue: 'ordinary' }));
    }
    expect(readComposerDraft('pending-steer')).toMatchObject({
      inputValue: 'B', inputAttempt: { key: 'original', id: 'request-a', delivery: 'steer' },
    });
  });
  it('preserves text and original attachment identity when selecting or clearing a role', () => {
    const attachment = { id: 'file', kind: 'file' as const, name: 'design.md' };
    updateComposerDraft('role-a', draft => ({ ...draft, inputValue: '核查设计', attachments: [attachment] }));
    updateComposerDraft('role-a', draft => ({ ...draft, expertId: 'expert' }));
    expect(readComposerDraft('role-a').inputValue).toBe('核查设计');
    expect(readComposerDraft('role-a').attachments[0]).toBe(attachment);
    updateComposerDraft('role-a', draft => ({ ...draft, inputValue: '补充说明' }));
    expect(readComposerDraft('role-a').expertId).toBe('expert');
    updateComposerDraft('role-a', draft => ({ ...draft, expertId: null }));
    expect(readComposerDraft('role-a')).toMatchObject({ inputValue: '补充说明', expertId: null });
    expect(readComposerDraft('role-b').expertId).toBeUndefined();
  });

  it('notifies only the affected draft and preserves undefined versus explicit default', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeComposerDraft('role-c', listener);
    updateComposerDraft('role-d', draft => ({ ...draft, expertId: 'other' }));
    expect(listener).not.toHaveBeenCalled();
    updateComposerDraft('role-c', draft => ({ ...draft, expertId: null }));
    expect(listener).toHaveBeenCalledTimes(1);
    expect(readComposerDraft('role-c').expertId).toBeNull();
    updateComposerDraft('role-c', draft => ({ ...draft, expertId: undefined }));
    expect(readComposerDraft('role-c').expertId).toBeUndefined();
    unsubscribe();
  });
});

it('retains every unsent text and attachment after switching through more than forty sessions', () => {
  const attachment = { id: 'unsent-file', kind: 'file' as const, name: 'notes.md', content: 'original material' };
  updateComposerDraft('old-text', current => ({ ...current, inputValue: 'still unsent' }));
  updateComposerDraft('old-file', current => ({ ...current, attachments: [attachment] }));
  for (let index = 0; index < 60; index++) {
    updateComposerDraft(`many-drafts-${index}`, current => ({ ...current, inputValue: `draft ${index}` }));
  }
  expect(readComposerDraft('old-text').inputValue).toBe('still unsent');
  expect(readComposerDraft('old-file').attachments[0]).toBe(attachment);
  for (let index = 0; index < 60; index++) {
    expect(readComposerDraft(`many-drafts-${index}`).inputValue).toBe(`draft ${index}`);
  }
});

it('evicts only empty inactive drafts, retaining explicit role choices and edit sources', () => {
  updateComposerDraft('empty-cache', () => ({ inputValue: '', attachments: [], textRevision: 17 }));
  updateComposerDraft('default-role', current => ({ ...current, expertId: null }));
  const source = { text: 'visible', sourceText: 'transport' };
  updateComposerDraft('edit-source', current => ({ ...current, editSource: source }));
  for (let index = 0; index < 45; index++) {
    updateComposerDraft(`empty-pressure-${index}`, current => ({ ...current, inputValue: 'retain' }));
  }
  expect(readComposerDraft('empty-cache').textRevision).toBeUndefined();
  expect(readComposerDraft('default-role').expertId).toBeNull();
  expect(readComposerDraft('edit-source').editSource).toBe(source);
});
