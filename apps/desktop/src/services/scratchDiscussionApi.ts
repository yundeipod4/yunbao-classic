import { SIDECAR_BASE, sidecarFetch } from './sidecarUrl';
import type { TaskNoteMaterial } from '@yunbao/workstation-shared-types';

export type ScratchDiscussionMessage = {
  id?: string;
  role: 'user' | 'assistant';
  content: string;
  thinking?: string;
  thinkingStreaming?: boolean;
  lifecycle?: 'streaming' | 'sealed' | 'failed';
};

export type ScratchDiscussionStreamEvent = {
  requestId: string;
  turnId: string;
  messageId: string;
  seq: number;
  lifecycle: 'started' | 'delta' | 'sealed' | 'failed';
  kind: 'started' | 'reasoning_delta' | 'text_delta' | 'completed' | 'error';
  sourceStatus?: 'resolved' | 'missing';
  delta?: string;
  reply?: string;
  message?: string;
};

export type ScratchDiscussionSummary = {
  anchor: string;
  focus: string;
  conclusion: string;
  sourceMessageId?: string;
  sourceUnavailable?: true;
};

const COMPOSER_SCRATCH_START = '【云宝侧聊上下文】';
const COMPOSER_SCRATCH_END = '【/云宝侧聊上下文】';
const SCRATCH_CONTINUE = '请将以上作为补充上下文，继续当前主线。';

const SCRATCH_LIFECYCLES = new Set(['started', 'delta', 'sealed', 'failed']);
const SCRATCH_EVENT_KINDS = new Set([
  'started',
  'reasoning_delta',
  'text_delta',
  'completed',
  'error',
]);

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function parseScratchDiscussionStreamEvent(
  line: string,
): ScratchDiscussionStreamEvent {
  let raw: Record<string, unknown>;
  try {
    const parsed = JSON.parse(line) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('event is not an object');
    }
    raw = parsed as Record<string, unknown>;
  } catch (error) {
    throw new Error('Invalid side-chat stream event', { cause: error });
  }

  const requestId = raw.request_id;
  const turnId = raw.turn_id;
  const messageId = raw.message_id;
  const seq = raw.seq;
  const lifecycle = raw.lifecycle;
  const kind = raw.kind;
  if (
    !nonEmptyString(requestId)
    || !nonEmptyString(turnId)
    || !nonEmptyString(messageId)
    || !Number.isInteger(seq)
    || Number(seq) < 0
    || typeof lifecycle !== 'string'
    || !SCRATCH_LIFECYCLES.has(lifecycle)
    || typeof kind !== 'string'
    || !SCRATCH_EVENT_KINDS.has(kind)
  ) {
    throw new Error('Invalid side-chat stream event');
  }
  if (
    (kind === 'reasoning_delta' || kind === 'text_delta')
    && typeof raw.delta !== 'string'
  ) {
    throw new Error('Invalid side-chat stream event');
  }
  if (kind === 'completed' && typeof raw.reply !== 'string') {
    throw new Error('Invalid side-chat stream event');
  }
  if (kind === 'error' && !nonEmptyString(raw.message)) {
    throw new Error('Invalid side-chat stream event');
  }
  const expectedLifecycle = kind === 'started' ? 'started'
    : kind === 'completed' ? 'sealed' : kind === 'error' ? 'failed' : 'delta';
  if (lifecycle !== expectedLifecycle) throw new Error('Invalid side-chat stream event lifecycle');

  return {
    requestId,
    turnId,
    messageId,
    seq: Number(seq),
    lifecycle: lifecycle as ScratchDiscussionStreamEvent['lifecycle'],
    kind: kind as ScratchDiscussionStreamEvent['kind'],
    ...(raw.source_status === 'resolved' || raw.source_status === 'missing' ? { sourceStatus: raw.source_status } : {}),
    ...(typeof raw.delta === 'string' ? { delta: raw.delta } : {}),
    ...(typeof raw.reply === 'string' ? { reply: raw.reply } : {}),
    ...(typeof raw.message === 'string' ? { message: raw.message } : {}),
  };
}

