import { invoke, isTauri } from '@tauri-apps/api/core';

/** Export the caller's canonical text, not a second transcript or task backup. */
export async function exportSessionMarkdown(filename: string, content: string): Promise<string> {
  return exportText(filename, content, 'markdown');
}

/** Export the already rendered SVG; do not ask a second renderer or model. */
export async function exportDiagramSvg(filename: string, content: string): Promise<string> {
  return exportText(filename, content, 'svg');
}

async function exportText(filename: string, content: string, format: 'markdown' | 'svg'): Promise<string> {
  if (isTauri()) {
    // The native command owns the save dialog and only writes the chosen path.
    const path = await invoke<string | null>('clutch_export_session_markdown', {
      filename, content, ...(format === 'svg' ? { format } : {}),
    });
    return path ? `已保存到 ${path}` : '已取消导出';
  }
  const url = URL.createObjectURL(new Blob([content], {
    type: format === 'svg' ? 'image/svg+xml;charset=utf-8' : 'text/markdown;charset=utf-8',
  }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  try { anchor.click(); }
  finally {
    anchor.remove();
    // Give the browser download consumer time to acquire the object URL.
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return '已请求浏览器下载，请在下载列表核对。';
}
