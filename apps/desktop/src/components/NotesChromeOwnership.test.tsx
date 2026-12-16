import { readFileSync } from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { NotesMode } from './NotesMode';

const source = readFileSync(new URL('./NotesMode.tsx', import.meta.url), 'utf8');

describe('Notes fixed-G2 chrome ownership', () => {
  it('leaves standalone window closing to the native traffic light', () => {
    const html = renderToStaticMarkup(
      <NotesMode standalone onExit={vi.fn()} />,
    );

    expect(html).toContain('data-notes-window-mode="standalone"');
    expect(html).not.toContain('关闭笔记窗口');
    expect(html).not.toContain('aria-label="返回对话"');
  });

  it('keeps exactly one embedded back path', () => {
    const html = renderToStaticMarkup(
      <NotesMode onExit={vi.fn()} />,
    );

    expect(html).toContain('data-notes-window-mode="embedded"');
    expect(html.match(/aria-label="返回对话"/gu)).toHaveLength(1);
  });

  it('assigns list, document and companion chrome to named single owners', () => {
    expect(source).toContain("from './ui/WindowChrome'");
    expect(source.match(/<WindowChrome\b/gu)).toHaveLength(2);
    expect(source).toContain('data-notes-chrome-owner="list"');
    expect(source).toContain('data-notes-chrome-owner="document"');
    expect(source).toContain('data-notes-chrome-owner="companion"');
    expect(source).toContain('className="notes-sidebar-header__actions"');
    expect(source).toContain('title="云宝陪写"');
    expect(source).not.toContain('className="notes-chat-header"');
    expect(source).not.toContain('border-outline-variant/35');
    expect(source).not.toContain('border-outline-variant/40');
    expect(source).toContain('className="notes-sidebar-header__collapse"');
    expect(source).not.toContain('notes-list-collapse-handle');
    expect(source).not.toContain('onDoubleClick={collapseNoteList}');
  });

  it('keeps one document action owner without duplicated secondary exits', () => {
    const editorActions = source.slice(
      source.indexOf('className="notes-editor-actions'),
      source.indexOf('<div className="notes-editor-drop-zone'),
    );

    expect(editorActions).toContain('{dirty && (');
    expect(editorActions).not.toContain('className="notes-editor-secondary-action"');
    expect(source.match(/void generateWebpage\(\)/gu)).toHaveLength(1);
  });
});
