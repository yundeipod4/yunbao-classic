import { existsSync, readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

const source = (relativePath: string): string => readFileSync(
  new URL(relativePath, import.meta.url),
  'utf8',
);

describe('visible terminal retirement contract', () => {
  it('keeps the reachable workbench on one G2 conversation surface', () => {
    const app = source('../App.tsx');
    const header = source('../components/Header.tsx');
    const feed = source('../components/ChatFeed.tsx');

    for (const [path, text] of [
      ['App.tsx', app],
      ['Header.tsx', header],
      ['ChatFeed.tsx', feed],
    ] as const) {
      expect(text, path).not.toContain('workspaceViewMode');
      expect(text, path).not.toContain('WorkspaceViewMode');
      expect(text, path).not.toContain('TerminalOrchestraWorkspace');
      expect(text, path).not.toContain('workspace-view-terminal');
      expect(text, path).not.toContain('Terminal mode');
      expect(text, path).not.toContain('终端模式');
    }

    expect(header).not.toContain('onSetWorkspaceView');
    expect(feed).not.toContain('@xterm/');
    expect(feed).not.toContain('g2-terminal-stage');
    expect(feed).not.toContain('terminal-xterm-host');
  });

  it('does not ship xterm as a visible desktop dependency', () => {
    const packageJson = JSON.parse(source('../../package.json')) as {
      dependencies?: Record<string, string>;
    };

    expect(packageJson.dependencies).not.toHaveProperty('@xterm/xterm');
    expect(packageJson.dependencies).not.toHaveProperty('@xterm/addon-fit');
    expect(source('../../vite.config.ts')).not.toContain('/@xterm/');
  });

  it('removes the retired workspace owner and terminal-named presentation adapters', () => {
    for (const relativePath of [
      '../services/workspaceViewMode.ts',
      '../services/workspaceViewMode.test.ts',
      '../services/terminalOrchestraRuntime.ts',
      '../services/terminalOrchestraRuntime.test.ts',
      '../services/terminalOrchestraUtils.ts',
      '../services/terminalOrchestraUtils.test.ts',
      '../services/terminalSessionCommands.ts',
      '../services/terminalSessionCommands.test.ts',
      '../services/terminalDispatchAttachments.ts',
      '../services/terminalDispatchAttachments.test.ts',
      '../components/workspaceViewControls.ts',
    ]) {
      expect(existsSync(new URL(relativePath, import.meta.url)), relativePath).toBe(false);
    }

    for (const relativePath of [
      '../components/ChatFeed.tsx',
      '../components/ChatFeedWorkingIdentity.tsx',
      '../components/ChatMessageStructuredContent.tsx',
      '../components/chat/ActivityRun.tsx',
      '../components/toolRenderers/ToolStepRenderer.tsx',
      '../components/toolRenderers/ToolRendererPrimitives.tsx',
    ]) {
      const text = source(relativePath);
      expect(text, relativePath).not.toContain('onViewInTerminal');
      expect(text, relativePath).not.toContain('onViewToolStepInTerminal');
      expect(text, relativePath).not.toContain('TerminalOrchestraSnapshot');
    }

    const settings = source('../components/AdditionalCliAgents.tsx');
    const hint = source('../components/AgentNativeCapabilityHint.tsx');
    const projection = source('../components/chatFeedProjection.ts');
    const css = source('../index.css');
    const chatTokens = source('../styles/chatTokens.css');
    expect(settings).not.toContain('Terminal mode');
    expect(hint).not.toContain('Terminal mode');
    expect(projection).not.toContain('ChatFeedTerminalProjection');
    expect(projection).not.toMatch(/\n\s*terminal:\s*\{/u);
    expect(projection).toContain('commandActivity:');
    expect(css).not.toContain('.g2-terminal-');
    expect(css).not.toContain('.terminal-xterm-host');
    expect(css).not.toContain('.g2-orchestrator-');
    expect(css).not.toContain('.g2-handoff-links-');
    expect(chatTokens).not.toContain('.g2-terminal-');
    expect(chatTokens).not.toContain('.is-terminal');
    expect(chatTokens).not.toContain('--yunbao-g2-terminal-');
    expect(chatTokens).toContain('--yunbao-g2-command-output-bg:');

    const language = source('../components/LanguageContext.tsx');
    expect(language).not.toContain('Mention an agent to open a terminal');
    expect(language).not.toContain('Terminal console');
    expect(language).not.toContain('Opening terminal…');
    expect(language).not.toContain('Terminal pages');
    expect(language).not.toContain('Terminal logs');

    const dispatchRuntime = source('../services/commandDispatchUtils.ts');
    expect(dispatchRuntime).not.toContain('LaneGridLayout');
    expect(dispatchRuntime).not.toContain('LANES_PER_GRID_PAGE');
    expect(dispatchRuntime).not.toContain('computeLaneLayout');
    expect(dispatchRuntime).not.toContain('laneHeaderAgentName');

    const toolRegistry = source('../components/toolRenderers/toolRegistry.ts');
    const blockRoute = source('../components/chat/canonicalBlockRoute.ts');
    const directOpenType = toolRegistry.slice(
      toolRegistry.indexOf('export type ToolDirectOpenTarget'),
      toolRegistry.indexOf('export type ToolGlyph'),
    );
    expect(directOpenType).not.toContain("| 'terminal'");
    expect(directOpenType).toContain("| 'output'");
    expect(blockRoute).not.toContain("'work-panel', 'terminal'");
    expect(blockRoute).toContain("'work-panel', 'output'");
  });

  it('retains Shell and PTY as runtime capabilities projected into G2 work surfaces', () => {
    const runtimePort = source('../services/yunbaoRuntimePort.ts');
    const runtimeDriver = source('../services/clutchYunbaoRuntimePort.ts');
    const runtimeCommands = source('../services/yunbaoRuntimeCommands.ts');
    const toolRegistry = source('../components/toolRenderers/toolRegistry.ts');
    const dock = source('../components/chat/ChatDock.tsx');

    expect(runtimePort).toContain('interactiveTerminal');
    expect(runtimePort).toContain('closeAllPtySessions');
    expect(runtimeDriver).toContain('closeAllPtySessions');
    expect(runtimeCommands).toContain('detachInteractiveTerminal');
    expect(runtimeCommands).toContain('moveForegroundCommandToBackground');
    expect(toolRegistry).toContain("if (name === 'bash') return 'bash';");
    expect(dock).toContain('projection.jobs');
  });

  it('preserves legacy command records at the Runtime restore boundary without reviving terminal UI', () => {
    const sharedState = source('../../../../packages/shared-types/index.ts');
    const neutralSnapshot = source('../../../../packages/shared-types/src/yunbaoRunSnapshot.ts');
    const decoder = source('../services/clutchRuntimeDecoder.ts');
    const reducer = source('../services/yunbaoRunSnapshotReducer.ts');
    const projection = source('../components/chatFeedProjection.ts');
    const feed = source('../components/ChatFeed.tsx');
    const rightPanel = source('../components/RightPanel.tsx');

    expect(sharedState).toContain('legacy_shell_history?: Array<Record<string, unknown>>');
    expect(neutralSnapshot).toContain('legacyCommandHistory: ReadonlyArray');
    expect(decoder).toContain('legacyCommandHistory: state.legacy_shell_history ?? []');
    expect(reducer).toContain('legacyCommandHistory: decoded.legacyCommandHistory');
    for (const [path, text] of [
      ['chatFeedProjection.ts', projection],
      ['ChatFeed.tsx', feed],
      ['RightPanel.tsx', rightPanel],
    ] as const) {
      expect(text, path).not.toContain('legacyCommandHistory');
      expect(text, path).not.toContain('legacy_shell_history');
    }
  });
});
