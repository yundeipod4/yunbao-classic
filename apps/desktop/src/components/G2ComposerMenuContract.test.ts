import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { G2_LIVE_DIST_CSS } from '../testSupport/g2LiveDistTestReference';

const composer = readFileSync(new URL('./ChatInputBar.tsx', import.meta.url), 'utf8');
const feed = readFileSync(new URL('./ChatFeed.tsx', import.meta.url), 'utf8');
const app = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');
const menu = readFileSync(new URL('./ui/G2Menu.tsx', import.meta.url), 'utf8');
const picker = readFileSync(new URL('./chat/ComposerPickerMenu.tsx', import.meta.url), 'utf8');
const mcpBadge = readFileSync(new URL('./McpBindingBadge.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8');
const referenceCss = G2_LIVE_DIST_CSS;

describe('fixed G2 Composer menu ownership', () => {
  it('ports the upstream Menu and MenuItem primitives as one React owner', () => {
    expect(menu).toContain('ui-menu');
    expect(menu).toContain('ui-menu-item');
    expect(menu).toContain('ui-menu-sep');
    expect(menu).not.toContain('g2-menu');
    expect(menu).not.toMatch(/rounded-|shadow-|bg-surface|border-outline|text-on-surface|px-|py-/u);
    expect(css).toMatch(/\.ui-menu-sep\s*\{[^}]*height:\s*1px[^}]*margin:\s*4px 0[^}]*background:\s*var\(--color-line\)/su);
  });

  it('routes agent, command, session and file sheets through the G2 picker owner', () => {
    expect(picker).toContain("variant === 'slash' ? 'slash-menu' : 'mention-menu'");
    expect(picker).toContain('sheet-header');
    expect(picker).toContain("variant === 'slash' ? 'slash-item' : 'mention-item'");
    expect(picker).toContain("variant === 'slash' ? 'sheet-empty' : 'mention-state dim'");
    expect(composer.match(/<ComposerPickerMenu/gu)?.length ?? 0).toBeGreaterThanOrEqual(4);
    expect(composer).not.toContain('yunbao-popover-surface absolute bottom-full left-0 mb-2 w-72');
    expect(referenceCss).toMatch(/\.slash-menu\[data-menu-frame\][^\{]*\{[^}]*bottom:calc\(100% \+ var\(--space-2\)\)[^}]*left:0;right:0[^}]*padding:var\(--space-1-5\) var\(--space-3\)[^}]*background:var\(--color-menu-bg-frost\)[^}]*backdrop-filter:var\(--p-menu-backdrop\)[^}]*border:var\(--p-hairline\) solid var\(--color-line\)[^}]*box-shadow:var\(--shadow-menu\)/su);
    expect(referenceCss).toMatch(/\.mention-menu\[data-menu-frame\][^\{]*\{[^}]*bottom:calc\(100% \+ var\(--space-2\)\)[^}]*left:0;right:0[^}]*padding:var\(--space-1-5\) var\(--space-3\)[^}]*background:var\(--color-menu-bg-frost\)[^}]*backdrop-filter:var\(--p-menu-backdrop\)[^}]*border:var\(--p-hairline\) solid var\(--color-line\)[^}]*box-shadow:var\(--shadow-menu\)/su);
    expect(picker).toContain('data-menu-frame');
    expect(picker).toContain("type ComposerPickerVariant = 'mention' | 'slash';");
    expect(composer).toContain('<ComposerPickerMenu\n          variant="slash"');
    expect(css).toMatch(/\.slash-menu\[data-menu-frame\]\s*\{[^}]*bottom:\s*calc\(100% \+ var\(--space-2\)\)[^}]*padding:\s*var\(--space-1-5\) var\(--space-3\)[^}]*background:\s*var\(--color-menu-bg-frost\)[^}]*border:\s*var\(--p-hairline\) solid var\(--color-line\)[^}]*box-shadow:\s*var\(--shadow-menu\)/su);
    expect(css).toMatch(/\.mention-menu\[data-menu-frame\]\s*\{[^}]*bottom:\s*calc\(100% \+ var\(--space-2\)\)[^}]*padding:\s*var\(--space-1-5\) var\(--space-3\)[^}]*background:\s*var\(--color-menu-bg-frost\)[^}]*border:\s*var\(--p-hairline\) solid var\(--color-line\)[^}]*box-shadow:\s*var\(--shadow-menu\)/su);
    expect(css).toMatch(/\.slash-item\s*\{[^}]*display:\s*flex[^}]*align-items:\s*baseline[^}]*gap:\s*var\(--space-2\)[^}]*padding:\s*var\(--menu-row-padding-block\) var\(--menu-row-padding-inline\)/su);
    expect(css).toMatch(/\.mention-item\s*\{[^}]*align-items:\s*center[^}]*gap:\s*var\(--menu-row-gap-icon\)[^}]*padding:\s*var\(--menu-row-padding-block\) var\(--space-2\)/su);
    expect(css).not.toContain('.g2-composer-picker');
  });

  it('keeps picker results inside the official bounded scroll owner', () => {
    expect(picker).toContain("variant === 'slash' ? 'slash-scroll' : 'mention-scroll'");
    expect(css).toMatch(/\.slash-scroll\s*\{[^}]*max-height:\s*var\(--g2-picker-scroll-max-height, var\(--p-slash-menu-h\)\)[^}]*overflow-y:\s*auto/su);
    expect(css).toMatch(/\.mention-scroll\s*\{[^}]*max-height:\s*var\(--g2-picker-scroll-max-height, var\(--p-mention-menu-h\)\)[^}]*overflow-y:\s*auto/su);
    expect(picker).toContain("'--g2-picker-scroll-max-height': maxHeight === undefined ? undefined : `${maxHeight}px`");
    expect(css).toContain('mask-image: var(--g2-picker-mask, none)');
    // These only check ownership; real viewport limits, rows and thumb drag
    // are exercised against the released component in g2-component-reference.
    expect(css).toMatch(/\.slash-item\s*\{[^}]*display:\s*flex[^}]*align-items:\s*baseline/su);
    expect(css).toMatch(/\.slash-desc\s*\{[^}]*overflow:\s*hidden[^}]*text-overflow:\s*ellipsis[^}]*white-space:\s*nowrap/su);
  });

  it('routes attach and scenario actions through the upstream Menu primitives', () => {
    expect(composer).toContain("from './ui/G2Menu'");
    expect(composer.match(/<G2Menu(?:\s|>)/gu)?.length ?? 0).toBeGreaterThanOrEqual(4);
    expect(
      (composer.match(/<G2MenuItem/gu)?.length ?? 0)
      + (composer.match(/<ComposerAddMenuRow/gu)?.length ?? 0),
    ).toBeGreaterThanOrEqual(12);
    expect(composer).toContain('<G2MenuSeparator />');
    expect(composer).not.toContain('w-full flex items-center gap-3 px-3 py-2 yunbao-product-meta');
    expect(css).toMatch(/\.g2-composer-add-menu\s*\{[^}]*bottom:\s*calc\(100% \+ 8px\)[^}]*left:\s*0[^}]*right:\s*0[^}]*padding:\s*6px 12px[^}]*gap:\s*1px/su);
    expect(css).toMatch(/\.g2-composer-add-menu \.ui-menu-item\s*\{[^}]*gap:\s*7px[^}]*margin:\s*0 -6px[^}]*padding:\s*2px 10px[^}]*font-size:\s*var\(--yunbao-product-text-control\)/su);
    expect(css).not.toMatch(/\.g2-composer-add-menu\s*\{[^}]*(?:min-width|max-width):/su);
  });

  it('mounts the add menu in the full-width Composer input wrapper instead of the 32px trigger', () => {
    expect(composer).toContain('ref={composerInputWrapRef}');
    expect(composer).toContain(
      'attachMenuOpen && composerInputWrapRef.current ? createPortal(',
    );
    expect(composer).toContain('<>{notesMode ? (');
    expect(composer.match(/composerInputWrapRef\.current,/gu)).toHaveLength(1);
  });

  it('ports the active direct-dist desktop add-menu rows and their real work-mode bridge', () => {
    expect(composer).toContain('function ComposerAddMenuRow');
    expect(composer).toContain('className="g2-composer-add-menu-scroll"');
    expect(composer).toContain('icon="attachment"');
    expect(composer).toContain('name={addMenuCopy.file.name}');
    expect(composer).toContain('description={addMenuCopy.file.description}');
    expect(composer).toContain('icon="target"');
    expect(composer).toContain('name={addMenuCopy.target.name}');
    expect(composer).toContain('description={addMenuCopy.target.description}');
    expect(composer).toContain('icon="edit"');
    expect(composer).toContain('name={addMenuCopy.plan.name}');
    expect(composer).toContain('description={addMenuCopy.plan.description}');
    expect(composer).toContain('icon="node-tree"');
    expect(composer).toContain('name={addMenuCopy.workflow.name}');
    expect(composer).toContain('description={addMenuCopy.workflow.description}');
    expect(composer).not.toContain('name="Swarm"');
    expect(composer).not.toContain('swarmActive');
    expect(composer).toContain("onSendMessage(inputValue, attachments, intent, goalModeArmed ? 'goal' : null, editSource)");
    expect(css).toMatch(/\.g2-composer-add-menu-scroll\s*\{[^}]*max-height:\s*228px[^}]*overflow-y:\s*auto[^}]*scrollbar-width:\s*none/su);
    expect(css).toMatch(/\.g2-composer-add-menu-row-icon\s*\{[^}]*width:\s*var\(--yunbao-g2-icon-sm\)[^}]*color:\s*var\(--yunbao-g2-text-muted\)/su);
    expect(css).toMatch(/\.g2-composer-add-menu-row-name\s*\{[^}]*font-weight:\s*var\(--yunbao-g2-weight-medium\)/su);
    expect(css).toMatch(/\.g2-composer-add-menu-row-description\s*\{[^}]*margin-left:\s*4px[^}]*font-size:\s*var\(--ui-font-size-sm\)/su);
  });

  it('keeps Yunbao content wired to its real product owners', () => {
    expect(composer).toContain('name={addMenuCopy.note.name}');
    expect(composer).toContain('description={addMenuCopy.note.description}');
    expect(composer).toContain('setNotePickerOpen(true)');
    expect(composer).toContain('loadComposerNoteContext');
    expect(composer).not.toContain("setFileFilter('notes/')");
    expect(composer).not.toContain('SessionOverviewBoard');
    expect(composer).not.toContain('open-session-overview');
    expect(composer).toContain('description={addMenuCopy.skill.description}');
    expect(composer).toContain('visibleSlashCommands');
    expect(feed).toContain('onOpenMcpSettings={onOpenMcpSettings}');
    expect(app).toContain("onOpenMcpSettings={() => setView('mcp')}");
    expect(app).not.toContain("onOpenMcpBind={() => setView('agents')}");
  });

  it('keeps every plus-menu extension on the same G2 row anatomy and Yunbao action', () => {
    expect(composer).toContain('name={addMenuCopy.localFile.name}');
    expect(composer).toContain('name={addMenuCopy.knowledgeBase.name}');
    expect(composer).not.toContain('name="Swarm"');
    expect(mcpBadge).toContain("variant === 'menu'");
    expect(mcpBadge).toContain('className="g2-composer-add-menu-row"');
    expect(mcpBadge).toContain('MCP 服务');
    expect(mcpBadge).toContain('onClick={onOpenBind}');
  });

  it('ports the official add-menu focus and keyboard-close behavior to Yunbao extensions', () => {
    expect(composer).toContain('ref={attachMenuRef}');
    expect(composer).toContain('onKeyDown={handleAttachMenuKeyDown}');
    expect(composer).toContain("event.key === 'ArrowDown'");
    expect(composer).toContain("'ArrowUp'");
    expect(composer).toContain("event.key === 'Escape'");
    expect(composer).toContain('data-input-owner="g2-composer-skill-filter"');
    expect(composer).toContain('data-input-owner="g2-composer-session-filter"');
    expect(composer).toContain('data-input-owner="g2-composer-note-filter"');
    expect(composer).toContain('setNotePickerOpen(false)');
  });

  it('keeps plus-menu copy localized while preserving Yunbao product names', () => {
    expect(composer).toContain("const addMenuCopy = language === 'zh'");
    expect(composer).toContain("file: { name: '文件', description: '上传文件' }");
    expect(composer).toContain("file: { name: 'File', description: 'Upload a file' }");
    expect(composer).toContain('name={addMenuCopy.workflow.name}');
    expect(composer).toContain('name={addMenuCopy.note.name}');
    expect(composer).toContain('name={addMenuCopy.skill.name}');
  });

  it('closes competing Composer surfaces before opening a plus-menu destination', () => {
    expect(composer).toContain('const closeComposerTransientSurfaces = useCallback');
    expect(composer).toContain('setKbSearchOpen(false)');
    expect(composer).toContain('setScheduledTasksOpen(false)');
    expect(composer).toContain('setScenarioMenuOpen(false)');
    expect(composer).toContain('closeComposerTransientSurfaces();');
  });

  it('uses the fixed G2 AttachmentChip geometry instead of a local rectangular chip', () => {
    expect(composer).toContain('g2-attachment-chip');
    expect(composer).toContain('g2-attachment-tile');
    expect(composer).toContain('g2-attachment-remove');
    expect(composer).not.toContain('bg-surface-container border border-outline-variant/40 rounded-lg');
    expect(css).toMatch(/\.g2-attachment-chip\s*\{[^}]*border-radius:\s*var\(--yunbao-g2-radius-full\)[^}]*font-size:\s*var\(--yunbao-product-text-meta\)/su);
  });
});
