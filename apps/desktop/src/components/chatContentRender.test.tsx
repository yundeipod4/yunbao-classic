import React from 'react';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { createMessageRenderHandlers, MessageRenderScope, PlainPathText, renderChatMarkdown } from './chatContentRender';

describe('renderChatMarkdown', () => {
  it('routes research Chinese citations to their recorded source and line while retaining their visible wording', () => {
    const facts = [{ path: '/revisions/1/references/workflows.md', toolId: 'method',
      skillSource: { executionId: 'original', invocationId: 'member', sequence: 3 } },
    { path: '/work/training.log', toolId: 'log' }];
    const handlers = createMessageRenderHandlers('owner', '/work', facts, () => {});
    const render = (text: string) => renderToStaticMarkup(<>{renderChatMarkdown(text, handlers)}</>);
    const html = render('挂载未核（references/workflows.md第47行）；training.log第4行。');
    expect(html).toContain('data-line="47" data-path-source="skill-source"');
    expect(html).toContain('data-line="4" data-path-source="tool-evidence"');
    expect(html).toContain('references/workflows.md第47行</button>');
    expect(render('同文件第33行；brief第3行；依方法workflows.md第47行')).not.toContain('data-path-source');
    expect(render('[实际文件](report.md第47行)')).toContain('/work/report.md第47行');
    expect(render('[实际文件](report.md第47行)')).not.toContain('data-line=');
  });
  it('does not reinterpret Chinese prose attached to a bare filename as another known source', () => {
    const facts = [{path:'/skills/revision-1/workflows.md',toolId:'method',
      skillSource:{executionId:'earlier',invocationId:'member',sequence:3}}];
    const handlers = createMessageRenderHandlers('owner','/work',facts,()=>{});
    const render = (text: string, current = handlers) => renderToStaticMarkup(<>{renderChatMarkdown(text,current)}</>);
    const prose = render('依方法workflows.md；请比较公司workflows.md与旧稿。');
    expect(prose).not.toContain('data-path-source');
    expect(prose).toContain('依方法workflows.md');
    expect(render('方法：workflows.md')).toContain('data-path-source="skill-source"');
    expect(render('[完整文件](公司workflows.md)')).toContain('data-path-source="cwd-assumed"');
    const chinese = createMessageRenderHandlers('owner','/work',[
      ...facts,{path:'/work/公司workflows.md',toolId:'actual'}],()=>{});
    expect(render('公司workflows.md',chinese)).toContain('data-path-source="tool-evidence"');
    expect(render('./公司workflows.md')).toContain('data-path-source="cwd-assumed"');
    const receipt = renderToStaticMarkup(<MessageRenderScope value={handlers}><PlainPathText text="公司workflows.md" /></MessageRenderScope>);
    expect(receipt).toContain('data-path-source="cwd-assumed"');
  });
  it('keeps explicit tool targets in their own cwd while prose may use a unique suffix', () => {
    const calls: unknown[][] = [];
    const handlers = createMessageRenderHandlers('member', '/work/child', [
      {path:'/work/child/a/report.md',toolId:'read'},
    ], (...args) => calls.push(args));
    handlers.onOpenExplicitPath?.('report.md', 7);
    handlers.onOpenPath?.('report.md', 9);
    handlers.onOpenExplicitPath?.('report.md)');
    handlers.onOpenExplicitPath?.('../report.md;');
    handlers.onOpenExplicitPath?.('/other/report.md)');
    expect(calls).toEqual([
      ['report.md','member',7,{kind:'cwd-assumed',path:'/work/child/report.md'}],
      ['report.md','member',9,{kind:'tool-evidence',path:'/work/child/a/report.md',toolId:'read'}],
      ['report.md)','member',undefined,{kind:'cwd-assumed',path:'/work/child/report.md)'}],
      ['../report.md;','member',undefined,{kind:'cwd-assumed',path:'/work/child/../report.md;'}],
      ['/other/report.md)','member',undefined,{kind:'cwd-assumed',path:'/other/report.md)'}],
    ]);
  });
  it('decodes Markdown file URL targets once, not plain tool filenames or external URLs', () => {
    const handlers = createMessageRenderHandlers('owner', '/work', [], () => {});
    const html = renderToStaticMarkup(<>{renderChatMarkdown('[open](a/%E5%9B%BE%2520.md) [web](https://example.com/%20)',handlers)}</>);
    expect(html).toContain('/work/a/图%20.md');
    expect(html).toContain('href="https://example.com/%20"');
    expect(handlers.resolvePath?.('a/%20.md')).toEqual({kind:'cwd-assumed',path:'/work/a/%20.md'});
    expect(renderToStaticMarkup(<>{renderChatMarkdown('[literal](a/100%.md)',handlers)}</>)).toContain('/work/a/100%.md');
  });
  it('plain receipts preserve whitespace and visible source while linking with their execution evidence', () => {
    const handlers = createMessageRenderHandlers('owner', '/work', [{path:'/work/a/report.md', toolId:'read'}], () => {});
    const html = renderToStaticMarkup(<MessageRenderScope value={handlers}><pre><PlainPathText text={'Result: [file:./a/report.md]\n  report.md'} /></pre></MessageRenderScope>);
    expect(html).toContain('data-path-source="tool-evidence"');
    expect(html).toContain('/work/a/report.md');
    expect(html).toContain('./a/report.md');
    expect(html).toContain('\n  ');
    const calls: unknown[][] = [];
    const open = createMessageRenderHandlers('owner', '/work', [{path:'/work/a/report.md',toolId:'read'}], (...args) => {calls.push(args);});
    open.onOpenPath?.('report.md', 12);
    expect(calls).toEqual([['report.md', 'owner', 12, {kind:'tool-evidence',path:'/work/a/report.md',toolId:'read'}]]);
  });
  it('retains nested list ownership, ordered values and fenced children', () => {
    const markup = renderToStaticMarkup(<>{renderChatMarkdown('3. Parent\n   - Child\n     - [x] Done\n\n   ```text\n   sample\n   ```\n4. Next\n\nOutside')}</>);
    expect(markup).toMatch(/<ol[^>]*start="3"/);
    expect(markup).toMatch(/Parent[\s\S]*<ul[\s\S]*Child[\s\S]*<ul[\s\S]*Done[\s\S]*<\/ul>[\s\S]*<\/li>[\s\S]*<\/ul>/);
    expect(markup.indexOf('g2-markdown-code-block')).toBeLessThan(markup.indexOf('>Next</span>'));
    expect(markup.indexOf('</ol>')).toBeLessThan(markup.indexOf('Outside'));
  });
  it('continues ordered numbering from the first marker, regardless of later source markers', () => {
    const markup = renderToStaticMarkup(<>{renderChatMarkdown('3. Three\n1. Four\n1. Five')}</>);
    expect(markup).toMatch(/<ol[^>]*start="3"/);
    expect(markup.match(/<li /g)).toHaveLength(3);
    expect(markup).not.toMatch(/<li[^>]*value=/);
  });
  it('preserves product renderers inside lists while keeping quoted examples inert', () => {
    const calls: string[] = [];
    const source = '- Files\n\n  ```note:real.md\n  # Real\n  ```\n\n  - Nested\n\n    ```docs\n    real.md\n    ```\n\n  > ```note:example.md\n  > # Example\n  > ```';
    const markup = renderToStaticMarkup(<>{renderChatMarkdown(source, {}, {
      renderNoteBlock: block => { calls.push(block.filename); return <span>NOTE ACTION</span>; },
      renderCodeBlock: block => { calls.push(block.lang); return <span>DOC ACTION</span>; },
    })}</>);
    expect(calls).toEqual(['real.md', 'docs']);
    expect(markup).toContain('NOTE ACTION');
    expect(markup).toContain('DOC ACTION');
    expect(markup).toContain('# Example');
    expect(markup).toContain('<blockquote');
  });
  it('uses 2.1.1 code chrome, not the compact legacy renderer defaults', () => {
    const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8');
    const rule = (selector: string) => css.slice(css.indexOf(`${selector} {`)).split('}')[0];
    expect(rule('.g2-markdown-code-block')).toContain('border-radius: var(--radius-xl)');
    expect(rule('.g2-markdown-code-block__header')).toContain('padding: 8px 8px 8px 16px');
    expect(rule('.g2-markdown-code-block__body')).toContain('calc(22 / 14)');
    expect(rule('.g2-markdown-code-block__body > code')).toContain('padding: 0 0 16px');
    expect(rule('.g2-markdown-code-block__line')).toContain('padding-inline: 16px');
  });
  it('renders valid metadata fields and tags in the existing card, preserving malformed source', () => {
    const markup = renderToStaticMarkup(<>{renderChatMarkdown('---\ntitle: Example\ntags: [ui, evidence]\n---\n# Result')}</>);
    expect(markup).toContain('class="metadata-fields"');
    expect(markup).toContain('<dt>title</dt>');
    expect(markup).toContain('class="metadata-value">Example');
    expect(markup.match(/data-badge-variant="soft"/g)).toHaveLength(2);
    expect(markup).toContain('>Result</h1>');
    expect(markup).not.toContain('<hr');
    const bad = renderToStaticMarkup(<>{renderChatMarkdown('---\nbad: [unfinished\n---\n# Body')}</>);
    expect(bad).toContain('class="metadata-source"');
    expect(bad).toContain('bad: [unfinished');
    expect(bad).toContain('>Body</h1>');
  });
  it('routes formulas and diagrams through the same renderer without treating currency or code as math', () => {
    const markup = renderToStaticMarkup(<>{renderChatMarkdown('公式 $x^2$，预算 $5 和 $10；`$x$`。\n\n$$\n\\frac{a}{b}\n$$\n\n```mermaid\nflowchart LR\n A --> B\n```')}</>);
    expect(markup).toContain('data-math-display="inline"');
    expect(markup).toContain('data-math-display="block"');
    expect(markup.match(/data-math-display=/g)).toHaveLength(2);
    expect(markup).toContain('预算 $5 和 $10');
    expect(markup).toContain('>$x$</code>');
    expect(markup).toContain('data-diagram="mermaid"');
    expect(markup).toContain('flowchart LR');
  });
  it.each(['    $$x^2$$', '    $x^2$', '\t$x^2$'])(
    'preserves indented code instead of interpreting formulas: %s', source => {
      const markup = renderToStaticMarkup(<>{renderChatMarkdown(source)}</>);
      expect(markup).toContain('g2-markdown-code-block');
      expect(markup).not.toContain('data-math-display=');
      expect(markup).toContain(source.trim());
    },
  );
  it('renders quoted blocks without losing paragraph breaks or nested formulas', () => {
    const markup = renderToStaticMarkup(<>{renderChatMarkdown('> First.\n>\n> Second.\n>\n> $$\n> x^2\n> $$\n>\n>> $$y^2$$')}</>);
    expect(markup.match(/<blockquote/g)).toHaveLength(2);
    expect(markup.match(/data-math-display="block"/g)).toHaveLength(2);
    expect(markup.match(/<p class="g2-markdown-paragraph"/g)).toHaveLength(2);
  });
  it('keeps literal quote code and only recognizes a callout marker at the start', () => {
    const markup = renderToStaticMarkup(<>{renderChatMarkdown('> ```text\n> [!NOTE]\n> $$x$$\n> ```\n>\n>     $$y$$')}</>);
    expect(markup.match(/class="g2-markdown-code-block(?: |")/g)).toHaveLength(2);
    expect(markup).toContain('[!NOTE]');
    expect(markup).not.toContain('yunbao-chat-callout');
    expect(markup).not.toContain('data-math-display=');
    const callout = renderToStaticMarkup(<>{renderChatMarkdown('> [!NOTE]\n> $$x^2$$')}</>);
    expect(callout).toContain('yunbao-chat-callout');
    expect(callout).toContain('data-math-display="block"');
  });
  it('never promotes quoted note or docs examples into product actions', () => {
    const calls: string[] = [];
    const markup = renderToStaticMarkup(<>{renderChatMarkdown('> ```note:example.md\n> # Evidence\n> ```\n>\n> ```docs\n> a.md\n> ```\n\n```note:real.md\n# Real\n```\n\n```docs\nreal.md\n```', {}, {
      renderNoteBlock: block => { calls.push(block.filename); return <span>NOTE ACTION</span>; },
      renderCodeBlock: block => { calls.push(block.lang); return <span>DOC ACTION</span>; },
    })}</>);
    expect(calls).toEqual(['real.md', 'docs']);
    expect(markup.match(/class="g2-markdown-code-block(?: |")/g)).toHaveLength(2);
    expect(markup).toContain('# Evidence');
    expect(markup).toContain('NOTE ACTION');
    expect(markup).toContain('DOC ACTION');
  });
  it('preserves unfinished quoted math as source during streaming', () => {
    const markup = renderToStaticMarkup(<>{renderChatMarkdown('> $$\n> x^2', {}, { streaming: true })}</>);
    expect(markup).toContain('$$');
    expect(markup).toContain('x^2');
    expect(markup).not.toContain('data-math-display=');
  });
  it.each([1000, 3000])('keeps excessively nested quote source readable without overflowing the renderer (%d)', depth => {
    const rendered = renderChatMarkdown('> '.repeat(depth) + 'deep-leaf');
    const pending: React.ReactNode[] = [rendered];
    let quoteCount = 0;
    while (pending.length) {
      const node = pending.pop();
      if (Array.isArray(node)) pending.push(...node);
      else if (React.isValidElement<{ children?: React.ReactNode; nodes?: React.ReactNode }>(node)) {
        if (node.type === 'blockquote') quoteCount += 1;
        pending.push(node.props.children, node.props.nodes);
      }
    }
    expect(quoteCount).toBe(100);
    const markup = renderToStaticMarkup(<>{rendered}</>);
    expect(markup).toContain('deep-leaf');
    expect(markup).toContain('&gt;');
    expect(markup.match(/&gt;/g)).toHaveLength(depth - 100);
  });
  it('provides 2.1.1 width and column controls on the existing semantic table', () => {
    const markup = renderToStaticMarkup(<>{renderChatMarkdown('| A | B |\n| --- | --- |\n| a | b |')}</>);
    expect(markup).toContain('aria-label="Widen table"');
    expect(markup).toContain('aria-label="Resize columns 1 and 2"');
    expect(markup).toContain('aria-expanded="false"');
    expect(markup.match(/<table\b/g)).toHaveLength(1);
    const rail = readFileSync(new URL('./ChatMessageRail.tsx', import.meta.url), 'utf8');
    expect(rail).toContain("container.addEventListener('kimi-table-layout', scheduleMeasure)");
  });
  it.each(['a'.repeat(40_000), '['.repeat(50_000), `${'['.repeat(50_000)}](missing-close`])(
    'renders pathological plain text within a bounded scan', (text) => {
      const started = performance.now();
      const markup = renderToStaticMarkup(<>{renderChatMarkdown(text)}</>);
      expect(performance.now() - started).toBeLessThan(500);
      expect(markup).toContain(text);
    },
  );

  it('retains inline semantics and cumulative stream text around incomplete links', () => {
    const prefix = '[[unfinished '.repeat(200);
    for (const suffix of ['', 'tail', 'tail](https://example.com)']) {
      const markup = renderToStaticMarkup(<>{renderChatMarkdown(`${prefix}${suffix}`, {}, { streaming: true })}</>);
      expect(markup).toContain('[[unfinished');
      if (suffix.endsWith(')')) expect(markup).toContain('href="https://example.com"');
    }
    const markup = renderToStaticMarkup(<>{renderChatMarkdown('**bold** ~~gone~~ `code` *em* [nested [label](https://example.com) ![alt](https://example.com/p.png)')}</>);
    expect(markup).toContain('>bold</strong>');
    expect(markup).toContain('>gone</del>');
    expect(markup).toContain('>code</code>');
    expect(markup).toContain('>em</em>');
    expect(markup).toContain('>nested [label</a>');
    expect(markup).toContain('src="https://example.com/p.png"');
  });

  it('keeps repeated escaped backslashes complete without blocking the renderer', () => {
    const started = performance.now();
    const markup = renderToStaticMarkup(<>{renderChatMarkdown('\\'.repeat(20_000))}</>);
    expect(performance.now() - started).toBeLessThan(500);
    expect(markup).toContain('\\'.repeat(10_000));
  });

  it('routes Markdown file links through the existing workspace handler without hijacking URLs or fragments', () => {
    const markup = renderToStaticMarkup(<>{renderChatMarkdown(
      '[A](a.txt) [Plan](docs/方案.md) [Web](https://example.com/a.txt) [CDN](//example.com/a.txt) [Section](#section) [Mail](mailto:user@example.com)',
      {onOpenPath: () => {}},
    )}</>);
    expect(markup.match(/class="g2-markdown-file-link"/g)).toHaveLength(2);
    expect(markup).toContain('title="a.txt"');
    expect(markup).toContain('title="docs/方案.md"');
    for (const href of ['https://example.com/a.txt', '//example.com/a.txt', '#section', 'mailto:user@example.com']) {
      expect(markup).toContain(`href="${href}"`);
    }
    expect(renderToStaticMarkup(<>{renderChatMarkdown('[A](a.txt)')}</>)).toContain('href="a.txt"');
  });
  it('renders pipe/backslash escapes without stripping escapes inside inline code', () => {
    const markup = renderToStaticMarkup(<>{renderChatMarkdown([
      String.raw`a \| b \\ c`,
      '',
      '`a\\|b`',
    ].join('\n'))}</>);
    expect(markup).toContain('a | b \\ c');
    expect(markup).toContain('>a\\|b</code>');
  });

  it('is also the sole Markdown presentation owner for Agent Manager documents', () => {
    const agentManager = readFileSync(new URL('./AgentManager.tsx', import.meta.url), 'utf8');
    expect(agentManager).toContain("import { renderChatMarkdown } from './chatContentRender';");
    expect(agentManager).toContain('{renderChatMarkdown(selectedAgent.markdownDoc)}');
    expect(agentManager).not.toContain('renderMarkdownText');
    expect(agentManager).not.toContain('dangerouslySetInnerHTML');
    expect(agentManager).not.toContain('const isHeader = i === 4');
  });

  it('renders workspace paths as safe interactive chips', () => {
    const markup = renderToStaticMarkup(
      <>{renderChatMarkdown('已更新 [file: src/main.ts] 和 @docs/plan.md')}</>,
    );

    expect(markup).toContain('<button');
    expect(markup).toContain('[file: src/main.ts]');
    expect(markup).toContain('@docs/plan.md');
  });

  it('keeps model-provided html inert', () => {
    const markup = renderToStaticMarkup(
      <>{renderChatMarkdown('<img src=x onerror="alert(1)">')}</>,
    );

    expect(markup).toContain('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;');
    expect(markup).not.toContain('<img src="x"');
  });

  it('keeps the G2 table and active direct-dist code actions', () => {
    const markup = renderToStaticMarkup(
      <>
        {renderChatMarkdown([
          '| 状态 | 结果 |',
          '| --- | ---: |',
          '| Todo | 完成 |',
          '',
          '```ts',
          'const ok = true;',
          '```',
        ].join('\n'))}
      </>,
    );

    expect(markup).toContain('<table');
    expect(markup).toContain('Todo');
    expect(markup).toContain('Enable word wrap');
    expect(markup).toContain('aria-label="Copy"');
    expect(markup).toContain('Show line numbers');
    expect(markup).toContain('data-icon-button-size="sm"');
    expect(markup).not.toContain('Preview code');
    expect(markup).toContain('data-code-renderer="shiki"');
  });

  it('renders heavy settled history immediately as plain code while keeping actions', () => {
    const markup = renderToStaticMarkup(
      <>{renderChatMarkdown(`\`\`\`ts\n${'x'.repeat(30_000)}\n\`\`\``)}</>,
    );

    expect(markup).toContain('data-code-renderer="pre"');
    expect(markup).toContain('aria-label="Copy"');
    expect(markup).not.toContain('Show line numbers');
    expect(markup).toContain('data-overflow="scroll"');
    expect(markup).not.toContain('Preview code');
    expect(markup).toContain('xxxxxxxx');
  });

  it('keeps the diff line-number action initially disabled', () => {
    const markup = renderToStaticMarkup(
      <>{renderChatMarkdown('```diff\n-old\n+new\n```')}</>,
    );

    expect(markup).toContain('Show line numbers');
    expect(markup).toContain('data-md-nums="off"');
    expect(markup).toContain('data-icon-button-size="sm"');
    expect(markup).not.toContain('Hide line numbers');
  });

  it('keeps raw code visible with the Shiki renderer during a heavy stream', () => {
    const markup = renderToStaticMarkup(
      <>{renderChatMarkdown(
        `\`\`\`ts\n${'const streamed = true;\n'.repeat(1_500)}\`\`\``,
        {},
        { streaming: true },
      )}</>,
    );

    expect(markup).toContain('data-code-renderer="shiki"');
    expect(markup).toContain('const streamed = true;');
  });

  it('marks live Markdown text as stable streaming nodes without animating the whole message', () => {
    const markup = renderToStaticMarkup(
      <>{renderChatMarkdown('正在逐步输出正文。', {}, { streaming: true })}</>,
    );

    expect(markup).toContain('data-stream-text-node="true"');
    expect(markup).toContain('data-streaming-markdown="true"');
    expect(markup).not.toContain('animate-fade-in');
  });

  it('renders the reference image placeholder lifecycle before an image loads', () => {
    const markup = renderToStaticMarkup(
      <>{renderChatMarkdown('![预览](https://example.com/output.png)', {}, { streaming: true })}</>,
    );

    expect(markup).toContain('data-chat-image-state="loading"');
    expect(markup).toContain('yunbao-chat-image-shimmer');
    expect(markup).toContain('yunbao-chat-image is-loading');
    expect(markup).not.toContain('yunbao-chat-image-container my-3 block w-full max-w-lg');
    expect(markup).not.toMatch(/class="yunbao-chat-image[^"]*\b(?:w-full|min-h-)/u);
  });

  it('keeps inline Markdown images in prose source order', () => {
    const markup = renderToStaticMarkup(
      <>{renderChatMarkdown('前文 ![内联图](https://example.com/inline.png) 后文')}</>,
    );

    expect(markup).toContain('前文 ');
    expect(markup).toContain('src="https://example.com/inline.png"');
    expect(markup).toContain('alt="内联图"');
    expect(markup).toContain(' 后文');
    expect(markup).not.toContain('>内联图</a>');
  });

  it('uses one semantic reading hierarchy without turning a table into a nested card', () => {
    const markup = renderToStaticMarkup(
      <>
        {renderChatMarkdown([
          '# 一级标题',
          '## 二级标题',
          '### 三级标题',
          '',
          '正文阅读内容，包含 `inline code`。',
          '',
          '| 状态 | 结果 |',
          '| --- | --- |',
          '| Todo | 完成 |',
        ].join('\n'))}
      </>,
    );

    expect(markup).toContain('data-testid="chat-reading-content"');
    expect(markup).toContain('data-testid="chat-markdown-table"');
    expect(markup).toContain('class="table-node-wrapper"');
    expect(markup).not.toContain('min-w-0');
    expect(markup).not.toContain('max-w-full');
    const css = readFileSync(new URL('../styles/chatTokens.css', import.meta.url), 'utf8');
    expect(css).toMatch(/\.table-node-wrapper\s*\{[^}]*min-width:\s*0[^}]*max-width:\s*100%/su);
    expect(markup).toContain('g2-chat-type-reading');
    expect(markup).toContain('g2-markdown-heading--1');
    expect(markup).toContain('g2-markdown-heading--2');
    expect(markup).toContain('g2-markdown-heading--3');
    expect(markup).toContain('g2-markdown-paragraph');
    expect(markup).toContain('g2-inline-code');
    expect(markup).not.toContain('data-testid="chat-markdown-table" class="my-3 overflow-x-auto rounded-xl');
  });

  it('uses the fixed G2 Markdown block structure instead of local spacing utilities', () => {
    const markup = renderToStaticMarkup(
      <>{renderChatMarkdown([
        '# 一级标题',
        '## 二级标题',
        '### 三级标题',
        '#### 四级标题',
        '',
        '相邻普通行',
        '应当属于同一个正文段落，包含 **强调** 和 `code`。',
        '',
        '- 第一项',
        '- 第二项',
        '',
        '1. 有序一',
        '2. 有序二',
        '',
        '> 引用正文',
      ].join('\n'))}</>,
    );

    expect(markup).toContain('class="msg chat-reading-content g2-chat-type-reading');
    expect(markup).toContain('class="g2-markdown-node-slot"');
    expect(markup).toContain('<ul class="g2-markdown-list ');
    expect(markup).toContain('<ol class="g2-markdown-list ');
    expect(markup.match(/class="g2-markdown-list-item"/g)).toHaveLength(4);
    expect(markup.match(/<p class="g2-markdown-paragraph/g)).toHaveLength(2);
    expect(markup).toContain('class="g2-markdown-strong"');
    expect(markup).toContain('class="yunbao-chat-quote"');
    expect(markup).not.toMatch(/\b(?:my|mt|mb|space-y)-/u);
    expect(markup).not.toContain('g2-chat-type-body');
  });

  it('keeps code chrome subordinate to code and message text at every font preference', () => {
    const markup = renderToStaticMarkup(
      <>{renderChatMarkdown('```ts\nconst ok = true;\n```')}</>,
    );

    expect(markup).toContain('g2-markdown-code-block__language');
    expect(markup).toContain('g2-markdown-code-block__body');
    expect(markup).not.toContain('g2-chat-type-code-meta');
    expect(markup).not.toContain('[font-size:var(--app-text-sm)]');
  });

  it('removes the code terminator only from display, not the parsed copy payload', () => {
    const markup = renderToStaticMarkup(<>{renderChatMarkdown('```js\nconst a = 1;\n```')}</>);
    expect(markup.match(/data-line=""/g)).toHaveLength(1);
    const blankLines = renderToStaticMarkup(<>{renderChatMarkdown('```js\n  const a = 1;\n\nconst b = 2;  \n```')}</>);
    expect(blankLines.match(/data-line=""/g)).toHaveLength(3);
    expect(blankLines).toContain('>  const a = 1;</span>');
    expect(blankLines).toContain('>const b = 2;  </span>');
  });

  it('only exposes copy for newly streaming code; completed code adds controls', () => {
    const text = '```js\nconst a = 1;';
    const live = renderToStaticMarkup(<>{renderChatMarkdown(text, {}, {streaming:true})}</>);
    expect(live).toContain('aria-label="Copy"');
    expect(live).not.toContain('aria-label="Show line numbers"');
    expect(live).not.toContain('aria-label="Enable word wrap"');
    const complete = renderToStaticMarkup(<>{renderChatMarkdown(text)}</>);
    expect(complete).toContain('aria-label="Show line numbers"');
    expect(complete).toContain('aria-label="Enable word wrap"');
  });

  it('treats absent text as an empty render instead of throwing', () => {
    expect(renderToStaticMarkup(<>{renderChatMarkdown(undefined)}</>)).toBe('');
  });

  it('hides binary payload content in markdown rendering', () => {
    const corrupted = 'PK\u0003\u0004\u0014\u0008\u0015DocProps';
    const markup = renderToStaticMarkup(<>{renderChatMarkdown(corrupted)}</>);

    expect(markup).toContain('检测到附件二进制内容');
    expect(markup).toContain('已自动移除乱码');
  });

  it('keeps short Chinese paragraphs visible throughout cumulative streaming', () => {
    for (let count = 1; count <= 12; count += 1) {
      const markup = renderToStaticMarkup(<>{renderChatMarkdown('继续处理。\n\n'.repeat(count), {}, {streaming:true})}</>);
      expect(markup).not.toContain('已自动移除乱码');
      expect(markup.match(/继续处理。/g)).toHaveLength(count);
    }
  });

  it('sanitizes binary inside note blocks', () => {
    const corrupted = '```note\nPK\u0003\u0004\u0014\u0008\u0015DocProps\n```';
    const markup = renderToStaticMarkup(<>{renderChatMarkdown(corrupted)}</>);

    expect(markup).toContain('已自动移除乱码');
  });
});

