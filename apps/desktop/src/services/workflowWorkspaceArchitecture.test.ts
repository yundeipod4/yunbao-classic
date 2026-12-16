import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const sourceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function source(relativePath: string): string {
  return readFileSync(path.join(sourceRoot, relativePath), 'utf8');
}

describe('workflow workspace architecture', () => {
  it('opens workflows as a first-class main workspace instead of a Settings page', () => {
    const app = source('App.tsx');
    const settings = source('components/SystemPreferencesModal.tsx');

    expect(app).toContain("import('./components/WorkflowOrchestration')");
    expect(app).toContain("currentView === 'workflows'");
    expect(app).toContain('data-testid="workflow-workspace"');
    expect(settings).not.toContain("'workflows'");
    expect(settings).not.toContain('WorkflowOrchestration');
  });

  it('keeps a collapsible compact workflow list and a non-blocking node inspector', () => {
    const workflow = source('components/WorkflowOrchestration.tsx');
    const css = source('index.css');

    expect(workflow).toContain('data-testid="workflow-list-collapse"');
    expect(workflow).toContain('className={`g2-workflow-list');
    expect(workflow).not.toContain('w-[220px]');
    expect(css).toMatch(/\.g2-workflow-list\s*\{[^}]*width:\s*220px/s);
    expect(workflow).toContain('data-testid="workflow-node-inspector"');
    expect(workflow).not.toMatch(/\{editingNodeId && \(\s*<FullscreenModalOverlay>/);
  });

  it('renders the upstream approval/check branch controls on the canvas', () => {
    const workflow = source('components/WorkflowOrchestration.tsx');

    expect(workflow).toContain('validWhenValues');
    expect(workflow).toContain("'human_gate'");
    expect(workflow).toContain("'check'");
    expect(workflow).toContain('edgeWhen');
    expect(workflow).toContain('sourceHandle');
  });

  it('keeps the terminal node visible and uses workspace-scale zoom instead of modal-scale zoom', () => {
    const workflow = source('components/WorkflowOrchestration.tsx');

    expect(workflow).toContain("nodeType: 'end'");
    expect(workflow).toMatch(/FLOW_FIT_VIEW_OPTIONS = \{[^}]*maxZoom: 1,/u);
    expect(workflow).toContain("nodeType === 'agent_task'");
  });
});
