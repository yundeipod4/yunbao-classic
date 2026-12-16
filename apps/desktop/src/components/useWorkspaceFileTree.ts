import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { fetchWorkspaceTree, searchWorkspaceFiles, type FileTreeNode } from '../services/workspaceApi';

type Scope = { key: string; runId: string; authorized: boolean };
export type DirectoryRead = { nodes?: FileTreeNode[]; loading: boolean; error: string | null };
type SearchRead = { files: FileTreeNode[]; loading: boolean; error: string | null; truncated: boolean };
export interface WorkspaceFileTreeState {
  directories: Record<string, DirectoryRead>;
  expanded: Record<string, boolean>;
  query: string;
  search: SearchRead;
}
export interface WorkspaceFileTreeController extends WorkspaceFileTreeState {
  load: (path: string) => Promise<void>;
  toggle: (path: string) => void;
  refresh: () => Promise<void>;
  setQuery: (query: string) => void;
  retrySearch: () => void;
}
const emptySearch = (): SearchRead => ({ files: [], loading: false, error: null, truncated: false });
const emptyTree = (): WorkspaceFileTreeState => ({ directories: {}, expanded: {}, query: '', search: emptySearch() });

/**
 * Replaces App's eager read and RightPanel's separate expansion state.
 * Kimi 2.2.0 XNe/FileTreeSidebar: per-directory reads/retry, 300ms search.
 * Scope identity fences A→B→A and same-workspace reactivation.
 */
export function useWorkspaceFileTree(scope: Scope, selectionVersion: RefObject<number>, visible: boolean): WorkspaceFileTreeController {
  const activeScope = useRef(scope);
  activeScope.current = scope;
  const [read, setRead] = useState(() => ({ scope, state: emptyTree() }));
  const current = useRef(read);
  if (current.current.scope !== scope) current.current = { scope, state: emptyTree() };
  const requests = useRef(new Map<string, AbortController>());
  const [searchAttempt, setSearchAttempt] = useState(0);
  const update = useCallback((change: (state: WorkspaceFileTreeState) => WorkspaceFileTreeState) => {
    if (activeScope.current !== scope) return;
    current.current = { scope, state: change(current.current.state) };
    setRead(current.current);
  }, [scope]);
  const load = useCallback(async (path: string) => {
    if (!scope.authorized || activeScope.current !== scope || requests.current.has(path)) return;
    const controller = new AbortController();
    requests.current.set(path, controller);
    const version = selectionVersion.current;
    const isCurrent = () => !controller.signal.aborted && activeScope.current === scope
      && version === selectionVersion.current && requests.current.get(path) === controller;
    update(state => ({ ...state, directories: {
      ...state.directories, [path]: { ...state.directories[path], loading: true, error: null },
    } }));
    try {
      const nodes = await fetchWorkspaceTree(scope.runId, path, controller.signal);
      if (isCurrent()) update(state => ({ ...state, directories: {
        ...state.directories, [path]: { nodes, loading: false, error: null },
      } }));
    } catch (error) {
      if (isCurrent()) update(state => ({ ...state, directories: {
        ...state.directories, [path]: {
          ...state.directories[path], loading: false,
          error: error instanceof Error ? error.message : String(error),
        },
      } }));
    } finally {
      if (requests.current.get(path) === controller) requests.current.delete(path);
    }
  }, [scope, selectionVersion, update]);
  useEffect(() => {
    void load('.');
    return () => {
      for (const request of requests.current.values()) request.abort();
      requests.current.clear();
    };
  }, [load]);
  const toggle = useCallback((path: string) => {
    const opening = !current.current.state.expanded[path];
    update(state => ({ ...state, expanded: { ...state.expanded, [path]: opening } }));
    if (opening && current.current.state.directories[path]?.nodes === undefined) void load(path);
  }, [load, update]);
  const refresh = useCallback(async () => {
    const paths = ['.', ...Object.keys(current.current.state.expanded).filter(path => current.current.state.expanded[path])];
    for (const [path, request] of requests.current) {
      if (!paths.includes(path)) { request.abort(); requests.current.delete(path); }
    }
    // Collapsed directories reload on expansion; visible content stays mounted.
    update(state => ({ ...state, directories: Object.fromEntries(
      Object.entries(state.directories).filter(([path]) => paths.includes(path)),
    ) }));
    await Promise.all(paths.map(load));
  }, [load, update]);
  const setQuery = useCallback((query: string) => {
    update(state => ({ ...state, query, search: { ...emptySearch(), loading: Boolean(query.trim()) } }));
  }, [update]);
  const state = read.scope === scope ? read.state : current.current.state;
  useEffect(() => {
    const query = state.query.trim();
    if (!visible || !scope.authorized || !query) return;
    const controller = new AbortController();
    const version = selectionVersion.current;
    const isCurrent = () => !controller.signal.aborted && activeScope.current === scope
      && selectionVersion.current === version && current.current.state.query.trim() === query;
    update(value => ({ ...value, search: { ...value.search, loading: true, error: null } }));
    const timer = setTimeout(() => {
      void searchWorkspaceFiles(query, scope.runId, controller.signal).then(result => {
        if (isCurrent()) update(value => ({ ...value, search: { ...result, loading: false, error: null } }));
      }).catch(error => {
        if (isCurrent()) update(value => ({ ...value, search: {
          ...value.search, loading: false, error: error instanceof Error ? error.message : String(error),
        } }));
      });
    }, 300);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [scope, state.query, searchAttempt, selectionVersion, visible, update]);
  return { ...state, load, toggle, refresh, setQuery, retrySearch: () => setSearchAttempt(value => value + 1) };
}
