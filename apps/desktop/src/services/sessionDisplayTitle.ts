import type { SessionRecord } from './runApi';

const SEGMENT_SUFFIX = /\s*·\s*段\d+\s*$/u;
const BUILTIN_AGENT_ONLY = /^@?云宝助手$/u;
const BUILTIN_AGENT_PREFIX = /^@云宝助手(?=$|[\s:：·,，\-—])/u;
const LEADING_SEPARATOR = /^[\s:：·,，\-—]+/u;
const MEANINGFUL_TITLE = /[\p{L}\p{N}]/u;

export function cleanSessionDisplayTitle(value?: string): string {
  const title = String(value ?? '').replace(SEGMENT_SUFFIX, '').trim();
  if (!title || BUILTIN_AGENT_ONLY.test(title)) return '';
  const cleaned = title.replace(BUILTIN_AGENT_PREFIX, '').replace(LEADING_SEPARATOR, '').trim();
  return MEANINGFUL_TITLE.test(cleaned) ? cleaned : '';
}

export function sessionDisplayTitle(
  session: SessionRecord,
  fallback = '新建会话',
): string {
  return (
    cleanSessionDisplayTitle(session.title)
    || cleanSessionDisplayTitle(session.workflow_id)
    || fallback
  );
}