describe('complete local Markdown targets', () => {
  it.each(['report.pdf','report.docx','LICENSE','folder/','./report.pdf'])('routes %s to the file opener without an extension allowlist', href => {
    const html=renderToStaticMarkup(<>{renderChatMarkdown(`[open](${href})`,{onOpenPath:()=>{}})}</>);
    expect(html).toContain('class="g2-markdown-file-link"');
    expect(html).not.toContain('href=');
  });
  it.each([
    ['src/a.ts:42','/work/src/a.ts'], ['src/a.ts#L42','/work/src/a.ts'],
    ['report(1).pdf','/work/report(1).pdf'], ['literal%23L42','/work/literal#L42'],
    ['literal%3A42','/work/literal:42'], ['file%29','/work/file)'],
    ['<file)>','/work/file)'], ['src/a.ts#section','/work/src/a.ts'],
    ['C:%5cwork%5cfile.txt','C:\\work\\file.txt'],
  ])('keeps a decoded exact target for %s', (href,path) => {
    const handlers=createMessageRenderHandlers('run','/work',[],()=>{});
    const html=renderToStaticMarkup(<>{renderChatMarkdown(`[open](${href})`,handlers)}</>);
    expect(html.match(/title="([^"]*)"/)?.[1].split('\n')[0]).toBe(path);
  });
});

describe('local image destination syntax', () => {
  it.each([
    [String.raw`report\(1\).png`,'report(1).png'],
    ['<image).png>','image).png'],
    ['literal%23L42.png','literal#L42.png'],
  ])('passes %s as a literal image path without line semantics', (source, expected) => {
    const paths:string[]=[];
    const handlers=createMessageRenderHandlers('r','/work',[],()=>{});
    const resolve=handlers.resolvePath!;
    handlers.resolvePath=path=>{paths.push(path);return resolve(path);};
    renderToStaticMarkup(<>{renderChatMarkdown(`![image](${source})`,handlers)}</>);
    expect(paths).toEqual([expected]);
  });
});
