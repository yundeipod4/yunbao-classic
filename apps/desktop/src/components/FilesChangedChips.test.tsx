import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FilesChangedChips } from './FilesChangedChips';

describe('large changed-file lists', () => {
  const paths = Array.from({ length: 100 }, (_, index) => `src/file-${index}.ts`);
  it('initially renders only eight message rows without losing the total', () => {
    const html = renderToStaticMarkup(<FilesChangedChips paths={paths} label="100 个文件" runId="source-run" />);
    expect(html.match(/data-testid="workspace-output-row"/gu)).toHaveLength(8);
    expect(html).toContain('100 个文件');
    expect(html).toContain('aria-expanded="false"');
  });
  it('keeps small cards and the separate Dock complete', () => {
    const small = renderToStaticMarkup(<FilesChangedChips paths={paths.slice(0, 8)} label="8 个文件" />);
    expect(small).not.toContain('aria-expanded');
    const dock = renderToStaticMarkup(<FilesChangedChips paths={paths} label="100 个文件" surface="dock" />);
    expect(dock.match(/data-testid="workspace-output-row"/gu)).toHaveLength(100);
  });
});
