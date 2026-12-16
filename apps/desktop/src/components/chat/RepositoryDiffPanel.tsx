import { useMemo, useState, type CSSProperties } from 'react';

import type {
  WorkspaceChange,
  WorkspaceChangeStatus,
} from '../../services/workspaceApi';
import { Button } from '../ui/Button';
import { G2Tooltip } from '../ui/G2Tooltip';
import { PanelHeader } from '../ui/PanelHeader';
import { SegmentedControl } from '../ui/SegmentedControl';
import { YunbaoIcon } from '../ui/YunbaoIcon';
import { DiffLines } from './DiffLines';
import type { RepositoryDiffState } from './useRepositoryDiffController';

type ViewMode = 'list' | 'tree';
type TreeNode = {
  name: string;
  path: string;
  kind: 'file' | 'folder';
  status?: WorkspaceChangeStatus;
  children: TreeNode[];
};

const STATUS_GLYPH: Record<WorkspaceChangeStatus, string> = {
  modified: 'M',
  added: 'A',
  deleted: 'D',
  renamed: 'R',
  untracked: 'U',
  conflicted: 'C',
  ignored: 'I',
  clean: '·',
  unknown: '?',
};

function truncateLeft(path: string, maxLength = 60): string {
  return path.length <= maxLength ? path : `…${path.slice(path.length - maxLength + 1)}`;
}

function buildTree(changes: readonly WorkspaceChange[]): TreeNode[] {
  const root: TreeNode = { name: '', path: '', kind: 'folder', children: [] };
  for (const entry of [...changes].sort((left, right) => left.path.localeCompare(right.path))) {
    const parts = entry.path.split('/');
    let current = root;
    parts.forEach((name, index) => {
      const isFile = index === parts.length - 1;
      const path = parts.slice(0, index + 1).join('/');
      let child = current.children.find((candidate) => (
        candidate.name === name && candidate.kind === (isFile ? 'file' : 'folder')
      ));
      if (!child) {
        child = {
          name,
          path,
          kind: isFile ? 'file' : 'folder',
          status: isFile ? entry.status : undefined,
          children: [],
        };
        current.children.push(child);
      }
      current = child;
    });
  }
  return root.children;
}

export function RepositoryDiffPanel({
  state,
  t,
  onOpen,
  onBack,
}: {
  state: RepositoryDiffState;
  t: (key: string) => string;
  onOpen: (path: string) => void;
  onBack: () => void;
}) {
  const [viewMode, setViewMode] = useState<ViewMode>('list');
  const [collapsedPaths, setCollapsedPaths] = useState<ReadonlySet<string>>(new Set());
  const treeRoots = useMemo(() => buildTree(state.changes), [state.changes]);
  const flatTree = useMemo(() => {
    const result: Array<{ node: TreeNode; depth: number }> = [];
    const walk = (nodes: readonly TreeNode[], depth: number) => {
      nodes.forEach((node) => {
        result.push({ node, depth });
        if (node.kind === 'folder' && !collapsedPaths.has(node.path)) {
          walk(node.children, depth + 1);
        }
      });
    };
    walk(treeRoots, 0);
    return result;
  }, [collapsedPaths, treeRoots]);

  if (state.mode === 'detail') {
    return (
      <div className="changes-pane">
        <PanelHeader
          title={t('Changes')}
          subtitle={truncateLeft(state.selectedPath ?? '', 50)}
          closable={false}
        />
        <div className="diff-head">
          <Button variant="ghost" size="sm" onClick={onBack}>
            <span aria-hidden>←</span>
            <span className="back-label">{t('Back')}</span>
          </Button>
        </div>
        {state.loading ? (
          <div className="empty-state">{t('Loading diff…')}</div>
        ) : state.error ? (
          <div className="empty-state is-error">{state.error}</div>
        ) : state.lines.length > 0 ? (
          <div className="dv-lines-wrap"><DiffLines lines={state.lines} /></div>
        ) : (
          <div className="empty-state">{t('No diff available')}</div>
        )}
      </div>
    );
  }

  return (
    <div className="changes-pane">
      <PanelHeader title={t('Changes')} closable={false}>
        <span className="dv-change-count">
          {t('{n} changes').replace('{n}', String(state.changes.length))}
        </span>
        <SegmentedControl<ViewMode>
          value={viewMode}
          size="sm"
          options={[
            { id: 'list', label: t('List') },
            { id: 'tree', label: t('Tree') },
          ]}
          onChange={setViewMode}
          ariaLabel={t('Changes view')}
        />
      </PanelHeader>
      <div className="ch-head">
        {state.gitInfo?.is_git_repo ? (
          <>
            <span className="br-label">{t('Branch')}</span>
            <span className="br-name">{state.gitInfo.branch ?? '—'}</span>
            {state.gitInfo.ahead > 0 || state.gitInfo.behind > 0 ? (
              <span className="sync-info">
                {state.gitInfo.ahead > 0 ? <span className="ahead">↑{state.gitInfo.ahead}</span> : null}
                {state.gitInfo.behind > 0 ? <span className="behind">↓{state.gitInfo.behind}</span> : null}
              </span>
            ) : null}
          </>
        ) : (
          <span className="empty-head">{t('Not a Git repository')}</span>
        )}
      </div>
      {state.loading ? (
        <div className="empty-state">{t('Loading changes…')}</div>
      ) : state.error ? (
        <div className="empty-state is-error">{state.error}</div>
      ) : state.changes.length === 0 ? (
        <div className="empty-state">
          {state.gitInfo?.is_git_repo ? t('Working tree clean') : t('Not a Git repository')}
        </div>
      ) : viewMode === 'list' ? (
        <div className="ch-list">
          <div className="ch-list-content">
            {state.changes.map((entry) => (
              <G2Tooltip key={entry.path} content={entry.path}>
                <button type="button" className="ch-row" onClick={() => onOpen(entry.path)}>
                  <span className={`badge ${entry.status}`}>{STATUS_GLYPH[entry.status]}</span>
                  <span className="fpath">{truncateLeft(entry.path)}</span>
                </button>
              </G2Tooltip>
            ))}
          </div>
        </div>
      ) : (
        <div className="ch-list ch-tree">
          <div className="ch-list-content">
            <ul className="tree-list">
              {flatTree.map(({ node, depth }) => (
                <li key={node.path} className="tree-node">
                  {node.kind === 'folder' ? (
                    <button
                      type="button"
                      className="tree-row tree-folder"
                      style={{ '--g2-change-tree-depth': depth } as CSSProperties}
                      onClick={() => setCollapsedPaths((current) => {
                        const next = new Set(current);
                        if (next.has(node.path)) next.delete(node.path);
                        else next.add(node.path);
                        return next;
                      })}
                    >
                      <YunbaoIcon name="folder" role="metadata" className="tree-icon" />
                      <span className="tree-name">{node.name}</span>
                    </button>
                  ) : (
                    <G2Tooltip content={node.path}>
                      <button
                        type="button"
                        className="tree-row tree-file"
                        style={{ '--g2-change-tree-depth': depth } as CSSProperties}
                        onClick={() => onOpen(node.path)}
                      >
                        <span className={`badge ${node.status ?? 'unknown'}`}>
                          {STATUS_GLYPH[node.status ?? 'unknown']}
                        </span>
                        <span className="tree-name">{node.name}</span>
                      </button>
                    </G2Tooltip>
                  )}
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </div>
  );
}