export async function streamScratchDiscussion(
  params: {
    requestId: string;
    runId: string;
    text: string;
    anchor?: string;
    history?: ScratchDiscussionMessage[];
    signal?: AbortSignal;
    sourceMessageId?: string;
    taskNoteMaterials?: TaskNoteMaterial[];
  },
  onEvent: (event: ScratchDiscussionStreamEvent) => void,
): Promise<void> {
  const response = await sidecarFetch(`${SIDECAR_BASE}/api/yunbao/chat/scratch/stream`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      request_id: params.requestId,
      run_id: params.runId,
      text: params.text,
      ...(params.sourceMessageId ? { source_message_id: params.sourceMessageId } : {}),
      anchor: params.anchor ?? '',
      ...(params.taskNoteMaterials?.length ? { task_note_materials: params.taskNoteMaterials } : {}),
      history: (params.history ?? []).map(({ role, content }) => ({ role, content })),
    }),
    signal: params.signal,
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as {
      detail?: { message?: string; message_zh?: string } | string;
    };
    const detail = typeof body.detail === 'string'
      ? body.detail
      : body.detail?.message_zh || body.detail?.message;
    throw new Error(detail || `临时讨论请求失败（HTTP ${response.status}）`);
  }
  if (!response.body) {
    throw new Error('临时讨论没有收到流式响应');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let lastSeq = -1;
  let terminal: ScratchDiscussionStreamEvent | undefined;
  let identity: Pick<ScratchDiscussionStreamEvent, 'turnId' | 'messageId'> | undefined;

  const consumeLine = (line: string) => {
    if (!line.trim()) return;
    const event = parseScratchDiscussionStreamEvent(line);
    if (terminal || event.requestId !== params.requestId || event.seq !== lastSeq + 1
      || (event.kind === 'started') !== (lastSeq === -1)
      || (identity && (identity.turnId !== event.turnId || identity.messageId !== event.messageId))) {
      throw new Error('Invalid side-chat stream event order or identity');
    }
    identity = event;
    lastSeq = event.seq;
    if (event.lifecycle === 'sealed' || event.lifecycle === 'failed') terminal = event;
    else onEvent(event);
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      lines.forEach(consumeLine);
      if (done) break;
    }
    consumeLine(buffer);
    if (!terminal) throw new Error('临时讨论流在完成前中断');
    onEvent(terminal);
  } finally {
    reader.releaseLock();
  }
}

export function summarizeScratchDiscussion(params: {
  anchor?: string;
  messages: ScratchDiscussionMessage[];
  loading?: boolean;
  error?: string | null;
}): ScratchDiscussionSummary | null {
  if (params.loading || params.error) return null;
  const lastUserIndex = params.messages.findLastIndex((item) => item.role === 'user');
  const lastUser = params.messages[lastUserIndex];
  const lastAssistant = params.messages.at(-1);
  if (!lastUser?.content.trim() || lastUserIndex === params.messages.length - 1
    || lastAssistant?.role !== 'assistant' || !lastAssistant.content.trim()
    || (lastAssistant.lifecycle && lastAssistant.lifecycle !== 'sealed')) return null;
  const summary = {
    anchor: params.anchor?.trim() ?? '',
    focus: lastUser?.content.trim() ?? '',
    conclusion: lastAssistant?.content.trim() ?? '',
  };
  return summary.anchor || summary.focus || summary.conclusion ? summary : null;
}

export function formatScratchDiscussionForMain(
  summary: ScratchDiscussionSummary,
  prompt = '',
): string {
  const anchor = summary.anchor
    ? `引用片段：\n> ${summary.anchor.replace(/\n/g, '\n> ')}\n\n`
    : '';
  // A literal delimiter in returned prose is a quotation, not the outer boundary.
  const quoteClosingLines = (value: string) => value.split('\n').map(line =>
    line.trimEnd() === COMPOSER_SCRATCH_END ? `> ${line}` : line).join('\n');
  const focus = summary.focus ? `本次聚焦：\n${quoteClosingLines(summary.focus)}\n\n` : '';
  const source = summary.sourceMessageId ? `来源消息：${JSON.stringify(summary.sourceMessageId)}\n`
    : summary.sourceUnavailable ? '原消息已不可用，仅引用选段。\n' : '';
  const conclusion = summary.conclusion ? `临时结论：\n${quoteClosingLines(summary.conclusion)}\n\n` : '';
  return [
    `${COMPOSER_SCRATCH_START} 1 条`,
    `${source}${anchor}${focus}${conclusion}${SCRATCH_CONTINUE}`,
    COMPOSER_SCRATCH_END,
    prompt.trim(),
  ].filter(Boolean).join('\n\n');
}

export function splitScratchDiscussionContext(text: string): {
  visibleText: string;
  scratchCount: number;
} {
  if (!text.startsWith(COMPOSER_SCRATCH_START)) {
    return { visibleText: text, scratchCount: 0 };
  }
  // Previously saved transfers may contain an unescaped delimiter in their
  // conclusion. Prefer the producer's footer, then accept the legacy whole line.
  const footer = `\n${SCRATCH_CONTINUE}\n\n`;
  const footerStart = text.indexOf(footer + COMPOSER_SCRATCH_END);
  const endIndex = footerStart >= 0 ? footerStart + footer.length
    : new RegExp(`^${COMPOSER_SCRATCH_END}\\r?$`, 'mu').exec(text)?.index;
  if (endIndex === undefined) return { visibleText: text, scratchCount: 0 };
  return {
    visibleText: text.slice(endIndex + COMPOSER_SCRATCH_END.length).trimStart(),
    scratchCount: 1,
  };
}
