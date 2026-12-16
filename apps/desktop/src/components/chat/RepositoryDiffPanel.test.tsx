import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { RepositoryDiffPanel } from './RepositoryDiffPanel';
import type { RepositoryDiffState } from './useRepositoryDiffController';

const t = (key: string) => key;

function state(patch: Partial<RepositoryDiffState> = {}): RepositoryDiffState {
  return {
    changes: [],
    gitInfo: null,
    mode: 'list',
    selectedPath: null,
    lines: [],
    loading: false,
    error: null,
    ...patch,
  };
}

describe('RepositoryDiffPanel', () => {
  it('renders the fixed G2 changed-file list', () => {
    const html = renderToStaticMarkup(
      <RepositoryDiffPanel
        state={state({
          changes: [
            { path: 'src/App.tsx', status: 'modified' },
            { path: 'src/new.ts', status: 'untracked' },
          ],
          gitInfo: {
            is_git_repo: true,
            branch: 'main',
            branches: ['main'],
            ahead: 1,
            behind: 2,
          },
        })}
        t={t}
        onOpen={() => undefined}
        onBack={() => undefined}
      />,
    );

    expect(html).toContain('class="changes-pane"');
    expect(html).toContain('class="dv-change-count"');
    expect(html).toContain('class="ch-row"');
    expect(html).toContain('class="badge modified"');
    expect(html).toContain('class="badge untracked"');
    expect(html).toContain('↑1');
    expect(html).toContain('↓2');
  });

  it('renders selected file detail through the shared two-gutter DiffLines', () => {
    const html = renderToStaticMarkup(
      <RepositoryDiffPanel
        state={state({
          mode: 'detail',
          selectedPath: 'src/App.tsx',
          lines: [
            { type: 'del', text: 'old', oldNo: 8 },
            { type: 'add', text: 'new', newNo: 8 },
          ],
        })}
        t={t}
        onOpen={() => undefined}
        onBack={() => undefined}
      />,
    );

    expect(html).toContain('class="diff-head"');
    expect(html).toContain('class="dv-lines-wrap"');
    expect(html).toContain('class="diff-lines"');
    expect(html).toContain('class="dl-gutter old"');
    expect(html).toContain('class="dl-gutter new"');
  });
});
