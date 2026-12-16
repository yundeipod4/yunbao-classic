import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import * as systemPathContract from './openInSystem';
import {
  absoluteWorkspacePath,
  isHtmlWorkspacePath,
  shouldOpenWorkspacePathInSystem,
} from './openInSystem';

describe('openInSystem helpers', () => {
  it('detects HTML paths without classifying source files as pages', () => {
    expect(isHtmlWorkspacePath('report.html')).toBe(true);
    expect(isHtmlWorkspacePath('docs/index.HTM')).toBe(true);
    expect(isHtmlWorkspacePath('src/view.tsx')).toBe(false);
  });

  it('joins POSIX and Windows workspace paths', () => {
    expect(absoluteWorkspacePath('/Users/me/project', 'dist/index.html')).toBe(
      '/Users/me/project/dist/index.html',
    );
    expect(absoluteWorkspacePath('C:\\workspace', 'dist\\index.html')).toBe(
      'C:\\workspace\\dist\\index.html',
    );
  });

  it('rejects absolute and traversal paths outside the bound workspace', () => {
    expect(absoluteWorkspacePath('/Users/me/project', '/tmp/page.html')).toBeNull();
    expect(absoluteWorkspacePath('/Users/me/project', '../other/page.html')).toBeNull();
    expect(absoluteWorkspacePath('/Users/me/project', '/Users/me/project/page.html')).toBe(
      '/Users/me/project/page.html',
    );
    expect(absoluteWorkspacePath('', 'page.html')).toBeNull();
    expect(absoluteWorkspacePath('/Users/me/project', 'report\0.docx')).toBeNull();
    expect(absoluteWorkspacePath('/Users/me/project', 'reports/')).toBeNull();
  });

  it('normalizes local path separators for system-open path generation', () => {
    expect(absoluteWorkspacePath('C:\\workspace', 'dist\\foo bar.txt')).toBe(
      'C:\\workspace\\dist\\foo bar.txt',
    );
  });

  it('opens rendered pages and native deliverables with the system application', () => {
    expect(shouldOpenWorkspacePathInSystem('report.html')).toBe(true);
    expect(shouldOpenWorkspacePathInSystem('report.docx')).toBe(true);
    expect(shouldOpenWorkspacePathInSystem('sheet.xlsx')).toBe(true);
    expect(shouldOpenWorkspacePathInSystem('slides.pptx')).toBe(true);
    expect(shouldOpenWorkspacePathInSystem('document.pdf')).toBe(true);
    expect(shouldOpenWorkspacePathInSystem('src/App.tsx')).toBe(false);
    expect(shouldOpenWorkspacePathInSystem('notes.md')).toBe(false);
    expect(shouldOpenWorkspacePathInSystem('data.csv')).toBe(false);
  });

  it('never falls back to a browser file URL for native deliverables', () => {
    const source = readFileSync(new URL('./openInSystem.ts', import.meta.url), 'utf8');
    expect(source).not.toContain('file://');
    expect(source).not.toContain('window.open(fileHref');
  });

  it('keeps operating-system open and Finder reveal as separate native commands', () => {
    const source = readFileSync(new URL('./openInSystem.ts', import.meta.url), 'utf8');
    const rust = readFileSync(new URL('../../src-tauri/src/lib.rs', import.meta.url), 'utf8');
    const permissions = readFileSync(
      new URL('../../src-tauri/permissions/clutch-commands.toml', import.meta.url),
      'utf8',
    );

    expect(source).toContain("invoke('clutch_open_path'");
    expect(source).toContain("invoke('clutch_reveal_path'");
    expect(rust).toContain('fn clutch_reveal_path');
    expect(rust).toContain('clutch_reveal_path');
    expect(rust).toContain('.arg("-R")');
    expect(permissions).toMatch(
      /commands\.allow\s*=\s*\[[^\]]*"clutch_open_path"[^\]]*"clutch_reveal_path"[^\]]*\]/su,
    );
  });

  it('preserves native IPC rejection details as an Error for the UI boundary', () => {
    const normalize = (
      systemPathContract as { normalizeSystemPathError?: (error: unknown) => Error }
    ).normalizeSystemPathError;

    expect(normalize).toBeTypeOf('function');
    if (!normalize) return;

    expect(normalize('Command clutch_reveal_path not allowed').message)
      .toBe('Command clutch_reveal_path not allowed');
    expect(normalize({ message: 'path does not exist' }).message)
      .toBe('path does not exist');
  });
});
