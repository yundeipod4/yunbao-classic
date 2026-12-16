import { splitComposerAnnotations } from './annotationApi';
import { splitComposerMessageQuotes } from './composerTransfer';
import { splitComposerNoteContexts } from './noteComposerContext';
import { splitScratchDiscussionContext } from './scratchDiscussionApi';
import type { ChatSourcePrompt } from '../types';

export interface ConversationPromptEnvelopeProjection {
  visibleText: string;
  scratchCount: number;
  annotationCount: number;
  messageQuoteCount: number;
  messageQuoteSourceTitles: string[];
  noteCount: number;
  noteNames: string[];
}

/**
 * Canonical Yunbao transport-to-presentation translation for composer context.
 *
 * The send path nests product context in this fixed order:
 * scratch -> annotations -> cross-conversation quotes -> note material snapshots.
 * Editing can prepend another retained envelope to an existing draft, so keep
 * unwrapping recognized leading context until only the visible prompt remains.
 * Every consumer must unwrap through this owner so one message cannot acquire
 * multiple visible interpretations.
 */
export function projectConversationPromptEnvelope(
  text: string,
  sourcePrompts?: readonly ChatSourcePrompt[],
): ConversationPromptEnvelopeProjection {
  const projection: ConversationPromptEnvelopeProjection = {
    visibleText: text,
    scratchCount: 0,
    annotationCount: 0,
    messageQuoteCount: 0,
    messageQuoteSourceTitles: [],
    noteCount: 0,
    noteNames: [],
  };
  if (sourcePrompts?.length) {
    const parts = sourcePrompts.map(part => projectConversationPromptEnvelope(part.text));
    projection.visibleText = parts.map(part => part.visibleText).filter(Boolean).join('\n\n');
    for (const part of parts) {
      projection.scratchCount += part.scratchCount;
      projection.annotationCount += part.annotationCount;
      projection.messageQuoteCount += part.messageQuoteCount;
      projection.messageQuoteSourceTitles.push(...part.messageQuoteSourceTitles);
      projection.noteCount += part.noteCount;
      projection.noteNames.push(...part.noteNames);
    }
    return projection;
  }
  while (true) {
    const scratch = splitScratchDiscussionContext(projection.visibleText);
    const annotations = splitComposerAnnotations(scratch.visibleText);
    const messageQuotes = splitComposerMessageQuotes(annotations.visibleText);
    const notes = splitComposerNoteContexts(messageQuotes.visibleText);
    if (notes.visibleText === projection.visibleText) return projection;

    projection.visibleText = notes.visibleText;
    projection.scratchCount += scratch.scratchCount;
    projection.annotationCount += annotations.annotationCount;
    projection.messageQuoteCount += messageQuotes.quoteCount;
    projection.messageQuoteSourceTitles.push(...messageQuotes.sourceTitles);
    projection.noteCount += notes.noteCount;
    projection.noteNames.push(...notes.noteNames);
  }
}
