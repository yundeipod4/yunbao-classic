import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import {
  ComposerAnnotationsPopover,
  annotationDraftForCommit,
} from './ComposerAnnotationsPopover';

describe('composer context preview contrast', () => {
  it('renders a light annotation surface with directly editable comment text', () => {
    const html = renderToStaticMarkup(
      React.createElement(ComposerAnnotationsPopover, {
        annotations: [{
          id: 'ann-1',
          sourceLabel: '所选文本',
          quote: '长任务完成推送到你手机',
          comment: '这个能力应删除吧',
          persistedComment: '这个能力应删除吧',
        }],
        onChange: () => undefined,
        onRemove: () => undefined,
        onSave: () => undefined,
      }),
    );

    expect(html).toContain('data-tone="light"');
    expect(html).toContain('data-surface-contract="annotation"');
    expect(html).toContain('data-annotation-editor="ann-1"');
    expect(html).toContain('data-text-role="meta"');
    expect(html).toContain('data-text-role="body"');
    expect(html).toContain('data-text-role="control"');
    expect(html).toContain('<textarea');
    expect(html).toContain('aria-label="修改第 1 条批注"');
    expect(html).toContain('这个能力应删除吧');
    expect(html).toContain('data-icon-name="close"');
    expect(html).not.toMatch(/text-\[(11|11\.5)px\]/u);
    expect(html).not.toContain('yunbao-inverse-popover-surface');
  });

  it('compares blur commits with the persisted value rather than the live draft prop', () => {
    expect(annotationDraftForCommit(' 改成只保留桌面提醒 ', '旧评论')).toBe(
      '改成只保留桌面提醒',
    );
    expect(annotationDraftForCommit('旧评论', '旧评论')).toBeNull();
    expect(annotationDraftForCommit('   ', '旧评论')).toBeNull();
  });
});
