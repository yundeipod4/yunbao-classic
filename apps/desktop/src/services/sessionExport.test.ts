import { afterEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { exportSessionMarkdown, exportDiagramSvg } from './sessionExport';
import { copySessionText } from './sessionMarkdown';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: () => true }));
afterEach(() => { vi.resetAllMocks(); vi.unstubAllGlobals(); });

describe('desktop session export and clipboard', () => {
  it('exports SVG through the existing native save owner and keeps cancel distinct', async () => {
    vi.mocked(invoke).mockResolvedValueOnce('/tmp/diagram.svg').mockResolvedValueOnce(null);
    expect(await exportDiagramSvg('diagram.svg', '<svg/>')).toBe('已保存到 /tmp/diagram.svg');
    expect(invoke).toHaveBeenCalledWith('clutch_export_session_markdown', {
      filename: 'diagram.svg', content: '<svg/>', format: 'svg',
    });
    expect(await exportDiagramSvg('diagram.svg', '<svg/>')).toBe('已取消导出');
    vi.mocked(invoke).mockRejectedValueOnce(new Error('磁盘只读'));
    await expect(exportDiagramSvg('diagram.svg', '<svg/>')).rejects.toThrow('磁盘只读');
  });
  it('waits for native file write and distinguishes cancel from saved', async () => {
    vi.mocked(invoke).mockResolvedValueOnce('/tmp/对话.md').mockResolvedValueOnce(null);
    expect(await exportSessionMarkdown('对话.md', '# 中文\n正文')).toBe('已保存到 /tmp/对话.md');
    expect(invoke).toHaveBeenCalledWith('clutch_export_session_markdown', { filename: '对话.md', content: '# 中文\n正文' });
    expect(await exportSessionMarkdown('对话.md', '# 中文')).toBe('已取消导出');
  });
  it('does not report native write failure as download success', async () => {
    vi.mocked(invoke).mockRejectedValue(new Error('磁盘只读'));
    await expect(exportSessionMarkdown('对话.md', '正文')).rejects.toThrow('磁盘只读');
  });
  it('reports unavailable clipboard and propagates a rejected write', async () => {
    vi.stubGlobal('navigator', {});
    await expect(copySessionText('正文')).rejects.toThrow('剪贴板不可用');
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn().mockRejectedValue(new Error('denied')) } });
    await expect(copySessionText('正文')).rejects.toThrow('denied');
  });
});
