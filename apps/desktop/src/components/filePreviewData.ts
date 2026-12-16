/** Read-only formatting; source text remains the copy/line-navigation authority. */
export function formatPreviewJson(source: string): { text: string; error?: string } {
  try {
    JSON.parse(source);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return { text: source, error: error.message };
  }
  // Validate with JSON.parse, but never serialize its values: that loses large
  // integers, duplicate keys, numeric key order and original number spellings.
  const tokens = source.match(/"(?:[^"\\]|\\.)*"|[{}\[\],:]|[^\s{}\[\],:]+/gu) ?? [];
  const output: string[] = [];
  let depth = 0;
  const newline = () => output.push('\n', '  '.repeat(depth));
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === '{' || token === '[') {
      output.push(token);
      if (tokens[i + 1] === (token === '{' ? '}' : ']')) output.push(tokens[++i]);
      else {
        depth++;
        // Avoid quadratic whitespace expansion on deeply nested external files.
        if (depth > 100) return { text: source, error: 'JSON nesting exceeds the formatting limit (100).' };
        newline();
      }
    } else if (token === '}' || token === ']') {
      depth--;
      newline();
      output.push(token);
    } else if (token === ',') {
      output.push(token);
      newline();
    } else output.push(token === ':' ? ': ' : token);
  }
  return { text: output.join('') };
}

export function parsePreviewCsv(source: string): { rows: string[][]; truncated: boolean; error?: string } {
  const rows: string[][] = [];
  let row: string[] = [], field = '', quoted = false, closedQuote = false;
  let columns = 0, truncated = false, pending = false;
  const invalid = (index: number) => ({ rows: [], truncated: false, error: `Invalid CSV quoting at character ${index + 1}.` });
  const cell = () => {
    if (columns++ < 100) row.push(field);
    else truncated = true;
    field = '';
    closedQuote = false;
  };
  for (let i = source.startsWith('\uFEFF') ? 1 : 0; i < source.length; i++) {
    const char = source[i];
    pending = true;
    if (quoted) {
      if (char === '"') {
        if (source[i + 1] === '"') { field += '"'; i++; }
        else { quoted = false; closedQuote = true; }
      } else field += char;
    } else if (char === ',') cell();
    else if (char === '\n' || char === '\r') {
      cell();
      rows.push(row);
      row = []; columns = 0; pending = false;
      if (char === '\r' && source[i + 1] === '\n') i++;
      if (rows.length === 200) return { rows, truncated: truncated || i + 1 < source.length };
    } else if (closedQuote) return invalid(i);
    else if (char === '"') {
      if (field) return invalid(i);
      quoted = true;
    } else field += char;
  }
  if (quoted) return invalid(source.length);
  if (pending) { cell(); rows.push(row); }
  return { rows, truncated };
}
