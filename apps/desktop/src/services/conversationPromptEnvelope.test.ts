import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { formatComposerAnnotations, type AnnotationRecord } from './annotationApi';
import { formatComposerMessageQuotes } from './composerTransfer';
import { formatComposerNoteContexts } from './noteComposerContext';
import { projectConversationPromptEnvelope } from './conversationPromptEnvelope';
import { formatScratchDiscussionForMain } from './scratchDiscussionApi';

const annotation: AnnotationRecord = {
  id: 'annotation-1',
  workspace: '/tmp',
  source_type: 'message',
  run_id: 'run-source',
  message_id: 'message-source',
  note_path: '',
  quote: '隐藏批注引用',
  range_start: 0,
  range_end: 6,
  comment: '隐藏批注意见',
  status: 'open',
  created_at: '2026-08-27T00:00:00Z',
  updated_at: '2026-08-27T00:00:00Z',
};

describe('canonical conversation prompt envelope projection', () => {
  it('unwraps each trusted merged input without consuming user-authored mid-body markers', () => {
    const parts = ['first', 'second', 'third'].map((name, index) => ({
      client_message_id: name,
      text: formatComposerNoteContexts([{
        id: name, name: 'same.md', path: '/tmp/same.md', content: `FIXED MATERIAL ${index}`,
      }], `Question ${index}`),
    }));
    const text = parts.map(part => part.text).join('\n\n');
    const projected = projectConversationPromptEnvelope(text, parts);
    expect(projected.visibleText).toBe('Question 0\n\nQuestion 1\n\nQuestion 2');
    expect(projected.noteCount).toBe(3);
    expect(projected.noteNames).toEqual(['same.md', 'same.md', 'same.md']);
    expect(projectConversationPromptEnvelope(text).visibleText).toContain('FIXED MATERIAL 1');
    const literal = 'Explain this marker: 【云宝笔记材料】\nnot JSON\n【/云宝笔记材料】';
    expect(projectConversationPromptEnvelope(literal, [{ client_message_id: 'literal', text: literal }]).visibleText).toBe(literal);
  });
  it('unwraps scratch, annotation, cross-conversation quote and note in transport order', () => {
    const withNote = formatComposerNoteContexts([{
      id: 'note-1',
      name: '统一规范.md',
      path: '/tmp/统一规范.md',
      content: '# 隐藏的整篇笔记',
    }], '[file: /tmp/spec.pdf]\n请继续统一消息 UI');
    const withQuote = formatComposerMessageQuotes([{
      sourceRunId: 'run-source',
      sourceTitle: '来源对话',
      text: '隐藏的跨对话正文',
    }], withNote);
    const withAnnotation = formatComposerAnnotations([annotation], withQuote);
    const source = formatScratchDiscussionForMain({
      anchor: '隐藏侧聊引用',
      focus: '隐藏侧聊问题',
      conclusion: '隐藏侧聊结论',
    }, withAnnotation);

    expect(projectConversationPromptEnvelope(source)).toEqual({
      visibleText: '[file: /tmp/spec.pdf]\n请继续统一消息 UI',
      scratchCount: 1,
      annotationCount: 1,
      messageQuoteCount: 1,
      messageQuoteSourceTitles: ['来源对话'],
      noteCount: 1,
      noteNames: ['统一规范.md'],
    });
  });

  it('keeps restored edit context hidden when combined with an existing draft context', () => {
    const retained = formatComposerNoteContexts([{
      id: 'old-note', name: '原引用.md', path: '/tmp/old.md', content: '原引用内容',
    }], '');
    const restored = formatScratchDiscussionForMain({
      anchor: '', focus: '', conclusion: '撤回的侧聊结论',
    }, '原草稿\n\n撤回正文');
    const source = `${retained}\n\n${restored}`;
    const result = projectConversationPromptEnvelope(source);
    expect(result.visibleText).toBe('原草稿\n\n撤回正文');
    expect(result.noteCount).toBe(1);
    expect(result.scratchCount).toBe(1);
    expect(source).toContain('原引用内容');
    expect(source).toContain('撤回的侧聊结论');
  });

  it('is the only consumer-side owner of nested composer transport wrappers', () => {
    for (const relativePath of [
      '../components/chatFeedProjection.ts',
      './conversationReference.ts',
      './currentConversationContext.ts',
      './sessionDraftLifecycle.ts',
    ]) {
      const source = readFileSync(new URL(relativePath, import.meta.url), 'utf8');
      expect(source, relativePath).toContain('projectConversationPromptEnvelope');
      expect(source, relativePath).not.toMatch(
        /splitScratchDiscussionContext|splitComposerAnnotations|splitComposerMessageQuotes|splitComposerNoteContexts/u,
      );
    }
  });
});
