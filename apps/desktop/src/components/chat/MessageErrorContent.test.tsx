import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MessageErrorContent } from './MessageErrorContent';

describe('original error surface disclosure', () => {
  it('shows a readable cause and keeps the full failed answer in a closed keyboard-accessible disclosure', () => {
    const html = renderToStaticMarkup(<MessageErrorContent presentation={{ errorMessage: '回答为 204 字，超过 180 字限制。',
      errorDetails: [{ blockId: 'original-error', text: '完整失败原文与依据\n末尾不可丢失' }] }} renderMarkdown={text => <p>{text}</p>} />);
    expect(html).toContain('<p>回答为 204 字，超过 180 字限制。</p><details');
    expect(html).not.toContain(' open');
    expect(html).toContain('<summary>查看未通过的回答与错误详情</summary>');
    expect(html).toContain('完整失败原文与依据\n末尾不可丢失');
  });
  it('keeps ordinary failures visible without an empty disclosure', () => {
    const html = renderToStaticMarkup(<MessageErrorContent presentation={{ errorMessage: 'Permission denied', errorDetails: [] }}
      renderMarkdown={text => <p>{text}</p>} />);
    expect(html).toBe('<p>Permission denied</p>');
  });
});
