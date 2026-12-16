/**
 * Markdown 块解析器（#56 批次A，port 桌宠 MarkdownRenderer.parseBlocks 思想）。
 *
 * 工作台旧渲染是单遍逐行正则，跨多行的块（代码围栏/表格/```note）天然无法聚合——
 * 本模块先把整段文本切成块，再由共享 chatContentRender 分发渲染；ChatFeed 只能
 * 通过 renderer extension 注入 note/docs 产品语义，不能再解释普通 Markdown。
 *
 * ```note 块带**内层围栏跟踪**（1:1 云宝 MarkdownRenderer:169-187）：笔记内容常含嵌套
 * ```cpp 代码块，普通收集器遇内层 ``` 会误判 note 提前结束、后半截丢内容（云宝实测坑）。
 * 未闭合围栏（流式中）closed=false，由渲染层显示"生成中"预览（排查 P4）。
 */

export type TableAlign = 'left' | 'center' | 'right';

/** Separate a complete Markdown frontmatter fence, without inventing a YAML parser. */
export function extractPreviewFrontmatter(text: string): {source: string; body: string} | null {
  const match = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/u.exec(text);
  return match ? {source:match[1], body:text.slice(match[0].length)} : null;
}

export type MarkdownSourceRange = { start: number; end: number };
export type MarkdownBlock = (
  | { type: 'text'; text: string }
  | { type: 'list'; kind: MarkdownListLine['kind']; items: (MarkdownListLine & { children: string })[]; source: string }
  | { type: 'code'; lang: string; code: string; closed: boolean }
  | { type: 'math'; content: string; source: string }
  | {
      type: 'note';
      filename: string;
      content: string;
      closed: boolean;
      /** v2 uses a four-backtick outer fence so ordinary Markdown code blocks stay intact. */
      protocolVersion?: 1 | 2;
      /** Revision of the editor snapshot from which this replacement was generated. */
      baseSha256?: string;
      /** False when a legacy fence has more than one plausible closing boundary. */
      unambiguous?: boolean;
    }
  | { type: 'table'; source: string; headers: string[]; aligns: TableAlign[]; rows: string[][] }
  | { type: 'divider' }
) & { sourceRange?: MarkdownSourceRange };

const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})(.*)\r?$/;
const DIVIDER_RE = /^\s*(-{3,}|\*{3,}|_{3,})\s*$/;

export type MarkdownListLine = {
  kind: 'ordered' | 'task' | 'unordered';
  indent: number;
  contentIndent: number;
  content: string;
  checked?: boolean;
  ordinal?: number;
};

export function parseMarkdownListLine(value: string): MarkdownListLine | null {
  const match = /^( *)([-+*]|\d{1,9}[.)])([ \t]+)(.*)$/.exec(value);
  if (!match) return null;
  const task = /^\[([ xX])\]\s+(.*)$/.exec(match[4]);
  const ordered = /^\d/.test(match[2]);
  return {
    kind: ordered ? 'ordered' : task ? 'task' : 'unordered',
    indent: match[1].length,
    contentIndent: match[1].length + match[2].length + match[3].length,
    content: task ? task[2] : match[4],
    ...(task ? { checked: task[1].toLowerCase() === 'x' } : {}),
    ...(ordered ? { ordinal: Number.parseInt(match[2], 10) } : {}),
  };
}

function parseNoteInfo(raw: string): {
  filename: string;
  baseSha256?: string;
} {
  const info = raw.trim();
  const payload = info.includes(':') ? info.slice(info.indexOf(':') + 1).trim() : '';
  const baseMarker = '|base-sha256=';
  const markerIndex = payload.lastIndexOf(baseMarker);
  if (markerIndex < 0) return { filename: payload };
  const baseSha256 = payload.slice(markerIndex + baseMarker.length).trim().toLowerCase();
  return {
    filename: payload.slice(0, markerIndex).trim(),
    baseSha256: /^(?:new|[a-f0-9]{64})$/u.test(baseSha256) ? baseSha256 : undefined,
  };
}

function isTableSeparator(line: string): boolean {
  const body = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  if (!body.includes('-')) return false;
  const cells = body.split('|');
  return cells.length >= 1 && cells.every((c) => /^\s*:?-+:?\s*$/.test(c));
}

function splitTableRow(line: string): string[] {
  const body = line.trim();
  const cells: string[] = [];
  let start = 0;
  let cell = '';
  // Match the published Markdown parser's table split: consume only the
  // backslash immediately before a pipe. Remaining escapes belong to inline
  // rendering, including the distinct behavior inside a code span.
  for (let index = 0; index < body.length; index += 1) {
    if (body[index] !== '|') continue;
    if (index > 0 && body[index - 1] === '\\') {
      cell += body.slice(start, index - 1);
      start = index;
    } else {
      cells.push((cell + body.slice(start, index)).trim());
      cell = '';
      start = index + 1;
    }
  }
  cells.push((cell + body.slice(start)).trim());
  if (cells[0] === '') cells.shift();
  if (cells[cells.length - 1] === '') cells.pop();
  return cells;
}

