import { describe, expect, it } from 'vitest';

import type { DiffSummary, ToolStep, YunbaoOrderedBlock } from '../../types';
import {
  projectToolDetails,
  toolDiffDetailId,
  toolDiffTargetForProjection,
} from './toolDiffDetail';

function projection(
  toolDetailSteps: ToolStep[],
  blocks: YunbaoOrderedBlock[] = [],
): Parameters<typeof toolDiffTargetForProjection>[0] {
  return projectToolDetails([...blocks, ...toolDetailSteps.map(step => ({
    ...diffBlock('message', { title: '', files: [] }), kind: 'tool' as const, payload: step,
  }))]);
}

function diffBlock(
  messageId: string,
  summary: DiffSummary,
): Extract<YunbaoOrderedBlock, { kind: 'diff' }> {
  return {
    runId: 'run-diff',
    turnId: 'turn-diff',
    messageId,
    blockId: `block:${messageId}:diff`,
    seq: 0,
    ordinal: 0,
    kind: 'diff',
    lifecycle: 'sealed',
    payload: summary,
    source: 'canonical',
  };
}

describe('fixed G2 tool diff detail projection', () => {
  it('resolves one Edit tool by id from the canonical feed projection', () => {
    const step: ToolStep = {
      id: 'edit-1',
      kind: 'edit',
      tool: 'Edit',
      status: 'completed',
      title: 'Edit old owner',
      arguments: { path: 'src/App.tsx' },
      fileDiff: {
        path: 'src/App.tsx',
        status: 'M',
        diffs: [
          { lineNum: 4, type: 'deletion', text: 'const owner = "old";' },
          { lineNum: 4, type: 'addition', text: 'const owner = "g2";' },
        ],
      },
      detail: '{"path":"src/App.tsx"}\n\n── result ──\nUpdated src/App.tsx',
    };

    expect(toolDiffTargetForProjection(projection([step]), toolDiffDetailId('turn-diff', 'tool', step.id))).toEqual({
      kind: 'edit',
      id: toolDiffDetailId('turn-diff', 'tool', step.id),
      title: 'Edit',
      path: 'src/App.tsx',
      lines: [
        { type: 'del', text: 'const owner = "old";', oldNo: 4 },
        { type: 'add', text: 'const owner = "g2";', newNo: 4 },
      ],
      output: ['Updated src/App.tsx'],
    });
  });

  it('projects tool and canonical Diff blocks into one G2 detail target', () => {
    const summary = {
      title: 'Changed files',
      summary: 'Two owners converged',
      files: [
        {
          path: 'src/App.tsx',
          status: 'M' as const,
          patch: '@@ -1,1 +1,1 @@\n-old\n+new',
        },
        { path: 'src/new.ts', status: 'A' as const, summary: 'New owner' },
      ],
    };
    const step = {
      id: 'diff-tool',
      kind: 'other',
      tool: 'submit_diff_summary',
      status: 'completed',
      title: 'Diff',
      diffSummary: summary,
    } as ToolStep;

    expect(toolDiffTargetForProjection(projection([step]), toolDiffDetailId('turn-diff', 'tool', step.id))).toEqual({
      kind: 'summary',
      id: toolDiffDetailId('turn-diff', 'tool', step.id),
      title: 'Changed files',
      summary: 'Two owners converged',
      files: [
        {
          path: 'src/App.tsx',
          status: 'M',
          summary: undefined,
          lines: [
            { type: 'hunk', text: '@@ -1,1 +1,1 @@' },
            { type: 'del', text: 'old', oldNo: 1 },
            { type: 'add', text: 'new', newNo: 1 },
          ],
        },
        {
          path: 'src/new.ts',
          status: 'A',
          summary: 'New owner',
          lines: null,
        },
      ],
    });

    const block = diffBlock('canonical-diff-message', summary);
    expect(toolDiffTargetForProjection(projection([], [block]), toolDiffDetailId(block.turnId, 'diff', block.messageId)))
      .toMatchObject({ kind: 'summary', id: toolDiffDetailId(block.turnId, 'diff', block.messageId), title: 'Changed files' });
  });

  it('keeps message summaries and calls distinct while a running call settles in place', () => {
    const summary = diffBlock('shared', { title: 'Summary', files: [{ path: 'A', status: 'M' }] });
    const step: ToolStep = { id: 'shared', tool: 'Edit', kind: 'edit', title: 'Edit', status: 'running',
      arguments: { path: 'B', old_string: 'before', new_string: 'after' } };
    const call = { ...summary, kind: 'tool' as const, payload: step };
    const done = { ...call, payload: { ...step, status: 'completed' as const } };
    const { toolDiffDetailById, toolDetailSteps } = projectToolDetails([call, summary, done]);
    expect(toolDetailSteps).toEqual([done.payload]);
    expect(toolDiffDetailById[toolDiffDetailId(summary.turnId, 'diff', 'shared')]).toMatchObject({ kind: 'summary', title: 'Summary' });
    expect(toolDiffDetailById[toolDiffDetailId(call.turnId, 'tool', 'shared')]).toMatchObject({
      kind: 'edit', path: 'B', input: { before: 'before', after: 'after' },
    });
  });

  it('defers argument diff computation until the panel opens', () => {
    const step: ToolStep = {
      id: 'edit-args',
      kind: 'edit',
      tool: 'Edit',
      status: 'completed',
      title: 'Edit',
      arguments: {
        path: 'src/message.ts',
        old_string: 'one\ntwo\n',
        new_string: 'one\nthree\n',
      },
    };
    expect(toolDiffTargetForProjection(projection([step]), toolDiffDetailId('turn-diff', 'tool', step.id))).toMatchObject({
      lines: null, input: { before: 'one\ntwo\n', after: 'one\nthree\n' },
    });
    for (const status of ['running', 'failed'] as const) {
      expect(toolDiffTargetForProjection(projection([{...step, status}]), toolDiffDetailId('turn-diff', 'tool', step.id)))
        .not.toHaveProperty('input', expect.anything());
    }
    expect(toolDiffTargetForProjection(projection([{ ...step,
      arguments: { ...step.arguments, replace_all: true },
    }]), toolDiffDetailId('turn-diff', 'tool', step.id))).not.toHaveProperty('input', expect.anything());
  });

  it('shows failure output instead of the attempted diff', () => {
    const failed: ToolStep = {
      id: 'edit-failed',
      kind: 'edit',
      tool: 'Edit',
      status: 'failed',
      title: 'Edit',
      arguments: {
        path: 'src/App.tsx',
        old_string: 'old',
        new_string: 'new',
      },
      detail: '{"path":"src/App.tsx"}\n\n── error ──\nPermission denied\nNo file changed',
    };

    expect(toolDiffTargetForProjection(projection([failed]), toolDiffDetailId('turn-diff', 'tool', failed.id))).toMatchObject({
      lines: null,
      output: ['Permission denied', 'No file changed'],
    });
  });

  it('does not synthesize a misleading all-additions diff for Write', () => {
    const write: ToolStep = {
      id: 'write-1',
      kind: 'edit',
      tool: 'Write',
      status: 'completed',
      title: 'Write',
      arguments: { path: 'docs/result.md', content: 'new content' },
      detail: '{"path":"docs/result.md"}\n\n── result ──\nWrote docs/result.md',
    };

    expect(toolDiffTargetForProjection(projection([write]), toolDiffDetailId('turn-diff', 'tool', write.id))).toMatchObject({
      title: 'Write',
      path: 'docs/result.md',
      lines: null,
      output: ['Wrote docs/result.md'],
    });
  });

  it('rejects missing and non-edit tool ids', () => {
    const read: ToolStep = {
      id: 'read-1',
      kind: 'read',
      tool: 'Read',
      status: 'completed',
      title: 'Read',
    };

    expect(toolDiffTargetForProjection(projection([read]), toolDiffDetailId('turn-diff', 'tool', read.id))).toBeNull();
    expect(toolDiffTargetForProjection(projection([]), 'missing')).toBeNull();
    expect(toolDiffTargetForProjection(projection([]), null)).toBeNull();
  });
});
