export type ChatMessagePresentationInput = {
  isUser: boolean;
  selectionMode: boolean;
  selected: boolean;
};

export type ChatMessagePresentation = {
  rowClassName: string;
  selectionClassName: string;
  surfaceClassName: string;
};

/** Keep user chrome while ordinary assistant replies stay an open reading surface. */
export function chatMessagePresentation({
  isUser,
  selectionMode,
  selected,
}: ChatMessagePresentationInput): ChatMessagePresentation {
  const selectionClassName = selectionMode
    ? selected
      ? 'is-message-selected'
      : 'is-message-unselected'
    : '';
  const surfaceClassName = isUser
    ? 'u-bub'
    : 'yunbao-chat-assistant-document';

  return {
    rowClassName: isUser ? 'u-turn' : 'yunbao-chat-assistant-turn',
    selectionClassName,
    surfaceClassName: `${surfaceClassName} ${selectionClassName}`.trim(),
  };
}
