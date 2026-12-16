import type { YunbaoRunTurn } from '../types';
import {
  projectCanonicalConversationEntries,
  projectCanonicalConversationMessages,
} from './conversationReference';

function sessionMarkdownTitle(title: string): string {
  return title.trim() || '会话';
}

/** Fixed-G2 export consumes the same canonical turns as Timeline and references. */
export function buildSessionMarkdown(
  title: string,
  turns: readonly YunbaoRunTurn[],
): string {
  const sections = projectCanonicalConversationEntries(turns).map(
    (turn) => `## ${turn.label}\n\n${turn.text}`,
  );
  if (!sections.length) throw new Error('当前没有可复制或导出的对话正文。');
  return [`# ${sessionMarkdownTitle(title)}`, ...sections].join('\n\n');
}

/** Select the last canonical assistant answer without treating activity as dialogue. */
export function buildSessionFinalSummaryMarkdown(
  title: string,
  turns: readonly YunbaoRunTurn[],
): string {
  const latest = turns.findLast((turn) => turn.origin === 'user' || turn.origin === 'assistant');
  const messageId = latest?.messageIds.at(-1) ?? latest?.blocks.at(-1)?.messageId;
  const blocks = latest?.blocks.filter((block) => block.messageId === messageId) ?? [];
  const answers = blocks.filter((block) => block.kind === 'answer' && block.lifecycle === 'sealed');
  if (latest?.origin !== 'assistant' || !answers.length
      || blocks.some((block) => block.kind === 'error'
        || ((block.kind === 'answer' || block.kind === 'narration') && block.lifecycle !== 'sealed'))) {
    throw new Error('当前最后一轮尚无完整回复；过程消息、失败和中止回执不能作为结论。');
  }
  const finalAnswer = projectCanonicalConversationMessages([{ ...latest, blocks: answers }]).at(-1);
  if (!finalAnswer?.text) throw new Error('当前最后一轮尚无完整回复。');
  return `# ${sessionMarkdownTitle(title)}\n\n${finalAnswer.text}`;
}

export async function copySessionText(text: string): Promise<void> {
  if (!navigator.clipboard?.writeText) throw new Error('剪贴板不可用，请检查桌面权限后重试。');
  await navigator.clipboard.writeText(text);
}
