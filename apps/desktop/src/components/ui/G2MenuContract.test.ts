import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { G2_LIVE_DIST_CSS } from '../../testSupport/g2LiveDistTestReference';

describe('fixed G2 menu contract', () => {
  it('uses the current direct-dist Menu surface globally', () => {
    const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');
    const primitive = readFileSync(new URL('./G2Menu.tsx', import.meta.url), 'utf8');

    expect(G2_LIVE_DIST_CSS).toMatch(/\.ui-menu[^\{]*\{[^}]*min-width:180px[^}]*padding:var\(--menu-pad\)[^}]*background:var\(--color-menu-bg\)[^}]*backdrop-filter:var\(--p-menu-backdrop\)[^}]*border:var\(--p-hairline\) solid var\(--color-line\)[^}]*border-radius:var\(--radius-lg\)[^}]*box-shadow:var\(--shadow-menu\)[^}]*display:flex[^}]*flex-direction:column/su);
    expect(primitive).toContain("className={classes('ui-menu', className)}");
    expect(primitive).not.toContain('g2-menu');
    // Both the real 2.1.1 bundle and the local owner consume the density token.
    expect(css).toMatch(/\.ui-menu\s*\{[^}]*min-width:\s*180px[^}]*padding:\s*var\(--menu-pad\)[^}]*background:\s*var\(--color-menu-bg\)[^}]*backdrop-filter:\s*var\(--p-menu-backdrop\)[^}]*border:\s*var\(--p-hairline\) solid var\(--color-line\)[^}]*border-radius:\s*var\(--radius-lg\)[^}]*box-shadow:\s*var\(--shadow-menu\)[^}]*display:\s*flex[^}]*flex-direction:\s*column/su);
    expect(css).not.toContain('.g2-menu-surface');
  });

  it('keeps Header and Composer permission/model popovers on that one surface owner', () => {
    const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');
    const header = readFileSync(new URL('../Header.tsx', import.meta.url), 'utf8');
    const composer = readFileSync(new URL('../ChatInputBar.tsx', import.meta.url), 'utf8');
    const runtime = readFileSync(new URL('../chat/ComposerRuntimeControls.tsx', import.meta.url), 'utf8');
    const select = readFileSync(new URL('./G2Select.tsx', import.meta.url), 'utf8');

    expect(header).toContain("from './ui/G2Menu'");
    expect(header).toContain('className="yunbao-header-menu"');
    expect(composer).toContain('<G2Menu className="g2-permission-dropdown" ref={permissionMenuRef}>');
    expect(runtime).toContain("from '../ui/G2Menu'");
    expect(runtime).toContain('<G2Menu className="g2-model-dropdown"');
    expect(runtime).not.toContain('className="ui-menu g2-model-dropdown"');
    expect(select).toContain("import { createPortal } from 'react-dom'");
    expect(select).toContain('role="listbox"');
    expect(select).not.toContain('<select');

    for (const selector of ['.g2-permission-dropdown', '.g2-model-dropdown', '.yunbao-header-menu']) {
      const start = css.indexOf(`${selector} {`);
      const end = css.indexOf('\n}', start) + 2;
      const rule = css.slice(start, end);
      expect(start, `missing ${selector}`).toBeGreaterThanOrEqual(0);
      expect(rule).not.toMatch(/(?:border|border-radius|background|box-shadow|backdrop-filter|-webkit-backdrop-filter):/u);
    }

  });

  it('routes the message context menu through one exact row contract', () => {
    const feed = readFileSync(new URL('../ChatFeed.tsx', import.meta.url), 'utf8');
    const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');
    const messageMenuStart = feed.indexOf('{messageContextMenu ?');
    const messageMenuEnd = feed.indexOf('{editMessageTarget ?', messageMenuStart);
    const messageMenu = feed.slice(messageMenuStart, messageMenuEnd);

    expect(feed).toContain("from './ui/G2Menu'");
    expect(messageMenu).toContain('createPortal(');
    expect(messageMenu).toContain('document.body');
    expect(messageMenu).toContain('className="g2-chat-message-menu"');
    expect(messageMenu).not.toContain('className="g2-chat-message-menu fixed');
    expect(css).toMatch(/\.g2-chat-message-menu\s*\{[^}]*position:\s*fixed;[^}]*top:\s*var\(--g2-chat-menu-top\);[^}]*left:\s*var\(--g2-chat-menu-left\);/su);
    expect(feed.match(/<G2MenuItem\b/gu)?.length ?? 0).toBe(5);
    for (const label of [
      '从此处开分支',
      'Save as note',
      '生成网页',
      '多选（网页 / 笔记）',
      '在侧边临时讨论',
    ]) expect(feed).toContain(label);
    expect(feed).not.toContain('删除消息');
    expect(feed).not.toMatch(/<G2MenuItem[\s\S]{0,100}\bdanger\b/u);
    expect(feed).not.toContain('className="ui-menu g2-chat-message-menu');
    expect(feed).not.toContain('className="ui-menu-item"');
    expect(feed).not.toContain('className="ui-menu-item is-danger"');
    expect(feed).not.toContain('fixed bg-surface-bright border border-outline-variant rounded-lg shadow-lg');
    expect(css).toContain('.ui-menu-item {');
    // 2.1.1 adoption is behavior/style compared in g2-notes-stability, not the old ABI fixture.
    expect(css).toMatch(/\.ui-menu-item\s*\{[^}]*gap:\s*7px;[^}]*padding:\s*var\(--menu-item-padding-block\) var\(--menu-item-padding-inline\);/su);
    expect(css).toMatch(/\.ui-menu-item:hover:not\(:disabled\):not\(\.is-active\):not\(\.is-danger\)\s*\{[^}]*background:\s*var\(--color-hover\)/su);
    expect(css).toMatch(/\.ui-menu-item\.is-active\s*\{[^}]*background:\s*var\(--color-hover\)[^}]*color:\s*var\(--color-text\)/su);
    expect(css).toMatch(/\.ui-menu-item svg\s*\{[^}]*width:\s*16px[^}]*height:\s*16px[^}]*flex:\s*none/su);
  });

  it('does not let Sidebar or Notes rebuild Menu rows with local utility stacks', () => {
    const sidebar = readFileSync(new URL('../../sidebar.tsx', import.meta.url), 'utf8');
    const notes = readFileSync(new URL('../NotesMode.tsx', import.meta.url), 'utf8');
    const source = `${sidebar}\n${notes}`;

    expect(source).not.toMatch(/ui-menu[^"'`]*\bpy-1\b/u);
    expect(source).not.toMatch(/className=(?:"|`)[^"`]*(?:w-full flex items-center|w-full text-left)[^"`]*hover:bg-surface-container/u);
    expect(sidebar).toContain("from './components/ui/G2Menu'");
    expect(sidebar.match(/<G2Menu\b/gu)?.length ?? 0).toBeGreaterThanOrEqual(2);
    expect(sidebar.match(/<G2MenuItem\b/gu)?.length ?? 0).toBeGreaterThanOrEqual(8);
    expect(sidebar).not.toContain('className="ui-menu');
    expect(sidebar).not.toContain('className="ui-menu-item');
    expect(notes).toContain("from './ui/G2Menu'");
    expect(notes.match(/<NotesActionMenu\b/gu)).toHaveLength(4);
    const noteMenu = readFileSync(new URL('../NotesActionMenu.tsx', import.meta.url), 'utf8');
    expect(noteMenu).toContain('<G2Menu');
    expect(noteMenu).toContain('createPortal(');
    expect(notes.match(/<G2MenuItem\b/gu)?.length ?? 0).toBeGreaterThanOrEqual(15);
    expect(notes).not.toContain('className="ui-menu-item"');
    expect(notes).not.toContain('className="ui-menu-item is-danger"');
    expect(notes.match(/<G2MenuSeparator\b/gu)?.length ?? 0).toBeGreaterThanOrEqual(3);
  });

  it('gives every shared Menu item the fixed G2 menuitem role by default', () => {
    const primitive = readFileSync(new URL('./G2Menu.tsx', import.meta.url), 'utf8');

    expect(primitive).toContain("role = 'menuitem'");
    expect(primitive).toContain('role={role}');
    expect(primitive).toContain('`ui-menu-item--${size}`');
    expect(primitive).not.toContain('motion');
    expect(primitive).not.toContain('g2-popover-in');

    const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');
    expect(css).toMatch(/\.ui-menu-item--lg\s*\{[^}]*min-height:\s*44px;[^}]*padding:\s*12px 14px;[^}]*font-size:\s*var\(--text-sm\);/su);
    expect(css).not.toMatch(/@media \(max-width:\s*640px\)\s*\{\s*\.ui-menu-item,/su);
  });

  it('routes settings and workflow picker menus through the same G2 owner', () => {
    const models = readFileSync(new URL('../ModelsManager.tsx', import.meta.url), 'utf8');
    const workflow = readFileSync(new URL('../WorkflowOrchestration.tsx', import.meta.url), 'utf8');

    expect(models).toContain("from './ui/G2Menu'");
    expect(models).toContain('<G2Menu className="g2-model-add-menu">');
    expect(models.match(/<G2MenuItem\b/gu)?.length ?? 0).toBeGreaterThanOrEqual(3);
    expect(workflow).toContain("from './ui/G2Menu'");
    expect(workflow).toContain('<G2Menu className="g2-workflow-node-menu">');
    expect(workflow).toContain("(['agent_task', 'human_gate', 'check'] as const).map");
    expect(workflow.match(/<G2MenuItem\b/gu)?.length ?? 0).toBeGreaterThanOrEqual(1);
    expect(models).not.toContain('min-w-[168px] bg-surface-bright border border-outline-variant rounded-lg shadow-lg py-1');
    expect(workflow).not.toContain('w-[176px] rounded-xl border border-outline-variant/55 bg-surface-bright p-1.5 shadow-lg');
  });

});
