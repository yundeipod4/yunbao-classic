import { useCallback, useEffect, useRef, useState } from 'react';

import {
  fetchWorkspaceChanges,
  fetchWorkspaceDiff,
  type WorkspaceChange,
  type WorkspaceGitInfo,
} from '../../services/workspaceApi';
import { parseUnifiedDiffLines, type ToolDiffLine } from './toolDiffDetail';

export type RepositoryDiffState = {
  changes: WorkspaceChange[];
  gitInfo: WorkspaceGitInfo | null;
  mode: 'list' | 'detail';
  selectedPath: string | null;
  lines: ToolDiffLine[];
  loading: boolean;
  error: string | null;
};

const EMPTY_REPOSITORY_DIFF_STATE: RepositoryDiffState = {
  changes: [],
  gitInfo: null,
  mode: 'list',
  selectedPath: null,
  lines: [],
  loading: false,
  error: null,
};

/** App-level G2 detail state; request sequencing blocks late cross-session payloads. */
export function useRepositoryDiffController(runId: string) {
  const [state, setState] = useState<RepositoryDiffState>(EMPTY_REPOSITORY_DIFF_STATE);
  const requestSequenceRef = useRef(0);

  const reset = useCallback(() => {
    requestSequenceRef.current += 1;
    setState(EMPTY_REPOSITORY_DIFF_STATE);
  }, []);

  useEffect(() => reset(), [reset, runId]);

  const loadList = useCallback(async () => {
    const requestSequence = ++requestSequenceRef.current;
    setState((current) => ({
      ...current,
      mode: 'list',
      selectedPath: null,
      lines: [],
      loading: true,
      error: null,
    }));
    try {
      const result = await fetchWorkspaceChanges(runId);
      if (requestSequenceRef.current !== requestSequence) return;
      setState({
        changes: result.changes,
        gitInfo: result.git_info,
        mode: 'list',
        selectedPath: null,
        lines: [],
        loading: false,
        error: null,
      });
    } catch (error) {
      if (requestSequenceRef.current !== requestSequence) return;
      setState((current) => ({
        ...current,
        loading: false,
        error: error instanceof Error ? error.message : String(error),
      }));
    }
  }, [runId]);

  const openPath = useCallback(async (path: string) => {
    const requestSequence = ++requestSequenceRef.current;
    setState((current) => ({
      ...current,
      mode: 'detail',
      selectedPath: path,
      lines: [],
      loading: true,
      error: null,
    }));
    try {
      const result = await fetchWorkspaceDiff(path, runId);
      if (requestSequenceRef.current !== requestSequence) return;
      setState((current) => ({
        ...current,
        mode: 'detail',
        selectedPath: result.path,
        lines: parseUnifiedDiffLines(result.diff),
        loading: false,
        error: null,
      }));
    } catch (error) {
      if (requestSequenceRef.current !== requestSequence) return;
      setState((current) => ({
        ...current,
        loading: false,
        error: error instanceof Error ? error.message : String(error),
      }));
    }
  }, [runId]);

  const back = useCallback(() => {
    requestSequenceRef.current += 1;
    setState((current) => ({
      ...current,
      mode: 'list',
      selectedPath: null,
      lines: [],
      loading: false,
      error: null,
    }));
  }, []);

  return { state, loadList, openPath, back, reset };
}
