/** The native stop action already has a visible status in both member views. */
export function pragmaMemberReason(status: string, reason?: string): string | undefined {
  return status === 'interrupted' && reason === 'User requested stop' ? undefined : reason;
}

/** Decode only the adopted Core's plain-text length failure envelope.
 * Unknown errors remain verbatim; this never changes execution status or output.
 */
export function pragmaOutputFailure(error: string): { summary: string; output: string } | null {
  const separator = '\nRaw output:\n';
  const boundary = error.indexOf(separator);
  if (boundary < 0) return null;
  const diagnostic = error.slice(0, boundary);
  let message = diagnostic;
  if (diagnostic.startsWith('[')) {
    let issues: unknown;
    try { issues = JSON.parse(diagnostic); } catch { return null; }
    if (!Array.isArray(issues) || issues.length !== 1 || issues[0]?.code !== 'custom'
      || !Array.isArray(issues[0]?.path) || issues[0].path.length || typeof issues[0]?.message !== 'string') return null;
    message = issues[0].message;
  }
  const match = /^Final answer exceeds (\d+) characters(?: \(including punctuation and whitespace\))?\.(?: Actual length: (\d+) characters\. Shorten by at least (\d+) characters\.)?$/.exec(message);
  if (!match) return null;
  const output = error.slice(boundary + separator.length);
  const limit = Number(match[1]);
  const actual = Array.from(output).length;
  if (actual <= limit || (match[2] && (Number(match[2]) !== actual || Number(match[3]) !== actual - limit))) return null;
  return { summary: `回答为 ${actual} 字，超过 ${limit} 字限制。可在当前任务中继续调整。`, output };
}
