/**
 * 云宝定制（Image#166）：在系统默认浏览器打开链接。
 *
 * Tauri WKWebView 里 `window.open(url, '_blank')` 对外部 http 链接是**空操作**
 * （新窗口创建被拦、也不会移交系统浏览器）——「在浏览器打开」按钮没反应的根因。
 * 正解走 shell-open 插件（capability 已有 `shell:allow-open`）；纯浏览器开发态兜底 window.open。
 */
export async function openExternal(url: string): Promise<void> {
  if (!url) return;
  try {
    // 直接 invoke 插件命令——不引入 @tauri-apps/plugin-shell npm 包（Rust 侧已装，零新依赖）
    const { invoke, isTauri } = await import('@tauri-apps/api/core');
    if (isTauri()) {
      await invoke('plugin:shell|open', { path: url });
      return;
    }
  } catch {
    /* 落到浏览器兜底 */
  }
  window.open(url, '_blank');
}
