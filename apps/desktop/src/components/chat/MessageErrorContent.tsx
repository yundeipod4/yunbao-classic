import type { ReactNode } from 'react';
import type { ChatFeedTimelineMessagePresentation } from '../chatFeedProjection';

/** Shared content inside the existing main/member error surfaces. */
export function MessageErrorContent({ presentation, renderMarkdown }: {
  presentation: Pick<ChatFeedTimelineMessagePresentation, 'errorMessage' | 'errorDetails'>;
  renderMarkdown: (text: string) => ReactNode;
}) {
  return <>
    {renderMarkdown(presentation.errorMessage ?? '')}
    {presentation.errorDetails.map(detail => <details key={detail.blockId} className="g2-message-error-details">
      <summary>查看未通过的回答与错误详情</summary>
      {renderMarkdown(detail.text)}
    </details>)}
  </>;
}
