import type { ReactNode } from 'react';

import { chatMessagePresentation } from '../chatMessagePresentation';

export type ConversationMessageSurfaceProps = {
  role: 'user' | 'assistant';
  children: ReactNode;
  density: 'timeline' | 'panel';
  className?: string;
};

/**
 * Role-based message chrome shared by the main Timeline and ephemeral product
 * conversations.  It intentionally owns no stream, run, scroll or task state.
 */
export function ConversationMessageSurface({
  role,
  children,
  density,
  className = '',
}: ConversationMessageSurfaceProps) {
  const isUser = role === 'user';
  const presentation = chatMessagePresentation({
    isUser,
    selectionMode: false,
    selected: false,
  });
  const presentationName = isUser ? 'compact-user' : 'open-assistant';
  const contentClass = `${presentation.surfaceClassName} ${className}`.trim();

  if (isUser) {
    return (
      <div
        data-message-presentation={presentationName}
        data-message-density={density}
        className={`g2-conversation-message-row ${presentation.rowClassName}`}
      >
        <div data-message-content data-text-role="body" className={contentClass}>
          {children}
        </div>
      </div>
    );
  }

  return (
    <article
      data-message-content
      data-message-presentation={presentationName}
      data-message-density={density}
      data-text-role="body"
      className={contentClass}
    >
      {children}
    </article>
  );
}
