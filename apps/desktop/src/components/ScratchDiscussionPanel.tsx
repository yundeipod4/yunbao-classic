import {
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import type { ScratchDiscussionMessage, ScratchDiscussionSummary } from '../services/scratchDiscussionApi';
import type { TaskNoteMaterial } from '@yunbao/workstation-shared-types';
import { captureScratchExperience } from '../services/taskNoteMaterial';
import { TaskNoteMaterialButton, TaskNoteMaterialPreview } from './TaskNotesPanel';
import { Checkbox } from './ui/Checkbox';
import { estimatedContextTokens } from '../services/clutchRuntimeDecoder';
import { getActiveModelContextWindow } from '../services/modelsApi';
import { isImeEnter } from './chatInputKeyboard';
import { ConversationMessageSurface } from './chat/ConversationMessageSurface';
import { PromptText } from './chat/PromptText';
import { ThinkingBlock } from './chat/ThinkingBlock';
import { WorkingIndicator } from './chat/WorkingIndicator';
import { renderChatMarkdown, type ChatRenderHandlers } from './chatContentRender';
import { Button } from './ui/Button';
import { PanelHeader } from './ui/PanelHeader';
import { YunbaoIcon } from './ui/YunbaoIcon';

export interface ScratchDiscussionPanelProps {
  material?: TaskNoteMaterial;
  onShareMaterial?: (material: TaskNoteMaterial) => void;
  observationRunId?: string;
  observationTitle?: string;
  anchor: string;
  sourceMissing?: boolean;
  anchorExpanded: boolean;
  messages: ScratchDiscussionMessage[];
  input: string;
  loading: boolean;
  error: string | null;
  onToggleAnchor: () => void;
  onInputChange: (value: string) => void;
  onSubmit: () => void;
  onRetry?: () => void;
  syncPreview?: ScratchDiscussionSummary | null;
  onCancelSync?: () => void;
  onConfirmSync?: () => void;
  onOpenWorkspaceFile?: (path: string, line?: number) => void;
  renderHandlers?: ChatRenderHandlers;
}

/** Fixed-G2 SideChatPanel adapted to Yunbao's ephemeral Clutch request API. */
export function ScratchDiscussionPanel({
  material,
  onShareMaterial,
  observationRunId,
  observationTitle,
  anchor,
  anchorExpanded,
  sourceMissing,
  messages,
  input,
  loading,
  error,
  onToggleAnchor,
  onInputChange,
  onSubmit,
  onRetry,
  syncPreview,
  onCancelSync,
  onConfirmSync,
  onOpenWorkspaceFile,
  renderHandlers,
}: ScratchDiscussionPanelProps) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const followingRef = useRef(true);
  const resumeFollowRef = useRef(false);
  const [selected, setSelected] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<TaskNoteMaterial | null>(null);
  const [selectionError, setSelectionError] = useState<string | null>(null);
  const [composerHeight, setComposerHeight] = useState(0);
  useEffect(() => {
    if (material) inputRef.current?.focus({ preventScroll: true });
  }, [material]);
  const firstUserText = messages.find((item) => item.role === 'user')?.content.trim() ?? '';
  const estimatedInput = useMemo(() => estimatedContextTokens([{ text: input }, { text: anchor }]), [input, anchor]);
  const windowSize = getActiveModelContextWindow();
  const likelyOverBudget = windowSize > 0 && estimatedInput >= windowSize;
  const subtitle = anchor.trim() || firstUserText || '临时讨论 · 不创建会话';
  const showLoading = loading && messages.at(-1)?.role === 'user';
  const progressKey = useMemo(() => {
    const last = messages.at(-1);
    return last
      ? `${messages.length}:${last.content.length}:${last.thinking?.length ?? 0}`
      : '0';
  }, [messages]);

  useEffect(() => {
    const composer = composerRef.current;
    const updateComposerHeight = () => setComposerHeight(composer?.offsetHeight ?? 0);
    updateComposerHeight();
    if (!composer || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(updateComposerHeight);
    observer.observe(composer);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!loading || !followingRef.current) return undefined;
    const frame = window.requestAnimationFrame(() => {
      const body = bodyRef.current;
      if (body && followingRef.current) body.scrollTop = body.scrollHeight;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [loading, progressKey]);

  useEffect(() => {
    if (input) return;
    if (inputRef.current) inputRef.current.style.height = 'auto';
  }, [input]);

  const resizeInput = (inputElement: HTMLTextAreaElement) => {
    inputElement.style.height = 'auto';
    inputElement.style.height = `${Math.min(inputElement.scrollHeight, 160)}px`;
  };

  return (
    <div
      className="sc"
      data-surface-contract="side-chat"
      data-side-chat-surface="panel"
    >
      <PanelHeader
        title="侧聊"
        subtitle={subtitle}
        closable={false}
      />
      <div
        ref={bodyRef}
        className="sc-body"
        onWheel={(event) => {
          if (event.deltaY < 0) { followingRef.current = false; resumeFollowRef.current = false; }
          else if (event.deltaY > 0) resumeFollowRef.current = true;
        }}
        onPointerDown={() => { followingRef.current = false; resumeFollowRef.current = true; }}
        onKeyDown={(event) => {
          if (['ArrowUp', 'PageUp', 'Home'].includes(event.key)) { followingRef.current = false; resumeFollowRef.current = false; }
          if (['ArrowDown', 'PageDown', 'End'].includes(event.key)) resumeFollowRef.current = true;
        }}
        onScroll={(event) => {
          const body = event.currentTarget;
          const bottom = body.scrollHeight - body.clientHeight - body.scrollTop <= 1;
          if (!bottom) followingRef.current = false;
          else if (resumeFollowRef.current) { followingRef.current = true; resumeFollowRef.current = false; }
        }}
        style={composerHeight > 0 ? { paddingBottom: `${composerHeight}px` } : undefined}
      >
        {material ? <div className="task-record-source"><TaskNoteMaterialButton material={material} /><p className="task-record-meta">固定记录材料；不会混入背后主会话。回答未经核验，选择具体段落后再预览、收藏或添加到对话。</p></div> : null}
        {anchor ? (
          <div className="g2-side-chat-anchor">
            <Button
              variant={anchorExpanded ? 'secondary' : 'ghost'}
              size="sm"
              aria-expanded={anchorExpanded}
              onClick={onToggleAnchor}
              data-text-role="control"
              title={anchorExpanded ? '收起引用内容' : '查看引用内容'}
            >
              <YunbaoIcon name="quote" role="metadata" />
              1 个已选文本片段
              <YunbaoIcon
                name="expand_more"
                role="metadata"
                className={`g2-side-chat-anchor-chevron${anchorExpanded ? ' is-expanded' : ''}`}
              />
            </Button>
            {sourceMissing ? <p data-text-role="meta">原消息已不可用，本次仅引用所选文字。</p> : null}
            {anchorExpanded ? (
              <blockquote data-text-role="body" className="g2-side-chat-quote">
                {anchor}
              </blockquote>
            ) : null}
          </div>
        ) : null}

        {messages.length === 0 ? (
          <section className="sc-empty">
            <p data-text-role="body" className="g2-side-chat-empty-title">
              {anchor
                ? '你想怎样处理这段内容？可以让我解释、梳理、润色，或换一个角度继续推演。'
                : '这里适合单独梳理一个问题，不会打断当前主线。'}
            </p>
            <p data-text-role="meta" className="g2-side-chat-empty-description">
              {material ? '关闭即清空；选段不会自动保存或发送。' : '关闭即清空；只有你主动选择“整理后带回主对话”，结论才会附到输入框。'}
            </p>
          </section>
        ) : (
          <div className="g2-side-chat-transcript">
            {messages.map((item, index) => {
              const key = item.id ?? `${item.role}-${index}`;
              const surface = (
              <ConversationMessageSurface
                key={key}
                role={item.role}
                density="panel"
              >
                {item.role === 'user'
                  ? <div className="g2-side-chat-message-text"><PromptText text={item.content} /></div>
                  : (
                    <>
                      {item.thinking ? (
                        <ThinkingBlock
                          text={item.thinking}
                          streaming={item.lifecycle === 'streaming' && (item.thinkingStreaming ?? !item.content)}
                        />
                      ) : null}
                      {renderChatMarkdown(
                        item.content,
                        renderHandlers ?? { onOpenPath: onOpenWorkspaceFile },
                        { streaming: item.lifecycle === 'streaming' },
                      )}
                    </>
                  )}
              </ConversationMessageSurface>
              );
              return material ? <div key={key} className="sc-selectable-message">
                {item.id ? <Checkbox aria-label={`选择第 ${index + 1} 段侧聊`} checked={item.id in selected} disabled={!item.content.trim() || item.lifecycle === 'streaming' || item.lifecycle === 'failed'} onCheckedChange={(checked) => {
                  followingRef.current = false;
                  setSelected(current => { const next = { ...current }; if (checked) next[item.id!] = item.content; else delete next[item.id!]; return next; });
                  setSelectionError(null);
                }} /> : null}
                {surface}
              </div> : surface;
            })}
            {showLoading ? (
              <div className="sc-loading">
                <WorkingIndicator
                  state="working"
                  label="云宝正在梳理"
                />
              </div>
            ) : null}
          </div>
        )}
        {error ? (
          <div className="yunbao-chat-inline-error g2-side-chat-error" role="alert">
            {error}
            {onRetry ? <Button variant="ghost" size="sm" onClick={() => {
              followingRef.current = true;
              onRetry();
            }}>重试这条提问</Button> : null}
          </div>
        ) : null}
        {likelyOverBudget ? <p role="status" data-text-role="meta">提问与选段预计超过当前模型窗口，可缩短内容后发送。</p> : null}
        {syncPreview ? <section className="task-record-source" aria-label="带回主对话的内容">
          {syncPreview.sourceUnavailable ? <p data-text-role="meta">原消息已不可用，仅带回选段。</p> : null}
          {syncPreview.anchor ? <blockquote>{syncPreview.anchor}</blockquote> : null}
          <p>{syncPreview.focus}</p>
          {renderChatMarkdown(syncPreview.conclusion)}
          <div className="task-record-actions">
            <Button variant="secondary" size="sm" onClick={onConfirmSync}>加入主对话草稿</Button>
            <Button variant="ghost" size="sm" onClick={onCancelSync}>返回侧聊</Button>
          </div>
        </section> : null}
      </div>

      <div ref={composerRef} className="sc-composer">
        {material ? <div className="task-record-actions"><Button variant="secondary" size="sm" disabled={!Object.keys(selected).length} onClick={() => {
          try {
            if (Object.entries(selected).some(([id, content]) => messages.find(message => message.id === id)?.content !== content)) throw new Error('所选内容已变化，请取消后重新选择。');
            setPreview(captureScratchExperience(material, messages, Object.keys(selected))); setSelectionError(null);
          } catch (error) { setSelectionError(error instanceof Error ? error.message : String(error)); }
        }}>预览选中 {Object.keys(selected).length} 段</Button>
          {Object.keys(selected).length ? <Button variant="ghost" size="sm" onClick={() => { setSelected({}); setSelectionError(null); }}>取消选择</Button> : null}
        </div> : null}
        {selectionError ? <p role="alert" className="task-record-error">{selectionError}</p> : null}
        <textarea
          ref={inputRef}
          data-textarea-owner="g2-scratch-discussion-composer"
          rows={1}
          value={input}
          onChange={(event) => {
            resizeInput(event.currentTarget);
            onInputChange(event.currentTarget.value);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !isImeEnter(event.nativeEvent)) {
              event.preventDefault();
              if (input.trim() && !loading) { followingRef.current = true; onSubmit(); }
            }
          }}
          placeholder="随心输入…"
          data-text-role="control"
          className="sc-input"
        />
        <button
          type="button"
          disabled={!input.trim() || loading}
          onClick={() => { followingRef.current = true; onSubmit(); }}
          className="sc-send"
          title="发送临时讨论"
          aria-label="发送临时讨论"
        >
          <YunbaoIcon name="arrow_forward" role="metadata" />
        </button>
      </div>
      {preview ? <TaskNoteMaterialPreview material={preview} allowCollect observationRunId={observationRunId} observationTitle={observationTitle} onClose={() => setPreview(null)} onChooseTarget={onShareMaterial ? () => { onShareMaterial(preview); setPreview(null); } : undefined} /> : null}
    </div>
  );
}
