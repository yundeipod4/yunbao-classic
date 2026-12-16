import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { ConversationMessageSurface } from './ConversationMessageSurface';

describe('ConversationMessageSurface', () => {
  it('reuses the canonical open assistant presentation at panel density', () => {
    const html = renderToStaticMarkup(
      <ConversationMessageSurface role="assistant" density="panel">
        开放式回答
      </ConversationMessageSurface>,
    );

    expect(html).toContain('data-message-presentation="open-assistant"');
    expect(html).toContain('data-message-density="panel"');
    expect(html).toContain('yunbao-chat-assistant-document');
    expect(html).not.toContain('g2-chat-type-body');
    expect(html).not.toContain('data-message-card');
  });

  it('reuses the compact user presentation without creating another owner', () => {
    const html = renderToStaticMarkup(
      <ConversationMessageSurface role="user" density="panel">
        用户问题
      </ConversationMessageSurface>,
    );

    expect(html).toContain('data-message-presentation="compact-user"');
    expect(html).toContain('class="g2-conversation-message-row u-turn"');
    expect(html).toContain('class="u-bub"');
    expect(html).not.toContain('g2-chat-type-body');
  });
});
