import { readFileSync } from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import {
  moveQueuedPromptIds,
  QueuedPromptStack,
  shouldOptimisticallyAppendComposerSend,
} from './QueuedPromptStack';
import {
  prepareQueuedPromptComposerEdit,
  prepareTimelineMessageComposerEdit,
  restoreQueuedPromptSourceText,
} from '../chatFeedProjection';
import { formatScratchDiscussionForMain } from '../../services/scratchDiscussionApi';
import { SubmittedPromptStack } from './SubmittedPromptStack';
import type { TaskNoteMaterial } from '@yunbao/workstation-shared-types';

describe('fixed G2 inline queue', () => {
  it.each([
    ['model', '等待当前模型回复结束'],
    ['tools', '等待当前工具返回'],
    ['executing', '等待当前执行到达接收点'],
  ] as const)('distinguishes offered supplements from ordinary queued turns (%s)', (phase, waiting) => {
    const html = renderToStaticMarkup(<SubmittedPromptStack
      items={[
        { id: 'offered', sourceText: '补充', text: '补充', attachments: [], steerRequested: true },
      ]}
      deliveryPhase={phase} status="running" awaitingContinue={false}
      onEdit={() => undefined} onRemove={() => undefined}
    />);
    expect(html).toContain('class="u-bub"');
    expect(html).toContain('已提交');
    expect(html).toContain(phase === 'model' ? '等待模型回复结束' : phase === 'tools' ? '等待工具返回' : '等待接收');
    expect(html).not.toContain('g2-queue-bubble');
    expect(html).not.toContain('下一条');
    expect(html).not.toContain('已接收补充');
  });
  it('lets a stopped queue send its original next item without enabling current-turn steer', () => {
    const html = renderToStaticMarkup(<QueuedPromptStack
      items={[{ id: 'waiting', sourceText: '先理解目标', text: '先理解目标', attachments: [] }]}
      onEdit={() => undefined} onRemove={() => undefined}
      onSteer={async item => ({ status: 'accepted', runId: 'run', clientMessageId: item.id })} onReorder={() => undefined}
      status="idle" awaitingContinue onResume={() => undefined}
    />);
    expect(html).toMatch(/aria-label="发送下一条"/u);
    expect(html).not.toMatch(/class="g2-queue-send"[^>]*disabled=""/u);
    expect(html).toContain('队列不会自动发送');
    expect(html).not.toContain('当前回合结束后自动逐条发送');
  });

  it('does not describe the idle gap between automatic turns as a user pause', () => {
    const html = renderToStaticMarkup(<QueuedPromptStack
      items={[{ id: 'next', sourceText: '下一条', text: '下一条', attachments: [] }]}
      onEdit={() => undefined} onRemove={() => undefined}
      onSteer={async item => ({ status: 'accepted', runId: 'run', clientMessageId: item.id })}
      onReorder={() => undefined} status="idle" awaitingContinue={false} onResume={() => undefined}
    />);
    expect(html).not.toContain('队列不会自动发送');
    expect(html).toContain('消息已排队，等待下一轮发送');
    expect(html).toMatch(/aria-label="发送下一条"/u);
    expect(html).not.toMatch(/class="g2-queue-send"[^>]*disabled=""/u);
  });

  it('explains that a pending human interaction blocks queue delivery', () => {
    const html = renderToStaticMarkup(<QueuedPromptStack
      items={[{ id: 'waiting', sourceText: 'later', text: 'later', attachments: [] }]}
      onEdit={() => undefined} onRemove={() => undefined}
      onSteer={async item => ({ status: 'accepted', runId: 'run', clientMessageId: item.id })} onReorder={() => undefined}
      status="awaiting_human" onResume={() => undefined}
    />);
    expect(html).toContain('等待你回答问题或确认操作');
    expect(html).toMatch(/class="g2-queue-send"[^>]*disabled=""/u);
    expect(html).not.toContain('当前回合结束后自动逐条发送');
  });

  it('disables current-turn input without disabling queue editing or cancellation', () => {
    const html = renderToStaticMarkup(<QueuedPromptStack
      items={[{ id: 'waiting', sourceText: '保留我', text: '保留我', attachments: [] }]}
      onEdit={() => undefined} onRemove={() => undefined}
      onSteer={async item => ({ status: 'accepted', runId: 'run', clientMessageId: item.id })} onReorder={() => undefined} steerAvailable={false}
    />);
    expect(html).toMatch(/class="g2-queue-send"[^>]*disabled=""/u);
    expect(html).toContain('当前执行尚不能接收补充');
    expect(html).not.toMatch(/aria-label="移出队列"[^>]*disabled=""/u);
  });
  it('retains fixed record materials when queued or historical messages enter the composer', () => {
    const material: TaskNoteMaterial = { kind: 'experience', experience: { selection_id: 'selected', context: { kind: 'collection', artifact_id: 'kept' }, origin: 'user_selection', text: '声明不等于验收', sources: [] } };
    const edit = prepareQueuedPromptComposerEdit({ id: 'pending', text: '继续核验', sourceText: '继续核验', attachments: [], taskNoteMaterials: [material] });
    expect(edit.text).toBe('继续核验');
    expect(edit.attachments[0]?.taskNoteMaterial).toEqual(material);
    const historical = prepareTimelineMessageComposerEdit({ messageId: 'user', transportText: '继续核验', taskNoteMaterials: [material] });
    expect(historical.attachments).toEqual(edit.attachments);
  });
  it('shows a submitted input as a user bubble without claiming consumption or allowing another steer', () => {
    const html = renderToStaticMarkup(
      <SubmittedPromptStack status="running" awaitingContinue={false}
        items={[{ id: 'offered', sourceText: '保留我', text: '保留我', attachments: [], steerRequested: true }]}
        onEdit={() => undefined} onRemove={() => undefined}
      />,
    );
    expect(html).toContain('已提交 · 等待接收');
    expect(html).not.toContain('立即发送到当前回合');
    expect(html).toContain('取消尚未接收的输入');
    expect(html).toContain('保留我');
  });
  it('keeps a send made during a running plain-chat turn out of Timeline', () => {
    expect(shouldOptimisticallyAppendComposerSend({
      isRunning: true,
      isPlainLlmChat: true,
    })).toBe(false);
    expect(shouldOptimisticallyAppendComposerSend({
      isRunning: false,
      isPlainLlmChat: true,
    })).toBe(true);
    expect(shouldOptimisticallyAppendComposerSend({
      isRunning: true,
      isPlainLlmChat: false,
    })).toBe(true);
  });

  it('ports the one queue header and compact pending-turn structure', () => {
    const imageSource = 'data:image/png;base64,cXVldWVkLWltYWdl';
    const html = renderToStaticMarkup(
      <QueuedPromptStack
        items={[
          {
            id: 'one',
            sourceText: `[image: ${imageSource}]\n[file: /tmp/spec.pdf]\n第一条`,
            text: '第一条',
            attachments: [
              {
                id: 'image-0',
                kind: 'image',
                src: imageSource,
                name: 'Attached screenshot',
              },
              {
                id: 'file-0',
                kind: 'file',
                src: '/tmp/spec.pdf',
                name: 'spec.pdf',
              },
            ],
          },
          { id: 'two', sourceText: '第二条', text: '第二条', attachments: [] },
        ]}
        onEdit={() => undefined}
        onRemove={() => undefined}
        onSteer={async item => ({ status: 'accepted', runId: 'run', clientMessageId: item.id })}
        onReorder={() => undefined}
      />,
    );

    expect(html).toContain('data-queue-owner="g2-inline-queue"');
    expect(html).toContain('队列 ·');
    expect(html).toContain('2 条消息等待发送');
    expect(html).toContain('g2-queue-send');
    expect(html).toContain('g2-queue-grip');
    expect(html).not.toContain('g2-queue-tag-next');
    expect(html).toContain('g2-queue-remove');
    expect(html).toContain('g2-queue-media');
    expect(html).toContain('g2-queue-media-thumb');
    expect(html).toContain('g2-queue-file');
    expect(html).toContain('spec.pdf');
    expect(html).not.toContain('[image:');
    expect(html).not.toContain('[file:');
    expect(html).not.toContain('cXVldWVkLWltYWdl]');
  });

  it('preserves queued evidence but disables all mutations when queue capability is absent', () => {
    const html = renderToStaticMarkup(
      <QueuedPromptStack
        items={[{ id: 'one', sourceText: '保留我', text: '保留我', attachments: [] }]}
        runtimeAvailable={false}
        t={(key) => key}
        onEdit={() => undefined}
        onRemove={() => undefined}
        onSteer={async item => ({ status: 'accepted', runId: 'run', clientMessageId: item.id })}
        onReorder={() => undefined}
      />,
    );

    expect(html).toContain('data-runtime-capability-unavailable="queue"');
    expect(html).toContain('保留我');
    expect(html).toContain('draggable="false"');
    expect(html.match(/disabled=""/gu)?.length).toBeGreaterThanOrEqual(3);
  });

  it('keeps hidden transport context and attachments when queued text is edited', () => {
    const sourceText = [
      '【云宝侧聊上下文】 1 条',
      '临时结论：保留这条上下文',
      '【/云宝侧聊上下文】',
      '[file: /tmp/spec.pdf]',
      '原始可见问题',
    ].join('\n\n');

    expect(restoreQueuedPromptSourceText({
      id: 'queued-edit',
      sourceText,
      text: '原始可见问题',
      attachments: [{
        id: 'file-0',
        kind: 'file',
        src: '/tmp/spec.pdf',
        name: 'spec.pdf',
      }],
    }, '修改后的问题')).toBe(sourceText.replace('原始可见问题', '修改后的问题'));
  });

  it('loads queued media back into the Composer without encoding it twice', () => {
    const sourceText = [
      '【云宝侧聊上下文】 1 条',
      '临时结论：保留这条上下文',
      '【/云宝侧聊上下文】',
      '[image: data:image/png;base64,cXVldWVkLWltYWdl]',
      '[video: https://example.test/demo.mp4]',
      '[file: /tmp/spec.pdf]',
      '原始可见问题',
    ].join('\n\n');
    const edit = prepareQueuedPromptComposerEdit({
      id: 'queued-edit-media',
      sourceText,
      text: '原始可见问题',
      attachments: [
        {
          id: 'image-0',
          kind: 'image',
          src: 'data:image/png;base64,cXVldWVkLWltYWdl',
          name: 'Attached screenshot',
        },
        {
          id: 'video-0',
          kind: 'video',
          src: 'https://example.test/demo.mp4',
          name: 'demo.mp4',
        },
        {
          id: 'file-0',
          kind: 'file',
          src: '/tmp/spec.pdf',
          name: 'spec.pdf',
        },
      ],
    });

    expect(edit.text).toBe('原始可见问题');
    expect(edit.attachments).toEqual([
      expect.objectContaining({ kind: 'image', dataUrl: 'data:image/png;base64,cXVldWVkLWltYWdl' }),
      expect.objectContaining({ kind: 'video', dataUrl: 'https://example.test/demo.mp4' }),
      expect.objectContaining({ kind: 'file', path: '/tmp/spec.pdf' }),
    ]);
    expect(edit.sourceItem.sourceText).toContain('【云宝侧聊上下文】 1 条');
    expect(edit.sourceItem.sourceText).not.toContain('[image:');
    expect(edit.sourceItem.sourceText).not.toContain('[video:');
    expect(edit.sourceItem.sourceText).not.toContain('[file:');
    expect(restoreQueuedPromptSourceText(edit.sourceItem, '修改后的问题')).toContain('修改后的问题');
  });

  it('loads the latest Timeline user turn through the same lossless Composer edit contract', () => {
    const sourceText = formatScratchDiscussionForMain({
      anchor: '',
      focus: '',
      conclusion: '保留这条上下文',
    }, [
      '[image: data:image/png;base64,dGltZWxpbmUtaW1hZ2U=]',
      '[video: https://example.test/timeline.mp4]',
      '[file: /tmp/timeline-spec.pdf]',
      '原始用户问题',
    ].join('\n\n'));

    const edit = prepareTimelineMessageComposerEdit({
      messageId: 'user-timeline-edit',
      transportText: sourceText,
    });

    expect(edit.text).toBe('原始用户问题');
    expect(edit.attachments).toEqual([
      expect.objectContaining({ kind: 'image', dataUrl: 'data:image/png;base64,dGltZWxpbmUtaW1hZ2U=' }),
      expect.objectContaining({ kind: 'video', dataUrl: 'https://example.test/timeline.mp4' }),
      expect.objectContaining({ kind: 'file', path: '/tmp/timeline-spec.pdf' }),
    ]);
    expect(edit.sourceItem.sourceText).toContain('临时结论：\n保留这条上下文');
    expect(edit.sourceItem.sourceText).not.toContain('[image:');
    expect(edit.sourceItem.sourceText).not.toContain('[video:');
    expect(edit.sourceItem.sourceText).not.toContain('[file:');
    expect(restoreQueuedPromptSourceText(edit.sourceItem, '修改后的用户问题'))
      .toContain('临时结论：\n保留这条上下文');
  });

  it('preserves stable ids when a drag reorders the queue', () => {
    expect(moveQueuedPromptIds(['one', 'two', 'three'], 0, 2)).toEqual([
      'two',
      'three',
      'one',
    ]);
    expect(moveQueuedPromptIds(['one', 'two', 'three'], 2, 0)).toEqual([
      'three',
      'one',
      'two',
    ]);
  });

  it('ports fixed G2 latest-turn undo affordance, Esc arming and reduced motion', () => {
    const feed = readFileSync(new URL('../ChatFeed.tsx', import.meta.url), 'utf8');
    const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');

    expect(feed).toContain('const ARMED_EDIT_EXPIRE_MS = 10_000');
    expect(feed).toContain("window.addEventListener('keydown', onEditUndoKeydown)");
    expect(feed).not.toContain("window.addEventListener('keydown', onEditUndoKeydown, { capture: true })");
    expect(feed).toContain("event.defaultPrevented || event.key !== 'Escape' || event.repeat || event.isComposing || event.keyCode === 229");
    expect(feed).toContain('撤销对话不会回滚代码');
    expect(feed).toContain('再按');
    expect(feed).toContain('<Kbd keys={[\'Esc\']} />');
    expect(feed).toContain('撤销本条');
    expect(css).toMatch(/\.u-edit-armed\s*\{[^}]*animation:\s*u-edit-armed-blink var\(--yunbao-motion-panel\) ease-in-out 2/su);
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{[^}]*\.u-edit-armed\s*\{[^}]*animation:\s*none/su);
  });

  it('removes the retired composer and Dock queue renderers', () => {
    const feed = readFileSync(new URL('../ChatFeed.tsx', import.meta.url), 'utf8');
    const composer = readFileSync(new URL('../ChatInputBar.tsx', import.meta.url), 'utf8');
    const runtimeCommands = readFileSync(
      new URL('../../services/yunbaoRuntimeCommands.ts', import.meta.url),
      'utf8',
    );
    const runtimeStore = readFileSync(
      new URL('../../services/clutchState.ts', import.meta.url),
      'utf8',
    );
    const annotationApi = readFileSync(
      new URL('../../services/annotationApi.ts', import.meta.url),
      'utf8',
    );

    const rowsIndex = feed.indexOf('{chatPresentationRows.map((row) => {');
    const liveIndex = feed.indexOf('<ChatFeedWorkingIdentity', rowsIndex);
    const queueIndex = feed.indexOf('<QueuedPromptStack', rowsIndex);

    expect(feed).toContain('<QueuedPromptStack');
    expect(rowsIndex).toBeGreaterThan(-1);
    expect(liveIndex).toBeGreaterThan(rowsIndex);
    expect(queueIndex).toBeGreaterThan(liveIndex);
    expect(feed).toContain('shouldOptimisticallyAppendComposerSend({');
    expect(feed).toContain('restoreQueuedPromptSourceText(editSource, fullText)');
    expect(feed).toContain('prepareQueuedPromptComposerEdit(item)');
    expect(feed).toContain('prepareTimelineMessageComposerEdit(msg)');
    expect(feed).toContain('await undoLatestConversationTurn(sessionRunId, msg.messageId)');
    // Behaviour (failure, slow ACK, navigation and resend) lives in the
    // browser tests; do not reinstate the old load-before-cancel assertion.
    expect(feed).not.toContain('composerEditSourceRef');
    expect(feed).not.toContain('setInputValue(contentPresentation.displayText)');
    const messageMenuStart = feed.indexOf('{messageContextMenu ?');
    const messageMenuEnd = feed.indexOf('{editMessageTarget ?', messageMenuStart);
    const messageMenu = feed.slice(messageMenuStart, messageMenuEnd);
    expect(messageMenu).not.toContain('handleSendWithAttachments(prevUser.text, [])');
    expect(messageMenu).not.toContain('云宝 retry 泛化');
    expect(messageMenu).not.toContain('removeMessageWithAnnotations');
    expect(messageMenu).not.toContain('Delete message');
    expect(runtimeCommands).not.toContain('deleteConversationMessage');
    expect(runtimeStore).not.toContain("action: 'delete_message'");
    expect(annotationApi).not.toContain('deleteMessageAnnotations');
    expect(annotationApi).not.toContain('/annotations/by-message/');
    expect(feed).not.toContain('if (messages.length !== 0) return;');
    expect(feed).toContain('const clearConversationAndAnnotations = useCallback(async (confirmation?');
    const explicitClearStart = feed.indexOf('const clearConversationAndAnnotations');
    const explicitClearEnd = feed.indexOf('const handleRewindFiles', explicitClearStart);
    const explicitClear = feed.slice(explicitClearStart, explicitClearEnd);
    const confirmedClear = explicitClear.indexOf('else await clearConversation(confirmation)');
    expect(confirmedClear).toBeGreaterThan(0);
    expect(confirmedClear).toBeLessThan(explicitClear.indexOf('setAnnotationRecords((current) => current.filter('));
    expect(feed).not.toContain('消息已注入执行流，等待 AI 接住');
    expect(feed).not.toContain('条消息排队中');
    expect(composer).not.toContain('pendingMessages?:');
    expect(composer).not.toContain('待发送消息');
  });
});
