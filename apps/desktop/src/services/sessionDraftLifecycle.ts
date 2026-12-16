import { collectComposerSkillInvocations } from './composerPickerSelection';
import { IMAGE_MARKER_RE, VIDEO_MARKER_RE } from './chatMediaContent';
import { importedDocumentName } from './workspacePathLinks';
import type { SessionRecord } from './runApi';
import { projectConversationPromptEnvelope } from './conversationPromptEnvelope';

export interface RegisterDraftSessionInput {
  getSessions: () => readonly SessionRecord[];
  runId: string;
  create: () => Promise<SessionRecord>;
  commit: (record: SessionRecord) => void;
}

export interface RegisterDraftSessionResult {
  created: boolean;
  record: SessionRecord;
}

/**
 * A blank chat is frontend-only. The first real send must create the backend
 * record successfully before the session is allowed into the local sidebar.
 */
export async function registerDraftSessionBeforeSend(
  input: RegisterDraftSessionInput,
): Promise<RegisterDraftSessionResult> {
  const existing = input.getSessions().find((session) => session.run_id === input.runId);
  if (existing) {
    return { created: false, record: existing };
  }

  const record = await input.create();
  input.commit(record);
  return { created: true, record };
}

const FILE_MARKER = /\[file:\s*([^\]]+)\]/giu;
const URL_MARKER = /https?:\/\/\S+/giu;
const MEANINGFUL_TITLE = /[\p{L}\p{N}]/u;
const EDGE_PUNCTUATION = /^[\p{P}\p{S}\s]+|[\p{P}\p{S}\s]+$/gu;
const BUILTIN_AGENT_PREFIX = /^\s*@?云宝助手(?:\s*[:：,，-]\s*|\s+|$)/u;

function cleanTitleCandidate(value: string): string {
  const cleaned = value.replace(/\s+/gu, ' ').trim().replace(EDGE_PUNCTUATION, '').trim();
  return MEANINGFUL_TITLE.test(cleaned) ? cleaned : '';
}

export function firstMessageSessionTitle(text: string, fallback: string): string {
  const envelope = projectConversationPromptEnvelope(text);
  const visibleText = envelope.visibleText.replace(IMAGE_MARKER_RE, ' ').replace(VIDEO_MARKER_RE, ' ');
  const skillCommands = collectComposerSkillInvocations(visibleText).map(key => `/skill:${key}`);
  let attachmentFallback = '';
  let urlFallback = '';

  for (const rawLine of visibleText.split(/\r?\n/u)) {
    let line = rawLine.trim();
    while (line.startsWith('/skill:')) {
      const [command] = line.split(/\s/u, 1);
      if (!skillCommands.includes(command)) break;
      line = line.slice(command.length).trimStart();
    }
    if (!line) continue;

    FILE_MARKER.lastIndex = 0;
    const attachment = FILE_MARKER.exec(line);
    if (!attachmentFallback && attachment?.[1]) {
      const normalized = attachment[1].trim().replaceAll('\\', '/');
      attachmentFallback = importedDocumentName(normalized) ?? normalized.split('/').filter(Boolean).at(-1) ?? '';
    }

    FILE_MARKER.lastIndex = 0;
    URL_MARKER.lastIndex = 0;
    const url = URL_MARKER.exec(line);
    if (!urlFallback && url?.[0]) {
      try {
        urlFallback = new URL(url[0]).hostname;
      } catch {
        urlFallback = url[0];
      }
    }

    FILE_MARKER.lastIndex = 0;
    URL_MARKER.lastIndex = 0;
    const cleaned = line
      .replace(FILE_MARKER, ' ')
      .replace(URL_MARKER, ' ')
      .replace(BUILTIN_AGENT_PREFIX, ' ')
      .replace(/\s+/gu, ' ');
    const candidate = cleanTitleCandidate(cleaned);
    if (candidate) return candidate.slice(0, 80);
  }

  return cleanTitleCandidate(attachmentFallback)
    || cleanTitleCandidate(urlFallback)
    || cleanTitleCandidate(envelope.noteNames[0] ?? '')
    || cleanTitleCandidate(fallback)
    || fallback.trim().slice(0, 80);
}
