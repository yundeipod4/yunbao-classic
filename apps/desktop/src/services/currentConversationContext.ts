import { importedDocumentName } from './workspacePathLinks';
import type { ConversationScope } from './conversationScope';
import type { YunbaoMessageEnvelope } from '../types';
import { projectConversationPromptEnvelope } from './conversationPromptEnvelope';

export type CurrentContextKind =
  | 'annotation'
  | 'scratch'
  | 'message_quote'
  | 'note_snapshot'
  | 'active_note'
  | 'attachment';

export interface CurrentContextLabel {
  kind: CurrentContextKind;
  label: string;
}

export interface CurrentContextMessage {
  id: string;
  role: 'user' | 'assistant';
  author: string;
  text: string;
  explicitContexts: CurrentContextLabel[];
}

export interface CurrentConversationContextSnapshot {
  runId: string;
  scope: ConversationScope;
  scopeLabel: '主任务' | '笔记陪写';
  sessionTitle: string;
  engineLabel: string;
  contextUsed: number;
  contextWindow: number;
  messages: CurrentContextMessage[];
  earlierMessageCount: number;
  pendingContexts: CurrentContextLabel[];
  includesLongTermMemory: false;
}

export interface BuildCurrentConversationContextInput {
  runId: string;
  scope: ConversationScope;
  sessionTitle: string;
  messages: readonly YunbaoMessageEnvelope[];
  conversationTextByMessageId: Readonly<Record<string, string>>;
  contextUsed: number;
  contextWindow: number;
  engineLabel: string;
  earlierMessageCount?: number;
  pendingContexts?: readonly CurrentContextLabel[];
}

function exposeMessageContext(
  source: YunbaoMessageEnvelope,
  conversationTextByMessageId: Readonly<Record<string, string>>,
): CurrentContextMessage {
  const isUser = source.origin === 'user';
  const explicitContexts: CurrentContextLabel[] = [];
  const envelope = projectConversationPromptEnvelope(source.transportText, source.sourcePrompts);
  if (envelope.scratchCount > 0) {
    explicitContexts.push({
      kind: 'scratch',
      label: `${envelope.scratchCount} 条侧聊结论`,
    });
  }
  if (envelope.annotationCount > 0) {
    explicitContexts.push({
      kind: 'annotation',
      label: `${envelope.annotationCount} 条评论`,
    });
  }
  if (envelope.messageQuoteCount > 0) {
    explicitContexts.push({
      kind: 'message_quote',
      label: `${envelope.messageQuoteCount} 条跨对话引用`,
    });
  }
  if (envelope.noteCount > 0) {
    explicitContexts.push({
      kind: 'note_snapshot',
      label: envelope.noteCount === 1
        ? (envelope.noteNames[0] || '笔记材料')
        : `${envelope.noteCount} 份笔记材料`,
    });
  }
  const attachmentPaths: string[] = [];
  const visibleText = envelope.visibleText.replace(
    /^\[file:\s*([^\]\r\n]+)\]\s*$/gmu,
    (_marker, path: string) => {
      attachmentPaths.push(path.trim());
      return '';
    },
  ).replace(/^\s*\n/gmu, '');
  for (const path of attachmentPaths) {
    explicitContexts.push({
      kind: 'attachment',
      label: importedDocumentName(path) ?? (path.replaceAll('\\', '/').split('/').filter(Boolean).at(-1) || path),
    });
  }
  return {
    id: source.messageId,
    role: isUser ? 'user' : 'assistant',
    author: isUser ? '你' : '云宝',
    text: isUser
      ? visibleText.trim()
      : conversationTextByMessageId[source.messageId] ?? visibleText.trim(),
    explicitContexts,
  };
}

export function buildCurrentConversationContext(
  input: BuildCurrentConversationContextInput,
): CurrentConversationContextSnapshot {
  return {
    runId: input.runId,
    scope: input.scope,
    scopeLabel: input.scope === 'note_companion' ? '笔记陪写' : '主任务',
    sessionTitle: input.sessionTitle,
    engineLabel: input.engineLabel,
    contextUsed: Math.max(0, input.contextUsed || 0),
    contextWindow: Math.max(0, input.contextWindow || 0),
    messages: input.messages.map((message) => exposeMessageContext(
      message,
      input.conversationTextByMessageId,
    )),
    earlierMessageCount: input.earlierMessageCount ?? 0,
    pendingContexts: [...(input.pendingContexts ?? [])],
    includesLongTermMemory: false,
  };
}
