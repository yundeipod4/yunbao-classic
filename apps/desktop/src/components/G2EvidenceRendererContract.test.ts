import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

const diffSource = readFileSync(new URL('./DiffSummaryCardView.tsx', import.meta.url), 'utf8');
const diffPanelSource = readFileSync(new URL('./chat/DiffSummaryDetailPanel.tsx', import.meta.url), 'utf8');
const verificationSource = readFileSync(new URL('./VerificationReportCardView.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8');

const localUtility = /\[font-size:|space-y-|rounded-|text-on-surface|bg-surface|border-outline|\bpx-|\bpy-|\bpt-|\bpb-|\bmt-|\bmb-|max-w-\[/u;

describe('fixed G2 Diff and verification evidence renderers', () => {
  it('keeps Diff on the fixed G2 ToolDisclosure, DiffView and shared two-gutter renderer', () => {
    expect(diffSource).toContain('<ToolLine');
    expect(diffSource).not.toContain('<ToolRow');
    expect(diffSource).not.toMatch(/InlineFileDiffCard|DiffHunk|g2-inline-diff|g2-diff-line/u);
    expect(diffPanelSource).toContain('className="changes-pane"');
    expect(diffPanelSource).toContain('<DiffLines');
    expect(diffSource).not.toMatch(localUtility);
    expect(css).toMatch(/\.diff-lines\s*\{[^}]*min-width:\s*100%/su);
    expect(css).not.toMatch(/\.g2-(?:inline-)?diff-(?:line|card|row|title)/u);
  });

  it('keeps verification typography and actions in one semantic renderer', () => {
    for (const className of [
      'g2-verification-steps',
      'g2-verification-step',
      'g2-verification-step-detail',
      'g2-verification-next',
      'g2-verification-actions',
      'g2-verification-file-action',
    ]) {
      expect(verificationSource).toContain(className);
    }
    expect(verificationSource).not.toMatch(localUtility);
    expect(css).toMatch(/\.g2-verification-step\s*\{[^}]*font:\s*var\(--yunbao-g2-weight-regular\) var\(--chat-text-body\)\/1\.5 var\(--yunbao-font-ui\)/su);
  });
});
