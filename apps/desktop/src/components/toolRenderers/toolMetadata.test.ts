import { describe, expect, it } from 'vitest';
import type { ToolStep } from '../../types';
import { toolMetadataForStep } from './toolRegistry';

const step = (overrides: Partial<ToolStep>): ToolStep => ({
  id: 'tool-1',
  kind: 'other',
  tool: 'tool',
  status: 'completed',
  title: 'tool',
  ...overrides,
});

describe('toolMetadataForStep', () => {
  it.each([
    [{ query: 'hit' }, '', false],
    [{}, '', true],
    [{ query: 'argument '.repeat(20) }, '', true],
    [{ query: 'hit' }, 'done', true],
  ])('derives Generic expansion from full parameters and output: %j', (args, output, expandable) => {
    expect(toolMetadataForStep(step({
      tool: 'UnknownTool',
      arguments: args,
      detail: JSON.stringify(args) + '\n── result ──\n' + output,
    })).expandable).toBe(expandable);
  });

  it('summarizes Read with its path, line range and output line count', () => {
    expect(toolMetadataForStep(step({
      kind: 'read',
      tool: 'Read',
      arguments: { path: 'src/App.tsx', offset: 12, limit: 8 },
      detail: '{}\n\n── result ──\nline one\nline two\nline three',
    }))).toMatchObject({
      canonicalName: 'read',
      route: 'read',
      labelKey: 'Read',
      glyph: 'file-text',
      summary: 'src/App.tsx:12-20',
      chip: { kind: 'lines', count: 3 },
      fileTarget: { path: 'src/App.tsx', line: 12 },
      read: { path: 'src/App.tsx', start: 12, end: 20 },
    });
  });

  it('keeps the Bash command as the shell-row summary', () => {
    expect(toolMetadataForStep(step({
      kind: 'execute',
      tool: 'run_terminal_cmd',
      arguments: { command: 'pnpm --dir apps/desktop test' },
    }))).toMatchObject({
      canonicalName: 'bash',
      route: 'bash',
      labelKey: 'Run',
      glyph: 'terminal',
      summary: 'pnpm --dir apps/desktop test',
      bash: { command: 'pnpm --dir apps/desktop test' },
    });
  });

  it('recovers a legacy shell row from command-shaped detail when the tool name is absent', () => {
    expect(toolMetadataForStep(step({
      tool: undefined,
      title: '正在执行工具操作',
      detail: '{"command":"pnpm test"}',
      status: 'running',
    } as unknown as Partial<ToolStep>))).toMatchObject({
      canonicalName: 'bash',
      route: 'bash',
      labelKey: 'Run',
      summary: 'pnpm test',
    });
  });

  it('summarizes Grep and Glob using query, scope, pattern and cwd', () => {
    expect(toolMetadataForStep(step({
      kind: 'search',
      tool: 'rg',
      arguments: { query: 'ToolRow', path: 'apps/desktop/src' },
      detail: '{}\n\n── result ──\na.ts:1\nb.ts:2',
    }))).toMatchObject({
      canonicalName: 'grep',
      labelKey: 'Search',
      glyph: 'search',
      summary: 'ToolRow  in apps/desktop/src',
      chip: { kind: 'results', count: 2 },
    });
    expect(toolMetadataForStep(step({
      kind: 'list',
      tool: 'Find',
      arguments: { pattern: '**/*.tsx', cwd: 'apps/desktop/src' },
    }))).toMatchObject({
      canonicalName: 'glob',
      labelKey: 'Find',
      glyph: 'tree-view',
      summary: '**/*.tsx  in apps/desktop/src',
    });
  });

  it('keeps the full WebFetch URL and unknown arguments in registry-owned metadata', () => {
    expect(toolMetadataForStep(step({
      tool: 'WebFetch',
      arguments: { url: 'https://example.com/docs/reference?q=owner' },
    }))).toMatchObject({
      summary: 'example.com/docs',
      webFetch: { url: 'https://example.com/docs/reference?q=owner' },
    });
    expect(toolMetadataForStep(step({
      tool: 'custom_probe',
      arguments: { target: 'runtime-owner', depth: 2 },
    }))).toMatchObject({
      arguments: { target: 'runtime-owner', depth: 2 },
    });
  });

  it('owns fixed-G2 expansion from semantic input instead of renderer fallbacks', () => {
    expect(toolMetadataForStep(step({
      tool: 'Grep',
      arguments: { pattern: 'owner', path: 'src' },
    })).expandable).toBe(true);
    expect(toolMetadataForStep(step({
      tool: 'Glob',
      arguments: { pattern: '**/*.tsx' },
    })).expandable).toBe(true);
    expect(toolMetadataForStep(step({
      tool: 'WebFetch',
      arguments: { url: 'https://example.com/docs' },
    })).expandable).toBe(true);
    expect(toolMetadataForStep(step({
      tool: 'WaitFor',
      status: 'running',
      arguments: { task_id: 'agent-7' },
    })).expandable).toBe(false);
  });

  it('derives Edit and Write metadata without row-local inference', () => {
    expect(toolMetadataForStep(step({
      kind: 'edit',
      tool: 'MultiEdit',
      arguments: { file_path: 'src/ChatFeed.tsx' },
      fileDiff: {
        path: 'src/ChatFeed.tsx',
        status: 'M',
        diffs: [
          { lineNum: 1, type: 'addition', text: 'next' },
          { lineNum: 2, type: 'deletion', text: 'old' },
        ],
      },
    }))).toMatchObject({
      canonicalName: 'multi_edit',
      route: 'edit',
      labelKey: 'Edit',
      glyph: 'pencil',
      summary: 'src/ChatFeed.tsx',
      chip: { kind: 'diff', added: 1, removed: 1 },
    });
    expect(toolMetadataForStep(step({
      kind: 'edit',
      tool: 'Write',
      arguments: { path: 'docs/result.md', content: 'one\ntwo\n' },
    }))).toMatchObject({
      canonicalName: 'write',
      route: 'edit',
      labelKey: 'Write',
      glyph: 'file-plus',
      summary: 'docs/result.md',
      chip: { kind: 'label', labelKey: 'Created' },
    });
  });

  it('routes Agent through its dedicated renderer and exposes its goal', () => {
    expect(toolMetadataForStep(step({
      tool: 'Subagent',
      arguments: {
        description: '审计消息事件流',
        subagent_type: 'explore',
        prompt: '检查单一 owner',
      },
    }))).toMatchObject({
      canonicalName: 'task',
      route: 'agent',
      labelKey: 'Agent',
      glyph: 'sparkles',
      summary: '审计消息事件流',
      agent: {
        type: 'explore',
        goal: '审计消息事件流',
        prompt: '检查单一 owner',
      },
    });
  });

  it.each([
    ['clutch-tools__delegate_subtask', 'task', 'agent'],
    ['clutch-tools__goal_write', 'goal', 'goal'],
    ['clutch-tools__propose_plan', 'plan', 'plan'],
    ['clutch-tools__git_diff', 'diff', 'diff'],
  ] as const)(
    'adapts the real Clutch builtin %s to the fixed-G2 %s renderer',
    (tool, canonicalName, family) => {
      expect(toolMetadataForStep(step({ tool }))).toMatchObject({
        canonicalName,
        family,
        route: family,
      });
    },
  );

  it.each([
    ['AgentSwarm', 'sparkles'],
    ['AskUserQuestion', 'help-circle'],
    ['WaitFor', 'clock'],
    ['ExitPlanMode', 'file-text'],
    ['propose_plan', 'check-list'],
  ] as const)('uses the fixed G2 %s glyph', (tool, glyph) => {
    expect(toolMetadataForStep(step({ tool }))).toMatchObject({ glyph });
  });

  it('translates AgentSwarm input once instead of leaking arguments into its projection', () => {
    expect(toolMetadataForStep(step({
      tool: 'AgentSwarm',
      arguments: {
        description: '审计全部工具 owner',
        items: [{ id: 'source' }, { id: 'tests' }],
      },
    }))).toMatchObject({
      family: 'swarm',
      swarm: {
        description: '审计全部工具 owner',
        itemCount: 2,
      },
    });
  });

  it('owns the stable live/sealed semantic key inside the registry', () => {
    const running = toolMetadataForStep(step({
      id: 'live-tool',
      tool: 'run_terminal_cmd',
      status: 'running',
      title: 'Run command',
      arguments: { command: 'pnpm test' },
    }));
    const sealed = toolMetadataForStep(step({
      id: 'sealed-tool',
      tool: 'shell',
      status: 'completed',
      title: 'Completed command',
      arguments: { command: 'pnpm test' },
    }));

    expect(running.semanticKey).toBe('bash:pnpm test');
    expect(running.semanticKey).toBe(sealed.semanticKey);
  });

  it('projects generated media from the tool result instead of guessing it in the renderer', () => {
    expect(toolMetadataForStep(step({
      tool: 'GenerateImage',
      arguments: { prompt: 'coral cloud' },
      detail: '{"prompt":"coral cloud"}\n\n── result ──\n'
        + '{"ok":true,"local_media_path":".clutch/generated/images/cloud.png",'
        + '"mime_type":"image/png","dimensions":"1024×1024"}',
    }))).toMatchObject({
      canonicalName: 'media',
      family: 'media',
      summary: '.clutch/generated/images/cloud.png',
      artifact: {
        kind: 'media',
        path: '.clutch/generated/images/cloud.png',
      },
      media: {
        kind: 'image',
        path: '.clutch/generated/images/cloud.png',
        url: null,
        mimeType: 'image/png',
        dimensions: '1024×1024',
      },
    });
  });

  it('projects the active Todo item and progress once in registry metadata', () => {
    expect(toolMetadataForStep(step({
      tool: 'TodoWrite',
      arguments: {
        todos: [
          { id: 'one', content: '核对 G2 源码', status: 'completed' },
          { id: 'two', content: '修正唯一 owner', status: 'in_progress' },
        ],
      },
    }))).toMatchObject({
      summary: '修正唯一 owner',
      chip: { kind: 'progress', done: 1, total: 2 },
      todo: {
        activeTitle: '修正唯一 owner',
        items: [
          { id: 'one', title: '核对 G2 源码', status: 'done' },
          { id: 'two', title: '修正唯一 owner', status: 'in_progress' },
        ],
      },
    });
  });

  it('projects Goal objective, criterion, status and budget semantics', () => {
    expect(toolMetadataForStep(step({
      tool: 'CreateGoal',
      arguments: {
        objective: '完成 UI 契约',
        completionCriterion: '真实四宽 User Gate 通过',
      },
    }))).toMatchObject({
      summary: '完成 UI 契约',
      goal: {
        objective: '完成 UI 契约',
        criterion: '真实四宽 User Gate 通过',
      },
    });
    expect(toolMetadataForStep(step({
      tool: 'UpdateGoal',
      arguments: { status: 'blocked' },
    }))).toMatchObject({
      summary: 'Status: blocked',
      chip: { kind: 'status', text: 'blocked' },
      goal: { status: 'blocked' },
    });
    expect(toolMetadataForStep(step({
      tool: 'SetGoalBudget',
      arguments: { value: 2400, unit: 'tokens' },
    }))).toMatchObject({
      summary: 'Budget: 2400 tokens',
      goal: { value: 2400, unit: 'tokens' },
    });
  });

  it('projects WaitFor lifecycle and timing from its result payload', () => {
    expect(toolMetadataForStep(step({
      tool: 'WaitFor',
      status: 'running',
      arguments: { task_id: 'agent-7' },
    }))).toMatchObject({
      summary: 'Waiting for task agent-7…',
      waitFor: { taskId: 'agent-7' },
    });
    expect(toolMetadataForStep(step({
      tool: 'WaitFor',
      arguments: { task_id: 'agent-7' },
      detail: '{"task_id":"agent-7"}\n\n── result ──\n'
        + '{"status":"completed","task_id":"agent-7",'
        + '"finished_description":"UI audit done","waited_ms":3100}',
    }))).toMatchObject({
      summary: 'UI audit done',
      chip: { kind: 'timing', text: '3.1s' },
      waitFor: {
        status: 'completed',
        taskId: 'agent-7',
        finishedDescription: 'UI audit done',
        waitedMs: 3100,
      },
    });
  });

  it('projects fixed-G2 Plan path, plain plan text and header-only review state', () => {
    expect(toolMetadataForStep(step({
      tool: 'ExitPlanMode',
      arguments: {
        path: 'plans/ui-contract.md',
        plan: '# UI contract\n\n- Audit every renderer',
        review: {
          state: 'approved',
          selectedOption: 'Implement',
          feedback: 'must not become a second receipt',
        },
      },
    }))).toMatchObject({
      summary: 'approved',
      plan: {
        path: 'plans/ui-contract.md',
        text: '# UI contract\n\n- Audit every renderer',
        reviewState: 'approved',
      },
    });
  });
});
