import type { YunbaoOrderedBlock, YunbaoRunTurn } from '../types';
import { projectConversationPromptEnvelope } from './conversationPromptEnvelope';
import { fetchYunbaoRunSnapshot } from './yunbaoRunSnapshotApi';
import type { YunbaoRuntimePort } from './yunbaoRuntimePort';

export interface ConversationReferenceInput {
  runId: string;
  title: string;
  turns: readonly YunbaoRunTurn[];
  maxChars?: number;
}

export interface ConversationReferenceLoadInput {
  runId: string;
  title: string;
  maxChars?: number;
}

export interface CanonicalConversationEntry {
  turnId: string;
  origin: 'user' | 'assistant';
  label: '你' | '云宝';
  text: string;
}

export interface CanonicalConversationMessageEntry extends CanonicalConversationEntry {
  messageId: string;
}

function visibleSkillActivationText(
  block: Extract<YunbaoOrderedBlock, { kind: 'skill-activation' }>,
): string {
  const command = `/${block.payload.name.trim()}`;
  const args = block.payload.args?.trim();
  return args ? `${command} ${args}` : command;
}

function directConversationBlockText(block: YunbaoOrderedBlock): string {
  if (
    block.kind === 'user-text'
    || block.kind === 'narration'
    || block.kind === 'answer'
    || block.kind === 'compaction'
  ) return block.payload.text.trim();
  if (block.kind === 'system' && 'text' in block.payload) {
    return block.payload.text.trim();
  }
  if (block.kind === 'error') return block.payload.message.trim();
  if (block.kind === 'skill-activation') return visibleSkillActivationText(block);
  return '';
}

function structuredConversationBlockText(block: YunbaoOrderedBlock): string {
  if (block.kind === 'interaction-receipt') {
    if ('question' in block.payload) return `待确认：${block.payload.question}`;
    const card = block.payload as unknown as Record<string, unknown>;
    const title = String(card.title ?? card.goal ?? '执行计划').trim();
    return `计划：${title}`;
  }
  if (block.kind === 'todo-receipt') {
    return block.payload
      .map((item) => `[${item.status}] ${item.content}`)
      .join('\n');
  }
  if (block.kind === 'verification') {
    return `验证：${block.payload.summary ?? ''}`.trim();
  }
  if (block.kind === 'diff') return `变更：${block.payload.title}`;
  return '';
}

/**
 * One canonical visible-text projection for Timeline helpers, references,
 * exports and Notes. Runtime/provider fields have already stopped at the
 * YunbaoRunSnapshot adapter boundary.
 */
export function projectCanonicalMessageText(
  blocks: readonly YunbaoOrderedBlock[],
  origin: YunbaoRunTurn['origin'],
  options: {
    structuredFallback?: boolean;
    unwrapUserEnvelope?: boolean;
    separator?: string;
  } = {},
): string {
  let direct = '';
  let continuing = false;
  for (const block of blocks) {
    const fragment = block.kind === 'answer' && (continuing || block.payload.continues);
    const text = block.kind === 'user-text' && options.unwrapUserEnvelope !== false
      ? projectConversationPromptEnvelope(block.payload.text, block.payload.sourcePrompts).visibleText.trim()
      : fragment ? block.payload.text : directConversationBlockText(block);
    if (!text) continue;
    direct += (direct && !continuing ? options.separator ?? '\n' : '') + text;
    continuing = block.kind === 'answer' && Boolean(block.payload.continues);
  }
  const visibleDirect = direct;
  if (visibleDirect) return visibleDirect;
  if (options.structuredFallback === false) return '';
  return blocks
    .map(structuredConversationBlockText)
    .filter(Boolean)
    .join('\n');
}

export function projectCanonicalConversationMessages(
  turns: readonly YunbaoRunTurn[],
): CanonicalConversationMessageEntry[] {
  return turns.flatMap((turn) => {
    const origin = turn.origin;
    if (origin !== 'user' && origin !== 'assistant') return [];
    const blocksByMessageId = new Map<string, YunbaoOrderedBlock[]>();
    for (const block of turn.blocks) {
      const group = blocksByMessageId.get(block.messageId) ?? [];
      group.push(block);
      blocksByMessageId.set(block.messageId, group);
    }
    const messageOrder = Array.from(new Set([
      ...turn.messageIds,
      ...turn.blocks.map((block) => block.messageId),
    ]));
    return messageOrder.flatMap((messageId) => {
      const text = projectCanonicalMessageText(
        blocksByMessageId.get(messageId) ?? [],
        origin,
      );
      if (!text) return [];
      return [{
        messageId,
        turnId: turn.turnId,
        origin,
        label: origin === 'user' ? '你' : '云宝',
        text,
      }];
    });
  });
}

export function projectCanonicalConversationEntries(
  turns: readonly YunbaoRunTurn[],
): CanonicalConversationEntry[] {
  const messages = projectCanonicalConversationMessages(turns);
  const entries: CanonicalConversationEntry[] = [];
  for (const message of messages) {
    const previous = entries.at(-1);
    if (previous?.turnId === message.turnId) {
      previous.text = `${previous.text}\n${message.text}`;
      continue;
    }
    entries.push({
      turnId: message.turnId,
      origin: message.origin,
      label: message.label,
      text: message.text,
    });
  }
  return entries;
}

/**
 * Build an immutable, bounded snapshot for a `# conversation` composer
 * reference. The source run id remains in the payload; the target model sees
 * the same canonical turns used by the fixed-G2 presentation contract.
 */
export function buildConversationReferenceSnapshot(
  input: ConversationReferenceInput,
): string {
  const maxChars = Math.max(120, input.maxChars ?? 16_000);
  const title = input.title.trim() || input.runId;
  const header = `来源会话：${title}\n来源会话ID：${input.runId}`;
  const available = Math.max(0, maxChars - header.length - 2);
  const selected: string[] = [];
  let used = 0;
  const entries = projectCanonicalConversationEntries(input.turns);

  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    const line = `${entry.label}：${entry.text}`;
    const separator = selected.length ? 2 : 0;
    if (used + separator + line.length <= available) {
      selected.unshift(line);
      used += separator + line.length;
      continue;
    }
    if (!selected.length && available > 1) {
      const suffix = line.slice(-Math.max(1, available - 1));
      selected.unshift(`…${suffix}`.slice(-available));
    }
    break;
  }

  const snapshot = selected.length ? `${header}\n\n${selected.join('\n\n')}` : header;
  return snapshot.slice(0, maxChars);
}

/**
 * Resolve an inactive conversation into one immutable Composer attachment.
 * The visible input component never sees YunbaoRunSnapshot or its block shape;
 * Runtime selection, empty-run checks and canonical text projection terminate
 * in this Product/Data service boundary.
 */
export async function loadConversationReferenceSnapshot(
  input: ConversationReferenceLoadInput,
  port?: YunbaoRuntimePort,
): Promise<string> {
  const snapshot = await fetchYunbaoRunSnapshot(input.runId, port);
  if (snapshot.messageEnvelopes.length === 0) {
    throw new Error('该对话还没有可引用的内容');
  }
  return buildConversationReferenceSnapshot({
    ...input,
    turns: snapshot.turns,
  });
}
