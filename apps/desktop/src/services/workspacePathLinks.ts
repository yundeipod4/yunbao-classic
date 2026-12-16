/** Shared path / filename detection for Chat + Terminal preview links. */

import { workspaceMediaUrl } from './sidecarUrl';
import type { SkillReadProvenance, YunbaoSkillSourceTarget } from '@yunbao/workstation-shared-types';

export type SavedToolResult = {turnId: string; toolId: string; truncated: boolean};
export type SavedSkillResult = SavedToolResult & {key: string};
export type MessagePathEvidence = {path: string; skillSource?: YunbaoSkillSourceTarget; skillRead?: SkillReadProvenance; skillResult?: SavedSkillResult; savedFile?: SavedToolResult; receipt?: SavedToolResult; sourceNote?: string}
  & ({toolId: string; attachment?: never} | {attachment: 'current' | 'earlier'; toolId?: never});
export type MessagePathResolution =
  | {kind: 'attachment'; path: string}
  | {kind: 'tool-evidence'; path: string; toolId: string}
  | {kind: 'skill-source'; path: string; target: YunbaoSkillSourceTarget}
  | {kind: 'saved-result'; path: string; target: SavedToolResult}
  | {kind: 'skill-result'; path: string; target: SavedSkillResult}
  | {kind: 'cwd-assumed'; path: string}
  | {kind: 'ambiguous'; candidates: readonly string[]};
export type ResolveMessagePath = (target: string) => MessagePathResolution;

/** Kimi 2.3.1 LLt/pF: unique path suffix within one execution. Unlike its
 * cwd fallback on ambiguity, keep ambiguity explicit for the existing opener. */
export function resolveMessagePath(target: string, cwd: string, evidence: readonly MessagePathEvidence[]): MessagePathResolution {
  // The caller has separated prose punctuation and location syntax. Decoded
  // Markdown and explicit filenames can legitimately end with ')' or ':'.
  const cleaned = target.trim().replace(/^\.\//, '');
  const path = cleaned.replace(/\\/g, '/');
  const absolute = /^(?:\/|[a-z]:\/|~\/)/i.test(path);
  // Protocol classification belongs to the Markdown target parser. A decoded
  // local filename (e.g. notes%3A42) is allowed to contain a literal colon.
  const uri = path.includes('://');
  if (!path || uri || path.split('/').includes('..')) return {kind:'cwd-assumed', path:cleaned};
  const windows = /^[a-z]:[\\/]|^\\\\/i.test(cwd);
  const exact = new Map<string, MessagePathEvidence>(), folded = new Map<string, MessagePathEvidence>();
  for (const item of evidence) {
    if (item.receipt) continue; // A saved result label is not a workspace file.
    const normalized = item.path.replace(/\\/g, '/');
    const key = windows ? normalized.toLowerCase() : normalized;
    // Repeated reads of one immutable revision are the same source. A different
    // revision at the same spelling must not silently replace its predecessor.
    const identity = item.savedFile ? JSON.stringify([key, item.savedFile.turnId, item.savedFile.toolId])
      : item.skillSource ? JSON.stringify([key, item.skillRead?.key,
      item.skillRead?.nativeRevision ?? item.skillSource]) : item.skillResult
      ? JSON.stringify([key, item.skillResult.turnId, item.skillResult.toolId]) : key;
    if (normalized === path || (!absolute && normalized.endsWith(`/${path}`))) exact.set(identity, item);
    else if (windows && (key === path.toLowerCase() || (!absolute && key.endsWith(`/${path.toLowerCase()}`)))) folded.set(identity, item);
  }
  const all = [...(exact.size ? exact : folded).values()];
  const direct = all.filter(item => item.attachment !== 'earlier');
  const matches = direct.length ? direct : all;
  if (matches.length === 1) {
    const match = matches[0];
    if (match.attachment) return {kind:'attachment', path:match.path};
    if (match.savedFile) return {kind:'saved-result', path:match.path, target:match.savedFile};
    if (match.skillSource) return {kind:'skill-source', path:match.path, target:match.skillSource};
    if (match.skillResult) return {kind:'skill-result', path:match.path, target:match.skillResult};
    return {kind:'tool-evidence', path:match.path, toolId:match.toolId};
  }
  if (matches.length > 1) return {kind:'ambiguous', candidates:matches.map(item => item.path)};
  return {kind:'cwd-assumed', path:absolute || !cwd ? cleaned : `${cwd.replace(/[\\/]$/, '')}/${path}`};
}

export const SOURCE_FILE_EXT =
  /\.(?:ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|swift|md|json|csv|ya?ml|toml|css|scss|html|vue|svelte|sh|bash|zsh|sql|graphql|proto|rb|php|cs|cpp|c|h|hpp|txt|log|env|lock|svg|png|jpe?g|gif|webp)$/i;

/** Strip trailing punctuation / quotes commonly glued to paths in CLI output. */
export function stripPathPunctuation(raw: string): string {
  let text = raw.trim().replace(/^[`'"]+|[`'"]+$/g, '');
  text = text.replace(/[,.;:)\]}>]+$/g, '');
  if (text.startsWith('./')) text = text.slice(2);
  return text;
}

