import { createWorkspaceNote } from './notesApi';

type CreatedWorkspaceNote = { path: string; name: string };
type CreateWorkspaceNote = (
  title: string,
  content: string,
) => Promise<CreatedWorkspaceNote>;

export function workspaceNoteTitle(content: string): string {
  return content
    .split('\n')
    .map((line) => line.trim().replace(/^#+\s*/, ''))
    .find(Boolean)
    ?.slice(0, 40) ?? '对话笔记';
}

export async function saveMessageAsWorkspaceNote(
  canonicalText: string | undefined,
  createNote: CreateWorkspaceNote = createWorkspaceNote,
): Promise<CreatedWorkspaceNote | null> {
  const content = canonicalText?.trim() ?? '';
  if (!content) return null;
  return createNote(workspaceNoteTitle(content), content);
}

export async function saveSelectedMessagesAsWorkspaceNote(
  canonicalTexts: readonly string[],
  createNote: CreateWorkspaceNote = createWorkspaceNote,
): Promise<CreatedWorkspaceNote | null> {
  const selected = canonicalTexts.map((content) => content.trim()).filter(Boolean);
  if (!selected.length) return null;
  const content = selected.join('\n\n---\n\n');
  return createNote(workspaceNoteTitle(selected[0]), content);
}
