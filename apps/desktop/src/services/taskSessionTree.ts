import type { SessionRecord } from './runApi';
import { taskConversationSessions } from './conversationScope';

export type TaskSessionNode = {
  session: SessionRecord;
  depth: number;
  parentRunId: string | null;
  relation: 'root' | 'handoff' | 'branch';
};

export function sessionParentRunId(session: SessionRecord): string | null {
  return session.handoff_from || session.branch_of || null;
}

export function taskRootRunId(sessions: SessionRecord[], runId: string): string {
  const taskSessions = taskConversationSessions(sessions);
  const byId = new Map(taskSessions.map((session) => [session.run_id, session]));
  let current = runId;
  const seen = new Set<string>();
  while (current && !seen.has(current)) {
    seen.add(current);
    const session = byId.get(current);
    if (!session) break;
    const parent = sessionParentRunId(session);
    if (parent) {
      current = parent;
      continue;
    }
    if (session.chain_id && session.chain_id !== current && byId.has(session.chain_id)) {
      current = session.chain_id;
      continue;
    }
    break;
  }
  return current || runId;
}

export function taskSessionsForRun(
  sessions: SessionRecord[],
  runId: string,
): SessionRecord[] {
  const taskSessions = taskConversationSessions(sessions);
  const rootId = taskRootRunId(taskSessions, runId);
  if (!taskSessions.some((session) => session.run_id === rootId)) return [];
  const included = new Set<string>([rootId]);
  let changed = true;
  while (changed) {
    changed = false;
    taskSessions.forEach((session) => {
      if (included.has(session.run_id)) return;
      const parent = sessionParentRunId(session);
      if ((parent && included.has(parent)) || (!parent && session.chain_id === rootId)) {
        included.add(session.run_id);
        changed = true;
      }
    });
  }
  return taskSessions
    .filter((session) => included.has(session.run_id))
    .sort((a, b) => {
      const segmentDelta = (a.segment || 1) - (b.segment || 1);
      if (segmentDelta !== 0) return segmentDelta;
      return Date.parse(a.started_at || '') - Date.parse(b.started_at || '');
    });
}

export function flattenTaskSessionTree(sessions: SessionRecord[]): TaskSessionNode[] {
  const taskSessions = taskConversationSessions(sessions);
  if (taskSessions.length === 0) return [];
  const ids = new Set(taskSessions.map((session) => session.run_id));
  const roots = taskSessions.filter((session) => {
    const parent = sessionParentRunId(session);
    return !parent || !ids.has(parent);
  });
  const children = new Map<string, SessionRecord[]>();
  taskSessions.forEach((session) => {
    const parent = sessionParentRunId(session);
    if (!parent || !ids.has(parent)) return;
    children.set(parent, [...(children.get(parent) ?? []), session]);
  });
  children.forEach((items) =>
    items.sort((a, b) => (a.segment || 1) - (b.segment || 1)),
  );

  const output: TaskSessionNode[] = [];
  const visit = (session: SessionRecord, depth: number) => {
    const parentRunId = sessionParentRunId(session);
    output.push({
      session,
      depth,
      parentRunId,
      relation: !parentRunId ? 'root' : session.branch_of ? 'branch' : 'handoff',
    });
    (children.get(session.run_id) ?? []).forEach((child) => visit(child, depth + 1));
  };
  roots.forEach((root) => visit(root, 0));
  return output;
}

export function descendantRunIds(sessions: SessionRecord[], runId: string): string[] {
  const nodes = flattenTaskSessionTree(sessions);
  const parentById = new Map(nodes.map((node) => [node.session.run_id, node.parentRunId]));
  return nodes
    .filter((node) => {
      let parent = node.session.run_id;
      const seen = new Set<string>();
      while (parent && !seen.has(parent)) {
        if (parent === runId) return true;
        seen.add(parent);
        parent = parentById.get(parent) ?? '';
      }
      return false;
    })
    .map((node) => node.session.run_id);
}