/** Decode Markdown destinations once, never literal tool paths. */
export function markdownDestination(source: string): string {
  return source.trim().replace(/^<([\s\S]*)>$/, '$1').replace(/\\([()\\])/g, '$1');
}

export function markdownLocalPath(source: string): string {
  try { return decodeURIComponent(source); }
  catch (error) { if (error instanceof URIError) return source; throw error; }
}

/** Kimi 2.3.1 separates local targets from protocols and path from location.
 * Parse suffixes before URL decoding so encoded #/: remain filename bytes.
 * Explicit tool paths bypass this parser altogether. */
export function parseMessageFileTarget(source: string, markdown = false): {path: string; line?: number} | null {
  const raw = markdown ? markdownDestination(source) : stripPathPunctuation(source);
  let location = raw.match(/(?::([1-9]\d*)(?::[1-9]\d*)?|#L([1-9]\d*)(?:C[1-9]\d*)?(?:-L?[1-9]\d*(?:C[1-9]\d*)?)?)$/);
  // Plain research answers use "workflows.md第47行". Require a complete
  // filename; shorthand such as "同文件" is not a source identity. Markdown
  // destinations remain literal and explicit tool paths bypass this parser.
  if (!location && !markdown) {
    const chinese = raw.match(/第([1-9]\d*)行$/);
    if (chinese && SOURCE_FILE_EXT.test(raw.slice(0, chinese.index))) location = chinese;
  }
  const line = location ? Number(location[1] ?? location[2]) : undefined;
  const hasLine = line !== undefined && Number.isSafeInteger(line);
  const withoutLocation = hasLine ? raw.slice(0, location!.index) : raw;
  const suffix = markdown ? withoutLocation.search(/[?#]/) : -1;
  const target = suffix > 0 ? withoutLocation.slice(0, suffix) : withoutLocation;
  if (!target || /^(?:#|\?|\/\/)/.test(target)
    || (/^[a-z][a-z\d+.-]*:/i.test(target) && !/^[a-z]:(?:[\\/]|%5c|%2f)/i.test(target))) return null;
  const path = markdown ? markdownLocalPath(target) : target;
  return hasLine ? {path, line} : {path};
}

/**
 * Find path-like tokens in a line for linkification.
 * Returns ranges in the original string (before strip) when possible.
 */
export function findPathCandidates(line: string): Array<{ raw: string; start: number; end: number }> {
  const results: Array<{ raw: string; start: number; end: number }> = [];
  // Read each path alphabet run once. An unanchored path regexp retries its
  // greedy prefixes at every character of an ordinary long word (quadratic).
  // Consume URIs whole so their slash suffix cannot become a workspace link.
  const tokens = /[a-z][a-z\d+.-]*:\/\/[^\s<>"'`]+|(?:[a-z]:[\\/])?[\p{L}\p{N}\p{M}_.@%+~\\/-]+(?::[1-9]\d*(?::[1-9]\d*)?|#L[1-9]\d*(?:C[1-9]\d*)?(?:-L?[1-9]\d*(?:C[1-9]\d*)?)?)?/giu;
  let match: RegExpExecArray | null;
  while ((match = tokens.exec(line)) !== null) {
    if (match[0].includes('://')) continue;
    const raw = match[0].replace(/[.]+$/, '');
    const cleaned = parseMessageFileTarget(raw)?.path;
    if (!cleaned || cleaned.length < 3) continue;
    // Bare slash terminology is not a path. Require an explicit root/relative
    // prefix, a directory terminator, or a complete known filename extension.
    const explicitPath = /^(?:[a-z]:[\\/]|\/|\.{1,2}\/|~\/)/i.test(raw);
    const directory = /[\\/]$/.test(raw);
    if (!explicitPath && !directory && !SOURCE_FILE_EXT.test(cleaned)
      && !BINARY_WORKSPACE_PATH_EXT_RE.test(cleaned)) continue;
    results.push({ raw, start: match.index, end: match.index + raw.length });
  }
  return results;
}

/** Scoped imported files encode marker delimiters on disk; links retain that exact target. */
export function importedDocumentName(path: string): string | undefined {
  const match = /(?:^|\/)\.clutch\/attachments\/documents\/[a-f0-9]{32}\/([^/]+)$/u.exec(path);
  return match?.[1].replace(/%(?:25|5B|5C|5D)/gu, value => String.fromCharCode(parseInt(value.slice(1), 16)));
}

export const FILE_MARKER_RE = /\[file:\s*([^\]]+)\]/gi;
export const AT_PATH_RE = /@((?:\.\/)?[\w.@+/-]+\.[A-Za-z0-9]+(?::[1-9]\d*(?::[1-9]\d*)?|#L[1-9]\d*)?)/g;
export const IMAGE_PATH_EXT_RE = /\.(?:png|jpe?g|gif|webp|bmp|svg)$/i;
const BINARY_WORKSPACE_PATH_EXT_RE =
  /\.(?:docx?|xlsx?|pptx?|pdf|pages|numbers|key|zip|7z|rar|tar|gz|bz2|xz|png|jpe?g|gif|webp|bmp|tiff?|ico|mp4|mov|m4v|webm|mp3|m4a|wav|aac|flac)$/i;
const IMAGE_ANALYSIS_PATH_RE = /\[Image analysis for\s+([^\]]+)\]/gi;

export function isImageWorkspacePath(path: string): boolean {
  return IMAGE_PATH_EXT_RE.test(stripPathPunctuation(path));
}

/** Binary deliverables must be opened natively rather than decoded as text. */
export function isBinaryWorkspacePath(path: string): boolean {
  return BINARY_WORKSPACE_PATH_EXT_RE.test(stripPathPunctuation(path));
}

/** Office and LibreOffice create short-lived lock files beside real outputs. */
export function isTransientDocumentLockPath(path: string): boolean {
  const name = stripPathPunctuation(path).replace(/\\/g, '/').split('/').pop() ?? '';
  const lowered = name.toLowerCase();
  return name.startsWith('~$')
    || name.startsWith('.~')
    || (lowered.startsWith('.~lock.') && lowered.endsWith('#'));
}

/** Canonical list used by both sealed message chips and the live output dock. */
export function visibleWorkspaceOutputPaths(paths: readonly string[]): string[] {
  const visible: string[] = [];
  for (const raw of paths) {
    const path = raw.trim();
    if (!path || isTransientDocumentLockPath(path) || visible.includes(path)) continue;
    visible.push(path);
  }
  return visible;
}

/** Presentation receives an opaque media source and does not know Sidecar URL rules. */
export const workspaceOutputMediaUrl = (path: string, runId = ''): Promise<string> =>
  workspaceMediaUrl(path, runId);

/** Collect unique image paths from dispatch prompt + file_refs for thumbnail preview. */
export function extractImagePathsFromDispatch(text: string, fileRefs?: string[] | null): string[] {
  const ordered: string[] = [];
  const seen = new Set<string>();
  const push = (raw: string) => {
    const cleaned = stripPathPunctuation(raw);
    if (!cleaned || !isImageWorkspacePath(cleaned) || seen.has(cleaned)) return;
    seen.add(cleaned);
    ordered.push(cleaned);
  };
  for (const ref of fileRefs ?? []) push(ref);
  const fileRe = new RegExp(FILE_MARKER_RE.source, 'gi');
  let match: RegExpExecArray | null;
  while ((match = fileRe.exec(text)) !== null) push(match[1]);
  const atRe = new RegExp(AT_PATH_RE.source, 'g');
  while ((match = atRe.exec(text)) !== null) push(match[1]);
  const analysisRe = new RegExp(IMAGE_ANALYSIS_PATH_RE.source, 'gi');
  while ((match = analysisRe.exec(text)) !== null) push(match[1]);
  return ordered;
}

export const LARGE_PREVIEW_LINE_THRESHOLD = 2000;
export const LARGE_PREVIEW_BYTE_THRESHOLD = 500 * 1024;
export function isLargePreviewContent(content: string): boolean {
  if (content.length >= LARGE_PREVIEW_BYTE_THRESHOLD) return true;
  let lines = 1;
  for (let i = 0; i < content.length; i++) {
    if (content.charCodeAt(i) === 10) {
      lines += 1;
      if (lines >= LARGE_PREVIEW_LINE_THRESHOLD) return true;
    }
  }
  return false;
}
