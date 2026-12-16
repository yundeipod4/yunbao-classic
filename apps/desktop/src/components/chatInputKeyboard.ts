/** Return true when Enter should submit the chat input (Shift+Enter = newline). */
export function shouldSubmitChatOnEnter(
  e: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'altKey' | 'ctrlKey' | 'metaKey'>,
  isComposing: boolean,
): boolean {
  if (e.key !== 'Enter') return false;
  if (e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return false;
  return !isComposing;
}

// ── IME 时序护栏（Image#109 修复，云宝原生输入框系统级处理无此问题，WKWebView 需自防）──
// WKWebView(Safari 系) 确认候选词的 Enter 触发顺序是 compositionend → keydown，
// keydown 时 isComposing 已翻 false、组件层 composition ref 也已复位，两道防护全穿透。
// capture 层记录 compositionend 时刻，60ms 宽限窗内的 Enter 一律视为「确认输入」。

export const IME_COMMIT_GRACE_MS = 60;

let lastCompositionEndAt = Number.NEGATIVE_INFINITY;

if (typeof window !== 'undefined') {
  window.addEventListener(
    'compositionend',
    () => {
      lastCompositionEndAt = performance.now();
    },
    true,
  );
}

/** true = 这个 Enter 是输入法在确认候选词，不应触发发送/提交。 */
export function isImeEnter(
  e: Pick<KeyboardEvent, 'isComposing' | 'keyCode'>,
  now: number = typeof performance !== 'undefined' ? performance.now() : Date.now(),
): boolean {
  return e.isComposing || e.keyCode === 229 || now - lastCompositionEndAt < IME_COMMIT_GRACE_MS;
}

/** 仅测试用。 */
export function setCompositionEndAtForTests(t: number): void {
  lastCompositionEndAt = t;
}
