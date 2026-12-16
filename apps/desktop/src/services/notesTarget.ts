let activeNotesTarget = '';
const listeners = new Set<(filename: string) => void>();

export function getActiveNotesTarget(): string {
  return activeNotesTarget;
}

export function setActiveNotesTarget(filename: string): void {
  const next = filename.trim();
  if (next === activeNotesTarget) return;
  activeNotesTarget = next;
  listeners.forEach((listener) => listener(next));
}

export function subscribeActiveNotesTarget(
  listener: (filename: string) => void,
): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function noteFallbackApplyContent(text: string): string | null {
  const trigger =
    /(?:点|点击)\s*[「“"]?应用[」”"]?.{0,18}(?:确认|写入|保存)|应用确认后.{0,12}(?:写入|保存)/;
  if (!trigger.test(text) || text.trim().length < 160) return null;
  const paragraphs = text.trim().split(/\n{2,}/);
  while (paragraphs.length > 0 && trigger.test(paragraphs[paragraphs.length - 1])) {
    paragraphs.pop();
  }
  const content = paragraphs.join('\n\n').trim();
  return content.length >= 120 ? content : null;
}
