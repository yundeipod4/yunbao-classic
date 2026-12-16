import { memo, useMemo } from 'react';
import { messagePathEvidenceByTurn, type ChatFeedStateProjection } from '../chatFeedProjection';
import { ChatMessageStructuredContent } from '../ChatMessageStructuredContent';
import { MessagePathScope, renderChatMarkdown, type OpenMessageFile } from '../chatContentRender';
import { MessageErrorContent } from './MessageErrorContent';

/** Thin read-only composition of the existing projection and message primitives. */
export const AgentProcessContent = memo(function AgentProcessContent({ projection, t, onOpenFile, onRevealFile, onResolveMedia, preserveOpenOnSeal }: {
  projection: ChatFeedStateProjection;
  t: (key: string) => string;
  onOpenFile?: OpenMessageFile;
  onRevealFile?: (path: string, runId?: string) => void;
  onResolveMedia?: (path: string, runId: string) => Promise<string>;
  preserveOpenOnSeal?: boolean;
}) {
  const runId = projection.runId;
  const cwd = projection.runtimeSource?.workspacePath
    ?? (projection.dock.worktreeIsolation?.enabled ? projection.dock.worktreeIsolation.path : '')
    ?? '';
  const evidence = useMemo(() => messagePathEvidenceByTurn(projection), [projection]);
  const fileActions = {
    onOpenWorkspaceFile: onOpenFile ? (path: string, _runId?: string, line?: number, resolution?: Parameters<OpenMessageFile>[3]) => onOpenFile(path, runId, line, resolution) : undefined,
    onRevealWorkspaceFile: onRevealFile ? (path: string) => onRevealFile(path, runId) : undefined,
  };
  // workspaceRunId also enables Clutch's retained-result reader. Native tool
  // output is already in this projection, so only explicitly owned file actions
  // cross this boundary; no main-chat output, diff, nested Agent or PTY action.
  return <div className="ap-process-content" data-testid="agent-member-process">
    {projection.presentationRows.map(row => {
      if (row.kind !== 'turn') return null;
      const { turn } = row;
      return <MessagePathScope key={row.rowId} runId={runId} cwd={cwd} evidence={evidence.get(turn.turnId) ?? []}
        onOpenFile={onOpenFile} onResolveMedia={onResolveMedia}>{handlers => <div data-scroll-anchor={turn.turnId} data-turn-id={turn.turnId}
        data-member-origin={turn.origin}
        className={`g2-timeline-turn${turn.origin === 'assistant' ? ' a-msg' : ''}`}>
        {turn.origin === 'system' ? <span className="ap-field-label">成员输入／上下文</span> : null}
        {turn.origin === 'compaction' ? <span className="ap-field-label">{t('Summary')}</span> : null}
        {row.orderedPresentation ? <ChatMessageStructuredContent
          key="ordered-leading" presentation={row.orderedPresentation} t={t} placement="leading"
          preserveOpenOnSeal={preserveOpenOnSeal}
          {...fileActions}
          renderOrderedText={text => renderChatMarkdown(text, handlers, { streaming: row.orderedPresentation!.live })}
        /> : null}
        {turn.messages.map(message => {
          const presentation = projection.messagePresentationById[message.messageId];
          if (!presentation) return null;
          return <div key={message.messageId} data-member-message={message.messageId}>
            {presentation.errorMessage ? <div className="ap-reason" role="alert">
              <MessageErrorContent presentation={presentation} renderMarkdown={text => renderChatMarkdown(text, handlers)} />
            </div> : null}
            {presentation.content.bodyOwner === 'timeline-markdown' && presentation.content.displayText
              ? renderChatMarkdown(presentation.content.displayText, handlers, { streaming: presentation.lifecycle.markdownStreaming }) : null}
            <ChatMessageStructuredContent presentation={presentation.structured} t={t} placement="trailing" {...fileActions} />
          </div>;
        })}
      </div>}</MessagePathScope>;
    })}
  </div>;
});
