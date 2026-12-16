import type { DiffFileEntry, DiffSummary, ToolStep, YunbaoOrderedBlock } from '../../types';
import { isSemanticToolStep } from './canonicalBlockRoute';
import { parseToolStepDetail } from '../../services/toolSemantics';
import { isBinaryWorkspacePath } from '../../services/workspacePathLinks';
import {
  toolMetadataForStep,
  type ToolStepMetadata,
} from '../toolRenderers/toolRegistry';

export type ToolDiffLine = {
  type: 'add' | 'del' | 'context' | 'hunk';
  text: string;
  oldNo?: number;
  newNo?: number;
};

export type EditToolDiffDetailTarget = {
  kind: 'edit';
  id: string;
  title: string;
  path?: string;
  lines: ToolDiffLine[] | null;
  input?: { before: string; after: string };
  output: string[];
};

export type DiffSummaryDetailFile = {
  path: string;
  status: DiffFileEntry['status'];
  summary?: string;
  lines: ToolDiffLine[] | null;
};

export type DiffSummaryDetailTarget = {
  kind: 'summary';
  id: string;
  title: string;
  summary?: string;
  files: DiffSummaryDetailFile[];
};

export type ToolDiffDetailTarget = EditToolDiffDetailTarget | DiffSummaryDetailTarget;

type ToolDiffProjection = {
  toolDiffDetailById: Readonly<Record<string, ToolDiffDetailTarget>>;
};
/** Only the selected detail panel computes a replacement-fragment diff. */
function editDiffInput(step: ToolStep, metadata: ToolStepMetadata): { before: string; after: string } | undefined {
  if (step.status !== 'completed' || metadata.canonicalName !== 'edit'
    || metadata.arguments.replace_all === true) return;
  const before = metadata.arguments.old_string, after = metadata.arguments.new_string;
  if (typeof before === 'string' && typeof after === 'string') return { before, after };
}

/** Fixed-G2 unified-diff parser for patches already supplied by the backend. */
export function parseUnifiedDiffLines(diff: string): ToolDiffLine[] {
  const lines: ToolDiffLine[] = [];
  let oldNo = 0;
  let newNo = 0;
  let inHunk = false;
  for (const raw of diff.split('\n')) {
    if (raw.startsWith('diff --git')) {
      inHunk = false;
      continue;
    }
    if (raw.startsWith('@@')) {
      const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
      if (match) {
        oldNo = Number.parseInt(match[1]!, 10);
        newNo = Number.parseInt(match[2]!, 10);
      }
      inHunk = true;
      lines.push({ type: 'hunk', text: raw });
      continue;
    }
    if (!inHunk || raw.startsWith('\\')) continue;
    const marker = raw.charAt(0);
    const text = raw.slice(1);
    if (marker === '+') {
      lines.push({ type: 'add', text, newNo });
      newNo += 1;
    } else if (marker === '-') {
      lines.push({ type: 'del', text, oldNo });
      oldNo += 1;
    } else if (marker === ' ') {
      lines.push({ type: 'context', text, oldNo, newNo });
      oldNo += 1;
      newNo += 1;
    }
  }
  return lines;
}

function backendDiffLines(file: DiffFileEntry): ToolDiffLine[] | null {
  if (file.patch?.trim()) return parseUnifiedDiffLines(file.patch);
  if (!file.diffs?.length) return null;
  return file.diffs.map((line) => {
    if (line.type === 'addition') {
      return { type: 'add', text: line.text, newNo: line.lineNum };
    }
    if (line.type === 'deletion') {
      return { type: 'del', text: line.text, oldNo: line.lineNum };
    }
    return {
      type: 'context',
      text: line.text,
      oldNo: line.lineNum,
      newNo: line.lineNum,
    };
  });
}

/** One translation from backend DiffSummary payloads into the fixed-G2 two-gutter model. */
export function diffSummaryFileLines(file: DiffFileEntry): ToolDiffLine[] | null {
  if (isBinaryWorkspacePath(file.path)) return null;
  return backendDiffLines(file);
}

export function diffSummaryTarget(
  id: string,
  summary: DiffSummary,
): DiffSummaryDetailTarget {
  return {
    kind: 'summary',
    id,
    title: summary.title,
    summary: summary.summary,
    files: summary.files.map((file) => ({
      path: file.path,
      status: file.status,
      summary: file.summary,
      lines: diffSummaryFileLines(file),
    })),
  };
}

function toolOutput(step: ToolStep): string[] {
  const body = parseToolStepDetail(step.detail).body;
  return body ? body.split(/\r?\n/u) : [];
}

function toolPath(step: ToolStep, metadata: ToolStepMetadata): string | undefined {
  return step.fileDiff?.path
    ?? metadata.fileTarget?.path
    ?? metadata.artifact?.path
    ?? undefined;
}

function toolDiffTargetForStep(id: string, step: ToolStep): ToolDiffDetailTarget | null {
  if (step.diffSummary) return diffSummaryTarget(id, step.diffSummary);
  const metadata = toolMetadataForStep(step);
  if (metadata.family !== 'edit') return null;
  const parsed = parseToolStepDetail(step.detail);
  const failed = step.status === 'failed' || parsed.isError;
  const lines = failed
    ? null
    : step.fileDiff
      ? backendDiffLines(step.fileDiff)
      : null;
  return {
    kind: 'edit',
    id,
    title: metadata.labelKey,
    path: toolPath(step, metadata),
    lines,
    ...(!failed && !step.fileDiff ? { input: editDiffInput(step, metadata) } : {}),
    output: toolOutput(step),
  };
}

export function toolDiffDetailId(turnId: string, kind: 'tool' | 'diff', id: string): string {
  return JSON.stringify([turnId, kind, id]);
}

/** Retain invocation ownership when an imported or resumed turn reuses a provider ID. */
export function projectToolDetails(blocks: readonly YunbaoOrderedBlock[]): {
  toolDetailSteps: ToolStep[];
  toolDiffDetailById: Readonly<Record<string, ToolDiffDetailTarget>>;
} {
  const steps = new Map<string, ToolStep>();
  const details: Record<string, ToolDiffDetailTarget> = {};
  for (const block of blocks) {
    if (block.kind === 'diff') {
      const id = toolDiffDetailId(block.turnId, 'diff', block.messageId);
      details[id] = diffSummaryTarget(id, block.payload);
    } else if (block.kind === 'tool' && isSemanticToolStep(block.payload)) {
      steps.set(toolDiffDetailId(block.turnId, 'tool', block.payload.id), block.payload);
    }
  }
  for (const [id, step] of steps) {
    const target = toolDiffTargetForStep(id, step);
    if (target) details[id] = target;
  }
  return { toolDetailSteps: [...steps.values()], toolDiffDetailById: details };
}

/** Resolve selection only from the precomputed fixed-G2 detail index. */
export function toolDiffTargetForProjection(
  projection: ToolDiffProjection,
  toolId: string | null | undefined,
): ToolDiffDetailTarget | null {
  if (!toolId) return null;
  return projection.toolDiffDetailById[toolId] ?? null;
}