function parseAligns(sepLine: string, columnCount: number): TableAlign[] {
  const aligns = splitTableRow(sepLine).map((cell): TableAlign => {
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    if (left && right) return 'center';
    if (right) return 'right';
    return 'left';
  });
  while (aligns.length < columnCount) aligns.push('left');
  return aligns.slice(0, columnCount);
}

export function parseMarkdownBlocks(
  text: string,
  options: { noteBlocks?: boolean; sourceRanges?: boolean } = {},
): MarkdownBlock[] {
  const lines = text.split('\n');
  const blocks: MarkdownBlock[] = [];
  let textBuf: string[] = [];
  let textStart = 0;
  let offset = 0;
  const offsets = lines.map(line => { const start = offset; offset += line.length + 1; return start; });
  const emit = (block: MarkdownBlock, start: number, end: number) => {
    if (options.sourceRanges) block.sourceRange = { start, end: Math.min(text.length, end) };
    blocks.push(block);
  };

  const flushText = () => {
    if (textBuf.length) {
      const content = textBuf.join('\n');
      emit({ type: 'text', text: content }, textStart, textStart + content.length);
      textBuf = [];
    }
  };

  let i = 0;
  const scannedMathEnd = new Map<string, number>();
  while (i < lines.length) {
    const line = lines[i];

    // Keep indented child blocks inside their list item. Parsing fences and
    // tables first would detach those children and flatten subsequent items.
    const firstList = parseMarkdownListLine(line);
    if (firstList && firstList.indent < 4 && !DIVIDER_RE.test(line)) {
      flushText();
      const start = i;
      const items: (MarkdownListLine & { children: string })[] = [];
      while (i < lines.length) {
        const item = parseMarkdownListLine(lines[i]);
        if (!item || item.indent !== firstList.indent || item.kind !== firstList.kind) break;
        i++;
        const children: string[] = [];
        while (i < lines.length) {
          if (!lines[i].trim()) {
            let next = i + 1;
            while (next < lines.length && !lines[next].trim()) next++;
            if (next >= lines.length) break;
            const sibling = parseMarkdownListLine(lines[next]);
            if (sibling?.indent === firstList.indent && sibling.kind === firstList.kind) {
              i = next;
              break;
            }
            if (lines[next].search(/\S/) < item.contentIndent) break;
            children.push('');
            i = next;
            continue;
          }
          if (lines[i].search(/\S/) < item.contentIndent) break;
          children.push(lines[i].slice(item.contentIndent));
          i++;
        }
        items.push({ ...item, children: children.join('\n') });
      }
      emit({ type: 'list', kind: firstList.kind, items, source: lines.slice(start, i).join('\n') }, offsets[start], offsets[i] ?? text.length);
      continue;
    }

    // Indented code starts at a block boundary, not in the middle of a
    // paragraph. Keep its literal dollars out of both formula recognizers.
    if (/^(?: {4}|\t)/.test(line) && (!textBuf.length || !textBuf[textBuf.length - 1].trim())) {
      flushText();
      const start = i;
      const code: string[] = [];
      while (i < lines.length && (/^(?: {4}|\t)/.test(lines[i]) || !lines[i].trim())) {
        code.push(lines[i].replace(/^(?: {4}|\t)/, ''));
        i++;
      }
      while (code.length && !code[code.length - 1].trim()) code.pop();
      emit({ type: 'code', lang: '', code: code.join('\n') + '\n', closed: true }, offsets[start], offsets[i] ?? text.length);
      continue;
    }

    // ── 围栏（code / note）───────────────────────────────────────────────
    const fenceMatch = line.match(FENCE_OPEN_RE);
    if (fenceMatch && (fenceMatch[1][0] !== '`' || !fenceMatch[2].includes('`'))) {
      const start = i;
      const opener = fenceMatch[1];
      const lang = (fenceMatch[2] ?? '').trim();
      const isNote = options.noteBlocks !== false && opener[0] === '`'
        && (lang.toLowerCase() === 'note' || lang.toLowerCase().startsWith('note:'));
      flushText();
      i += 1;
      const body: string[] = [];
      let closed = false;
      if (isNote) {
        const protocolVersion = opener.length >= 4 ? 2 : 1;
        const closeRe = new RegExp(`^\\s*\`{${opener.length},}\\s*$`);
        let unambiguous = true;
        if (protocolVersion === 2) {
          // A four-backtick note fence cannot be closed by ordinary triple-backtick
          // Markdown inside the document, so the payload is complete by construction.
          while (i < lines.length) {
            if (closeRe.test(lines[i])) {
              closed = true;
              i += 1;
              break;
            }
            body.push(lines[i]);
            i += 1;
          }
        } else {
          // Legacy three-backtick notes are inherently ambiguous when the document
          // contains a bare inner code fence. Preserve the old language-fence behavior,
          // but surface ambiguity instead of silently enabling a destructive replace.
          let innerOpen = false;
          let plausibleClosers = 0;
          while (i < lines.length) {
            const cur = lines[i];
            const nested = cur.match(FENCE_OPEN_RE);
            if (nested && nested[1] === '```' && nested[2].trim()) {
              innerOpen = true;
              body.push(cur);
            } else if (/^\s*```\s*$/u.test(cur)) {
              if (innerOpen) {
                innerOpen = false;
                body.push(cur);
              } else {
                plausibleClosers += 1;
                closed = true;
                i += 1;
                break;
              }
            } else {
              body.push(cur);
            }
            i += 1;
          }
          unambiguous = plausibleClosers <= 1 && !innerOpen;
        }
        const info = parseNoteInfo(lang);
        emit({
          type: 'note',
          filename: info.filename,
          content: body.join('\n'),
          closed,
          protocolVersion,
          baseSha256: info.baseSha256,
          unambiguous,
        }, offsets[start], offsets[i] ?? text.length);
      } else {
        const closeRe = new RegExp(`^ {0,3}${opener[0]}{${opener.length},}[ \\t\\r]*$`);
        while (i < lines.length) {
          if (closeRe.test(lines[i])) {
            closed = true;
            i += 1;
            break;
          }
          body.push(lines[i]);
          i += 1;
        }
        // The newline before a closing fence belongs to the code content
        // (including clipboard output). Display normalization belongs to the
        // shared code component, not this parser or the note write protocol.
        const code = (body.join('\n') + (closed && body.length > 0 ? '\n' : ''))
          .replace(/\r\n/g, '\n');
        emit({ type: 'code', lang, code, closed }, offsets[start], offsets[i] ?? text.length);
      }
      continue;
    }

    // A complete display fence only: partial formulas stay readable as source.
    const mathStart = line.match(/^ {0,3}(\$\$|\\\[)(.*)$/);
    if (mathStart && i >= (scannedMathEnd.get(mathStart[1]) ?? -1)) {
      const closer = mathStart[1] === '$$' ? '$$' : '\\]';
      let end = i;
      let tail = mathStart[2];
      const content: string[] = [];
      const closeAt = (text: string) => {
        let position = text.indexOf(closer);
        while (position >= 0) {
          let escapes = 0;
          for (let before = position - 1; before >= 0 && text[before] === '\\'; before--) escapes++;
          if (escapes % 2 === 0) return position;
          position = text.indexOf(closer, position + closer.length);
        }
        return -1;
      };
      let close = closeAt(tail);
      while (close < 0 && end + 1 < lines.length) {
        if (end > i && FENCE_OPEN_RE.test(lines[end])) break;
        content.push(tail);
        tail = lines[++end];
        close = closeAt(tail);
      }
      // The published consumer permits trailing prose for $$ and multi-line
      // \[ fences; a single-line \[...\] with prose remains ordinary text.
      if (close >= 0 && (closer === '$$' || end > i || !tail.slice(close + closer.length).trim())) {
        flushText();
        content.push(tail.slice(0, close));
        const after = tail.slice(close + closer.length);
        const source = lines.slice(i, end + 1).join('\n');
        const mathEnd = offsets[i] + source.length - after.length;
        emit({ type: 'math', content: content.join('\n').trim(), source: source.slice(0, source.length - after.length) }, offsets[i], mathEnd);
        if (after) { textStart = mathEnd; textBuf.push(after); }
        i = end + 1;
        continue;
      }
      scannedMathEnd.set(mathStart[1], end);
    }

    // ── GFM 表格（header 行 + 分隔行 lookahead）────────────────────────────
    if (line.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = splitTableRow(line);
      if (headers.length >= 2) {
        flushText();
        const start = i;
        const aligns = parseAligns(lines[i + 1], headers.length);
        i += 2;
        const rows: string[][] = [];
        while (i < lines.length && lines[i].includes('|') && lines[i].trim() !== '') {
          const cells = splitTableRow(lines[i]);
          while (cells.length < headers.length) cells.push('');
          rows.push(cells.slice(0, headers.length));
          i += 1;
        }
        emit({ type: 'table', source: lines.slice(start, i).join('\n'), headers, aligns, rows }, offsets[start], offsets[i] ?? text.length);
        continue;
      }
    }

    // ── 分隔线 ─────────────────────────────────────────────────────────
    if (DIVIDER_RE.test(line)) {
      flushText();
      emit({ type: 'divider' }, offsets[i], offsets[i] + line.length);
      i += 1;
      continue;
    }

    if (!textBuf.length) textStart = offsets[i];
    textBuf.push(line);
    i += 1;
  }
  flushText();
  return blocks;
}
