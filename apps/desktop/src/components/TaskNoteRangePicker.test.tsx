import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { TaskNoteRangePicker } from './TaskNoteRangePicker';

describe('readable source range host boundary', () => {
  it('renders without App services and never reads or organizes on opening', () => {
    const readOptions = vi.fn();
    const onChange = vi.fn();
    const html = renderToStaticMarkup(<TaskNoteRangePicker active disabled={false} readOptions={readOptions} onChange={onChange} />);
    expect(html).toContain('全部已保留来源');
    expect(html).not.toContain('消息 ID');
    expect(readOptions).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
  });
  it('does not invent a source capability for a read-only host', () => {
    const html = renderToStaticMarkup(<TaskNoteRangePicker active disabled={false} onChange={vi.fn()} />);
    expect(html).toContain('当前宿主未提供对话范围预览');
    expect(html).toMatch(/<button[^>]*disabled[^>]*><span[^>]*>选择一段对话/);
  });
});
