import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { LanguageProvider } from './LanguageContext';
import { RightPanel } from './RightPanel';

vi.stubGlobal('localStorage', {
  getItem: () => 'zh',
  setItem: () => undefined,
});

describe('RightPanel command output sync', () => {
  it('distinguishes a failed or pending file listing from an empty directory', () => {
    for (const state of [{ error: 'fixture listing failed', loading: false }, { error: null, loading: true }]) {
      const html = renderToStaticMarkup(<LanguageProvider><RightPanel
        runStatus="idle" isOpen detail={{ kind: 'files' }} commandLogs={[]}
        workspaceAuthorized workspaceFileTree={{
          directories: { '.': state }, expanded: {}, query: '',
          search: { files: [], loading: false, error: null, truncated: false },
          load: async () => {}, refresh: async () => {}, toggle: () => {}, setQuery: () => {}, retrySearch: () => {},
        }}
      /></LanguageProvider>);
      expect(html).not.toContain('工作区为空。');
      expect(html).toContain('workspace-files-status');
      expect(html).toContain(state.error ?? '正在读取文件');
    }
  });
  it('shows raw runtime evidence without shell prompts or keyword-derived status', () => {
    const html = renderToStaticMarkup(<LanguageProvider><RightPanel
      runStatus="idle" isOpen detail={{ kind: 'output' }}
      commandLogs={['[CHAT] 用户询问 FAILED 与 SUCCESS 的区别\n  保留缩进']}
    /></LanguageProvider>);
    expect(html).toContain('运行日志');
    expect(html).toContain('清除当前显示');
    expect(html).not.toContain('Command output');
    expect(html).not.toContain('command-output-prompt');
    expect(html).not.toContain('is-danger');
    expect(html).not.toContain('is-success');
    expect(html).toContain('区别\n  保留缩进');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*data-testid="command-output-clear-btn"|<button[^>]*data-testid="command-output-clear-btn"[^>]*disabled=""/);
  });

  it('uses the product language for empty runtime evidence', () => {
    const html = renderToStaticMarkup(<LanguageProvider><RightPanel
      runStatus="idle" isOpen detail={{ kind: 'output' }} commandLogs={[]}
    /></LanguageProvider>);
    expect(html).toContain('暂无运行日志');
  });

  it('marks the exact Chat tool log opened from a G2 tool activity', () => {
    const html = renderToStaticMarkup(
      <LanguageProvider>
        <RightPanel
          runStatus="idle"
          commandLogs={[
            '[CHAT] Step 1: read_file args={"path":"src/App.tsx"}',
            '[CHAT] Step 2: run_terminal_cmd args={"command":"pnpm test"}',
          ]}
          highlightedLogIndex={1}
          isOpen
          onHide={vi.fn()}
          detail={{ kind: 'output' }}
        />
      </LanguageProvider>,
    );

    expect(html).toContain('data-testid="command-output-highlight"');
    expect(html).toContain('pnpm test');
    expect(html).toContain('g2-workspace-panel__command-output-line is-highlighted');
    expect(html).not.toContain('ring-[var(');
    expect(html).not.toContain('bg-[var(');
  });
});
