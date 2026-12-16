import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';

import { describe, expect, it } from 'vitest';

import { G2FilePreview, resolvePreviewLinkedPath } from './G2FilePreview';

describe('fixed G2 file preview contract', () => {
  it('preserves a saved plain-text receipt that discusses binary signatures', () => {
    const content = 'Skill reference: exact/research\n检查文件头是否为 %PDF-，再决定读取方式。';
    const html = renderToStaticMarkup(<G2FilePreview file={{name:'workflows.md',content,plain:true}} />);
    expect(html).toContain('检查文件头是否为 %PDF-，再决定读取方式。');
    expect(html).not.toContain('已自动移除乱码');
  });
  it('shows file frontmatter as metadata, never as a thematic rule or a heading in the document', () => {
    const html = renderToStaticMarkup(<G2FilePreview file={{name:'report.md',content:'---\ntitle: 测试\ntags: [任务, 验证]\n---\n# 正文'}} />);
    expect(html).toContain('metadata-fields');
    expect(html).toContain('class="metadata-value">测试');
    expect(html).not.toContain('<hr');
    expect(html).toContain('正文');
  });
  it('previews CSV as escaped, bounded table cells and JSON as lossless formatted text', () => {
    const csv = renderToStaticMarkup(<G2FilePreview file={{name:'data.csv', content:'name,value\nA,"<script>bad()</script>,ok"'}} />);
    expect(csv).toContain('g2-file-preview-table');
    expect(csv).toContain('&lt;script&gt;bad()&lt;/script&gt;,ok');
    expect(csv).not.toContain('<script>');
    const json = renderToStaticMarkup(<G2FilePreview file={{name:'data.json', content:'{"n":9007199254740993}'}} />);
    expect(json).toContain('data-preview-line="3"');
    expect(json).toContain('9007199254740993');
  });

  it('keeps explicit source line targets and plain/binary files out of the table/formatting view', () => {
    for (const flags of [{line:2}, {plain:true}, {isBinary:true}]) {
      const html = renderToStaticMarkup(<G2FilePreview file={{name:'data.csv',content:'a,b\nx,y',...flags}} />);
      expect(html).not.toContain('<table');
    }
    const json = renderToStaticMarkup(<G2FilePreview file={{name:'data.json',content:'{"n":1}',line:1}} />);
    expect(json).not.toContain('data-preview-line="2"');
  });

  it('shows malformed content with a diagnostic and announces bounded CSV preview', () => {
    const html = renderToStaticMarkup(<G2FilePreview file={{name:'data.json',content:'{bad'}} />);
    expect(html).toContain('role="alert"');
    expect(html).toContain('{bad');
    const csv = renderToStaticMarkup(<G2FilePreview file={{name:'data.csv',content:Array(201).fill('x,y').join('\n')}} />);
    expect(csv).toContain('前 200 条记录');
    expect((csv.match(/<tr/g) ?? []).length).toBe(200);
  });

  it('does not send file-relative Markdown images to the frontend host before media resolution', () => {
    const html = renderToStaticMarkup(<G2FilePreview
      file={{ name: 'docs/report.md', content: '![diagram](./images/diagram.png)' }}
      workspaceRunId="run-owner"
      onResolveWorkspaceMedia={async () => '/authorized-media'}
    />);
    expect(html).not.toContain('src="./images/diagram.png"');
    expect(html).toContain('data-chat-image-state="loading"');
  });

  it('resolves document-relative links without discarding traversal beyond the workspace root', () => {
    expect(resolvePreviewLinkedPath('../images/图.png', 'docs/report.md')).toBe('images/图.png');
    expect(resolvePreviewLinkedPath('../../outside.png', 'docs/report.md')).toBe('../outside.png');
    expect(resolvePreviewLinkedPath('../images/a.png', '/workspace/docs/report.md')).toBe('/workspace/images/a.png');
    expect(resolvePreviewLinkedPath('https://example.test/a.png', 'docs/report.md')).toBe('https://example.test/a.png');
    expect(resolvePreviewLinkedPath('literal#L42', '/work/report.md')).toBe('/work/literal#L42');
    expect(resolvePreviewLinkedPath('literal?raw', '/work/report.md')).toBe('/work/literal?raw');
    expect(resolvePreviewLinkedPath('C:\\work\\file.ts', '/work/report.md')).toBe('C:\\work\\file.ts');
  });

  it('uses the published full-pane loading state instead of an empty file toolbar', () => {
    const html = renderToStaticMarkup(<G2FilePreview file={{name:'file.txt',content:'',loading:true}} />);
    expect(html).toContain('g2-file-preview-loading');
    expect(html).not.toContain('data-file-preview-header');
  });
  it('renders the shared panel header and full-width target line without a dark card shell', () => {
    const html = renderToStaticMarkup(
      <G2FilePreview
        file={{
          name: 'src/example.ts',
          content: 'const first = 1;\nconst second = 2;',
          line: 2,
        }}
      />,
    );

    expect(html).toContain('data-file-preview-owner="g2-file-preview"');
    expect(html).toContain('data-file-preview-header="panel-header"');
    expect(html).toContain('data-surface-owner="g2-panel-header"');
    expect(html).not.toContain('g2-panel-header is-wrap');
    expect(html).toContain('class="g2-tooltip-trigger"');
    expect(html).toContain('data-icon-button-size="sm"');
    expect(html).toContain('data-g2-icon-name="link"');
    expect(html).toContain('data-preview-line="2"');
    expect(html).toContain('g2-file-preview-line is-target');
    expect(html).not.toContain('bg-on-surface');
    expect(html).not.toContain('text-inverse-on-surface');
  });

  it('composes the fixed G2 FilePreview header without the old search and metadata row', () => {
    const source = readFileSync(new URL('./G2FilePreview.tsx', import.meta.url), 'utf8');

    expect(source).toContain("from './ui/PanelHeader'");
    expect(source).toContain("from './ui/SegmentedControl'");
    expect(source).toContain("from './ui/G2Menu'");
    expect(source).toContain('<PanelHeader');
    expect(source).toContain('<SegmentedControl');
    expect(source).toContain('<G2Menu');
    expect(source).toContain('<G2MenuItem');
    expect(source).not.toContain('className="g2-file-preview-header"');
    expect(source).not.toContain('className="g2-file-preview-segmented"');
    expect(source).not.toContain('data-input-owner="g2-file-preview-search"');
    expect(source).not.toContain('g2-file-preview-meta');
    expect(source).toContain("name=\"dots-horizontal\"");
  });

  it('uses the fixed target-line colour without the old local search-highlight owner', () => {
    const source = readFileSync(new URL('./G2FilePreview.tsx', import.meta.url), 'utf8');
    const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8');

    expect(css).toMatch(/\.g2-file-preview-line\.is-target > \*\s*\{[^}]*background:\s*var\(--yunbao-g2-accent-soft\)/u);
    expect(css).not.toContain('.g2-file-preview-line.is-hit');
    expect(css).not.toContain('.g2-file-preview-line.is-active');
    expect(source).not.toContain('searchMatches');
    expect(source).not.toContain('activeMatchLine');
    expect(source).not.toContain('SearchHighlightedLine');
    expect(source).not.toContain('<mark');
  });

  it('retains the owning run and exposes the fixed-G2 external and reveal actions from the detail owner', () => {
    const html = renderToStaticMarkup(
      <G2FilePreview
        file={{
          name: 'src/example.ts',
          content: 'const example = true;',
        }}
        onOpenExternal={() => {}}
        onReveal={() => {}}
      />,
    );
    const detailContract = readFileSync(new URL('./workspaceDetail.ts', import.meta.url), 'utf8');
    const rightPanel = readFileSync(new URL('./RightPanel.tsx', import.meta.url), 'utf8');

    expect(html).toContain('data-g2-icon-name="folder"');
    expect(html).toContain('data-g2-icon-name="dots-horizontal"');
    const source = readFileSync(new URL('./G2FilePreview.tsx', import.meta.url), 'utf8');
    expect(source).toContain('name="external-link"');
    expect(source).toContain('name="copy"');
    expect(detailContract).toMatch(/kind: 'file'; file: G2FilePreviewFile; runId: string/u);
    expect(rightPanel).toContain('onOpenExternal');
    expect(rightPanel).toContain('onReveal');
  });

  it('measures and flips the fixed G2 more-actions menu without adding another motion owner', () => {
    const source = readFileSync(new URL('./G2FilePreview.tsx', import.meta.url), 'utf8');
    const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8');

    expect(source).toContain('menuRef.current?.offsetWidth ?? 0');
    expect(source).toContain('menuRef.current?.offsetHeight ?? 0');
    expect(source).toContain('positionG2AnchoredMenu(');
    expect(source).toMatch(/createPortal\(\s*<G2Menu/u);
    expect(source).not.toContain('motion="none"');
    expect(source).not.toContain('transformOrigin:');
    expect(source).not.toContain("'--menu-pop-shift'");
    expect(source).toContain("'--g2-file-preview-menu-top'");
    expect(source).toContain("'--g2-file-preview-menu-left'");
    expect(source).not.toContain('top: menuPosition.top');
    expect(source).not.toContain('left: menuPosition.left');
    expect(css).toMatch(/\.g2-file-preview-menu\s*\{[^}]*top:\s*var\(--g2-file-preview-menu-top\);[^}]*left:\s*var\(--g2-file-preview-menu-left\);/su);
  });

  it('keeps file preview rendering out of the App shell owner', () => {
    const app = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');
    const rightPanel = readFileSync(new URL('./RightPanel.tsx', import.meta.url), 'utf8');

    expect(app).not.toContain('<G2FilePreview');
    expect(rightPanel).toContain('<G2FilePreview');
    expect(rightPanel).toContain("detail.kind === 'file'");
    expect(app).toContain('filePreviewRequestSeqRef.current');
    expect(app).toContain('openWorkspaceDetail(loadingTarget)');
    expect(app).toContain('workspacePanel.updateDetail(loadingTarget)');
    expect(app).not.toContain('previewFile ? (');
    expect(app).not.toContain('{/* File Preview Header */}');
    expect(app).not.toContain('max-w-4xl mx-auto bg-on-surface text-inverse-on-surface');
    expect(app).not.toContain('dangerouslySetInnerHTML={{ __html: htmlContent }}');
  });
});
