import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

const cardSource = readFileSync(new URL('./HandoffCard.tsx', import.meta.url), 'utf8');
const treeSource = readFileSync(new URL('./HandoffDetailPanel.tsx', import.meta.url), 'utf8');

describe('handoff presentation contract', () => {
  it('uses the shared dialog and right-detail families with one icon owner', () => {
    for (const source of [cardSource, treeSource]) {
      expect(source).toContain('data-surface-contract="handoff"');
      expect(source).not.toContain('LegacyIcon');
      expect(source).not.toMatch(/text-\[(11|12|12\.5|13|14|15|16)px\]/u);
    }
    expect(cardSource).toContain('<Dialog');
    expect(treeSource).toContain('YunbaoIcon');
    expect(cardSource).not.toContain('<FullscreenModalOverlay');
    expect(treeSource).toContain('g2-handoff-detail-panel');
    expect(treeSource).toContain('data-handoff-surface="right-detail"');
    expect(treeSource).not.toContain('createPortal');
    expect(treeSource).toContain('<PanelHeader');
    expect(treeSource).toContain('<G2StatusDot');
  });

  it('removes the independent blue/slate/white presentation without changing modes', () => {
    const presentation = `${cardSource}\n${treeSource}`;
    expect(presentation).not.toMatch(/yunbao-blue-|text-slate-|bg-slate-|bg-white|hover:bg-white/u);
    expect(cardSource).toContain("'new_window'");
    expect(cardSource).toContain("'compact'");
    expect(treeSource).toContain('projectHandoffDetail');
    expect(treeSource).toContain('onFreeze(selected.runId');
    expect(treeSource).toContain('onDetach(selected.runId)');
    expect(treeSource).toContain('onDelete(selected.runId)');
    expect(treeSource).not.toContain('selected.run_id');
    expect(treeSource).not.toContain('selected.handoff_summary');
  });

  it('uses the shared heading, body, control, code and meta roles', () => {
    const presentation = `${cardSource}\n${treeSource}`;
    for (const role of ['heading', 'body', 'control', 'meta']) {
      expect(presentation).toContain(`data-text-role="${role}"`);
    }
  });
});
