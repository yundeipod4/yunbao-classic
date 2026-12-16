export type HandoffSection = {
  title: string;
  body: string;
};

/** Parse the runtime handoff Markdown payload without owning any presentation. */
export function parseHandoffSections(content: string): {
  headline: string;
  sections: HandoffSection[];
} {
  const trimmed = content.trim();
  if (!trimmed) return { headline: '', sections: [] };

  const lines = trimmed.split('\n');
  const headline = lines[0]?.startsWith('# ') ? lines[0].slice(2).trim() : '';
  const rest = (headline ? lines.slice(1).join('\n') : trimmed).trimStart();
  const chunks = rest.split(/^## /m).filter(Boolean);
  const sections = chunks
    .map((chunk) => {
      const newline = chunk.indexOf('\n');
      if (newline === -1) return { title: chunk.trim(), body: '' };
      return {
        title: chunk.slice(0, newline).trim(),
        body: chunk.slice(newline + 1).trim(),
      };
    })
    .filter((section) => section.title || section.body);

  return { headline, sections };
}
