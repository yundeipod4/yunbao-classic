export function findQuoteDomRange(
  element: HTMLElement,
  quote: string,
  preferredStart?: number | null,
  preferredEnd?: number | null,
  anchorKind: 'source' | 'dom-text-v1' = 'source',
  strict = false,
): Range | null {
  const needle = quote.trim();
  if (!needle) return null;
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  let combined = '';
  let current = walker.nextNode();
  while (current) {
    nodes.push(current as Text);
    combined += current.textContent ?? '';
    current = walker.nextNode();
  }
  const preferredRangeIsValid = (
    Number.isInteger(preferredStart)
    && Number.isInteger(preferredEnd)
    && Number(preferredStart) >= 0
    && Number(preferredEnd) >= Number(preferredStart)
    && (
      (!strict && anchorKind === 'dom-text-v1')
      || combined.slice(Number(preferredStart), Number(preferredEnd)) === needle
    )
    && Number(preferredEnd) <= combined.length
  );
  if (strict && !preferredRangeIsValid) return null;
  const start = preferredRangeIsValid
    ? Number(preferredStart)
    : combined.indexOf(needle);
  if (start < 0) return null;
  const end = start + needle.length;
  let cursor = 0;
  let startNode: Text | null = null;
  let endNode: Text | null = null;
  let startOffset = 0;
  let endOffset = 0;
  for (const node of nodes) {
    const next = cursor + (node.textContent?.length ?? 0);
    if (!startNode && start >= cursor && start < next) {
      startNode = node;
      startOffset = start - cursor;
    }
    if (endNode === null && end >= cursor && end <= next) {
      endNode = node;
      endOffset = end - cursor;
      break;
    }
    cursor = next;
  }
  if (!startNode || !endNode) return null;
  const range = document.createRange();
  range.setStart(startNode, startOffset);
  range.setEnd(endNode, endOffset);
  return range;
}

export function domTextOffset(element: HTMLElement, container: Node, offset: number): number | null {
  try {
    const prefix = document.createRange();
    prefix.selectNodeContents(element);
    prefix.setEnd(container, offset);
    return prefix.toString().length;
  } catch {
    return null;
  }
}

export function selectQuoteInElement(
  element: HTMLElement,
  quote: string,
  preferredStart?: number | null,
  preferredEnd?: number | null,
  anchorKind: 'source' | 'dom-text-v1' = 'source',
  strict = false,
): boolean {
  const range = findQuoteDomRange(
    element,
    quote,
    preferredStart,
    preferredEnd,
    anchorKind,
    strict,
  );
  if (!range) return false;
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  return true;
}
