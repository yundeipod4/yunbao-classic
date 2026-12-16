import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const renderer = readFileSync(new URL('./ToolStepRenderer.tsx', import.meta.url), 'utf8');
const registry = readFileSync(new URL('./toolRegistry.ts', import.meta.url), 'utf8');
const swarmProjection = readFileSync(new URL('./toolSwarmProjection.ts', import.meta.url), 'utf8');
const canonicalRoute = readFileSync(new URL('../chat/canonicalBlockRoute.ts', import.meta.url), 'utf8');

describe('fixed G2 concrete tool renderer ownership', () => {
  it('keeps the one fixed-G2 ToolDisclosure owner and removes the invented ToolRow shell', () => {
    expect(existsSync(new URL('./ToolLine.tsx', import.meta.url))).toBe(true);
    expect(existsSync(new URL('./ToolRow.tsx', import.meta.url))).toBe(false);
    expect(existsSync(new URL('./ToolRendererPrimitives.tsx', import.meta.url))).toBe(true);
    expect(existsSync(new URL('./ToolDisclosure.tsx', import.meta.url))).toBe(false);
    expect(renderer).not.toContain("from './ToolRow'");
    expect(renderer).not.toContain('<ToolRow');
  });

  it.each(['EditTool', 'AgentTool', 'SwarmTool', 'GenericTool'])('%s has one concrete owner', (name) => {
    expect(existsSync(new URL(`./${name}.tsx`, import.meta.url))).toBe(true);
    expect(renderer).toContain(`import { ${name} } from './${name}';`);
    expect(renderer).toContain(`<${name}`);
  });

  it('does not retain inline edit, agent, swarm or generic bodies in the router', () => {
    expect(renderer).not.toContain('<InlineFileDiffCard');
    expect(renderer).not.toContain('data-testid="agent-tool-detail"');
    expect(renderer).not.toContain('<ToolOutput');
  });

  it('keeps raw AgentSwarm arguments inside the registry translation owner', () => {
    expect(swarmProjection).not.toContain('step.arguments');
    // The shared status union is allowed; the raw step/arguments are not.
    expect(swarmProjection).not.toMatch(/\bToolStep\b/);
  });

  it('keeps shell, receipt, direct-open, and one-shot auto-open policy in the registry', () => {
    expect(registry).toContain('questionReceiptForToolStep(step)');
    expect(registry).toContain('directOpen: toolDirectOpenForStep(');
    expect(registry).toContain('autoOpen: expandable && (');
    expect(renderer).not.toContain('questionReceiptForToolStep');
    expect(renderer).not.toContain("metadata.family === 'edit' || metadata.family === 'diff'");
    expect(renderer).not.toMatch(/data-tool-shell="(?:line|standalone)"/u);
    expect(canonicalRoute).not.toContain('function toolDirectOpenTarget');
    expect(canonicalRoute).toContain('const metadata = toolRegistryEntryForStep(block.payload);');
    expect(canonicalRoute).toContain('metadata.directOpen');
  });
});
