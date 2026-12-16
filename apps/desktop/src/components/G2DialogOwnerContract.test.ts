import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

const migratedOwners = [
  './ChatFeed.tsx',
  './AgentManager.tsx',
  './ContinuationPicker.tsx',
  './HandoffCard.tsx',
  './WorkflowOrchestration.tsx',
  './ModelsManager.tsx',
  './YunbaoFeaturePanel.tsx',
] as const;

describe('reachable dialog ownership', () => {
  it('routes every feature dialog through the fixed G2 Dialog primitive', () => {
    for (const relativePath of migratedOwners) {
      const source = readFileSync(new URL(relativePath, import.meta.url), 'utf8');
      expect(source, relativePath).toContain("/ui/Dialog'");
      expect(source, relativePath).toContain('<Dialog');
      expect(source, relativePath).not.toContain('yunbao-dialog-surface');
      expect(source, relativePath).not.toContain('<FullscreenModalOverlay');
    }
  });

  it('also removes caller-built dialog frames from App and the feature surface', () => {
    const app = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');
    const feature = readFileSync(new URL('./YunbaoFeaturePanel.tsx', import.meta.url), 'utf8');

    expect(app).toContain("/ui/Dialog'");
    expect(feature).toContain("./ui/Dialog'");
    for (const [name, source] of [['App', app], ['YunbaoFeaturePanel', feature]] as const) {
      expect(source, name).not.toContain('yunbao-dialog-surface');
      expect(source, name).not.toContain('<FullscreenModalOverlay');
    }
  });
});
