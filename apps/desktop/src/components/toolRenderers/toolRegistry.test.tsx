import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { ToolStep } from '../../types';
import { ToolStepRenderer } from './ToolStepRenderer';
import { toolRegistryEntryForStep } from './toolRegistry';

const t = (key: string) => key;

function step(overrides: Partial<ToolStep>): ToolStep {
  return {
    id: String(overrides.tool ?? 'tool'),
    kind: 'other',
    tool: 'tool',
    status: 'completed',
    title: 'tool',
    ...overrides,
  };
}

describe('complete G2 tool registry', () => {
  it('keeps Skill references in the original disclosure, not a workspace file preview', () => {
    const reference = step({
      id: 'skill-reference', tool: 'clutch-tools__read_skill', kind: 'read',
      arguments: { key: 'skills/review', path: 'references/guide.md' },
      detail: 'Skill reference: skills/review\nSource: /registered/review/references/guide.md\n\n1|Reference evidence',
    });
    const entry = toolRegistryEntryForStep(reference);
    expect(entry).toMatchObject({ family: 'skill', shell: 'line', directOpen: null, fileTarget: null });
    expect(entry.summary).toBe('skills/review');
    expect(entry.arguments).toEqual(reference.arguments);
  });

  it('normalizes upstream aliases in the canonical registry', () => {
    expect(toolRegistryEntryForStep(step({ tool: 'clutch-tools__run_terminal_cmd' })).canonicalName).toBe('bash');
    expect(toolRegistryEntryForStep(step({ tool: 'apply_patch' })).canonicalName).toBe('edit');
    expect(toolRegistryEntryForStep(step({ tool: 'TodoList' })).canonicalName).toBe('todo');
  });

  it.each([
    ['Bash', 'line'],
    ['Read', 'line'],
    ['Grep', 'line'],
    ['Glob', 'line'],
    ['TodoWrite', 'line'],
    ['ExitPlanMode', 'line'],
    ['apply_patch', 'line'],
    ['Agent', 'standalone'],
    ['AskUserQuestion', 'line'],
    ['UnrecognizedTool', 'line'],
    ['AgentSwarm', 'standalone'],
    ['GenerateImage', 'standalone'],
  ] as const)('assigns %s to the fixed-G2 %s shell owner', (tool, shell) => {
    expect(toolRegistryEntryForStep(step({
      tool,
      arguments: tool === 'GenerateImage' ? { path: 'outputs/hero.png' } : {},
    })).shell).toBe(shell);
  });

  it.each([
    {
      name: 'running media',
      fixture: step({
        id: 'media-running',
        tool: 'GenerateImage',
        status: 'running',
        arguments: { path: 'outputs/live.png', mime_type: 'image/png' },
      }),
      shell: 'line',
      directOpen: null,
    },
    {
      name: 'completed media',
      fixture: step({
        id: 'media-completed',
        tool: 'GenerateImage',
        status: 'completed',
        arguments: { path: 'outputs/final.png', mime_type: 'image/png' },
      }),
      shell: 'standalone',
      directOpen: 'media',
    },
    {
      name: 'completed question receipt',
      fixture: step({
        id: 'question-completed',
        tool: 'AskUserQuestion',
        status: 'completed',
        arguments: {
          questions: [{ question: '继续？', options: [{ label: '继续' }] }],
        },
        detail: '{}\n\n── result ──\n{"answers":{"继续？":"继续"}}',
      }),
      shell: 'standalone',
      directOpen: null,
    },
    {
      name: 'verification evidence',
      fixture: step({
        id: 'verification-completed',
        tool: 'Bash',
        status: 'completed',
        verificationReport: {
          title: '验证',
          conclusion: 'passed',
          steps: [{ id: 'tests', name: 'Tests', status: 'passed' }],
        },
      }),
      shell: 'standalone',
      directOpen: null,
    },
    {
      name: 'read file',
      fixture: step({
        id: 'read-file',
        tool: 'Read',
        kind: 'read',
        arguments: { path: 'src/App.tsx' },
      }),
      shell: 'line',
      directOpen: 'file',
    },
    {
      name: 'edit diff',
      fixture: step({
        id: 'edit-diff',
        tool: 'apply_patch',
        kind: 'edit',
        arguments: { path: 'src/App.tsx', patch: '@@' },
      }),
      shell: 'line',
      directOpen: 'diff',
    },
    {
      name: 'write diff',
      fixture: step({
        id: 'write-diff',
        tool: 'Write',
        kind: 'edit',
        arguments: { path: 'src/new.ts', content: 'export {}' },
      }),
      shell: 'line',
      directOpen: 'diff',
    },
    {
      name: 'foreground command output',
      fixture: step({
        id: 'bash-terminal',
        tool: 'Bash',
        kind: 'execute',
        arguments: { command: 'pnpm test' },
      }),
      shell: 'line',
      directOpen: 'output',
    },
    {
      name: 'agent detail',
      fixture: step({
        id: 'agent-detail',
        tool: 'Agent',
        arguments: { description: '审计契约' },
      }),
      shell: 'standalone',
      directOpen: 'agent',
    },
    {
      name: 'swarm disclosure',
      fixture: step({
        id: 'swarm-disclosure',
        tool: 'AgentSwarm',
        arguments: { description: '并行审计', items: [{}, {}] },
      }),
      shell: 'standalone',
      directOpen: null,
    },
  ])('keeps $name shell and direct-open ownership in the registry', ({
    fixture,
    shell,
    directOpen,
  }) => {
    const metadata = toolRegistryEntryForStep(fixture);
    const html = renderToStaticMarkup(
      <ToolStepRenderer
        step={fixture}
        open={false}
        onToggle={() => undefined}
        t={t}
      />,
    );

    expect(metadata).toMatchObject({ shell, directOpen });
    expect(html).toContain(`data-tool-shell="${shell}"`);
  });

  it.each([
    ['default-expanded read', step({
      id: 'read-auto-open',
      tool: 'Read',
      kind: 'read',
      defaultExpanded: true,
      arguments: { path: 'README.md' },
    }), true],
    ['running swarm', step({
      id: 'swarm-auto-open',
      tool: 'AgentSwarm',
      status: 'running',
      arguments: { items: [{}, {}] },
    }), true],
    ['completed swarm', step({
      id: 'swarm-sealed',
      tool: 'AgentSwarm',
      status: 'completed',
      arguments: { items: [{}, {}] },
    }), false],
    ['ordinary running read', step({
      id: 'read-running',
      tool: 'Read',
      kind: 'read',
      status: 'running',
      arguments: { path: 'README.md' },
    }), false],
  ] as const)('keeps %s one-shot auto-open policy in the registry', (_name, fixture, autoOpen) => {
    expect(toolRegistryEntryForStep(fixture).autoOpen).toBe(autoOpen);
  });

  it.each([
    ['run_terminal_cmd', 'execute', 'bash', 'bash'],
    ['Read', 'read', 'read', 'read'],
    ['apply_patch', 'edit', 'edit', 'edit'],
    ['Write', 'edit', 'write', 'edit'],
    ['MultiEdit', 'edit', 'multi_edit', 'edit'],
    ['rg', 'search', 'grep', 'grep'],
    ['web_search', 'search', 'search', 'grep'],
    ['Find', 'list', 'glob', 'glob'],
    ['Ls', 'list', 'ls', 'glob'],
    ['WebFetch', 'fetch', 'web_fetch', 'web_fetch'],
    ['TodoWrite', 'other', 'todo', 'todo'],
    ['ReadSkill', 'read', 'skill', 'skill'],
    ['load_skill', 'read', 'skill', 'skill'],
    ['Subagent', 'other', 'task', 'agent'],
    ['AgentSwarm', 'other', 'agentswarm', 'swarm'],
    ['AskUserQuestion', 'other', 'ask_user', 'question'],
    ['ExitPlanMode', 'other', 'plan', 'plan'],
    ['Plan', 'other', 'plan', 'plan'],
    ['CreateGoal', 'other', 'goal_create', 'goal'],
    ['GetGoal', 'other', 'goal_get', 'goal'],
    ['SetGoalBudget', 'other', 'goal_budget', 'goal'],
    ['UpdateGoal', 'other', 'goal_update', 'goal'],
    ['Goal', 'other', 'goal', 'goal'],
    ['WaitFor', 'other', 'wait_for', 'wait_for'],
    ['GenerateImage', 'other', 'media', 'media'],
    ['GenerateVideo', 'other', 'media', 'media'],
    ['Image', 'other', 'media', 'media'],
    ['CronCreate', 'other', 'croncreate', 'generic'],
    ['CronList', 'other', 'cronlist', 'generic'],
    ['CronDelete', 'other', 'crondelete', 'generic'],
    ['UnrecognizedTool', 'other', 'unrecognized_tool', 'generic'],
  ] as const)(
    'routes %s through canonical %s metadata',
    (tool, kind, canonicalName, family) => {
      const entry = toolRegistryEntryForStep(step({
        tool,
        kind,
        arguments: ['GenerateImage', 'Image'].includes(tool)
          ? { path: 'outputs/hero.png' }
          : tool === 'GenerateVideo'
            ? { path: 'outputs/hero.mp4', mime_type: 'video/mp4' }
            : {},
      }));

      expect(entry.canonicalName).toBe(canonicalName);
      expect(entry.family).toBe(family);
      expect(entry.labelKey).toBeTruthy();
      expect(entry.glyph).toBeTruthy();
    },
  );

  it('routes explicit media result envelopes without guessing from an ordinary file path', () => {
    expect(toolRegistryEntryForStep(step({
      tool: 'mcp_generate_asset',
      detail: '{}\n\n── result ──\n'
        + '{"local_media_path":"outputs/cloud.png","mime_type":"image/png"}',
    }))).toMatchObject({
      family: 'media',
      media: { kind: 'image', path: 'outputs/cloud.png' },
    });
    expect(toolRegistryEntryForStep(step({
      tool: 'inspect_file',
      arguments: { path: 'docs/reference.png' },
    })).family).toBe('generic');
    expect(toolRegistryEntryForStep(step({
      tool: 'inspect_file',
      detail: '{}\n\n── result ──\n{"path":"docs/reference.png"}',
    })).family).toBe('generic');
  });

  it('reclassifies the same tool ID from its latest result instead of retaining stale metadata', () => {
    const tool = step({id:'same-tool',tool:'mcp_generate_asset',status:'running'});
    expect(toolRegistryEntryForStep(tool)).toMatchObject({family:'generic',directOpen:null});
    const completed = {...tool,status:'completed' as const,detail:'{}\n── result ──\n'
      + '{"local_media_path":"outputs/cloud.png","mime_type":"image/png"}'};
    expect(toolRegistryEntryForStep(completed)).toMatchObject({
      family:'media',shell:'standalone',directOpen:'media',media:{path:'outputs/cloud.png'},
    });
    expect(toolRegistryEntryForStep({...tool,status:'failed',detail:'Error: generation failed'}))
      .toMatchObject({family:'generic',directOpen:null});
  });

  it.each([
    ['CronCreate', 'calendar-schedule'],
    ['CronList', 'calendar-todo'],
    ['CronDelete', 'calendar-close'],
  ] as const)('keeps the fixed G2 %s scheduling glyph', (tool, glyph) => {
    expect(toolRegistryEntryForStep(step({ tool }))).toMatchObject({ glyph });
  });

  it('renders fixed-G2 ToolDisclosure families through one shell and keeps media standalone', () => {
    const fixtures = [
      step({
        tool: 'run_terminal_cmd',
        kind: 'execute',
        arguments: { command: 'pnpm test' },
        detail: '{}\n\n── result ──\npassed',
      }),
      step({ tool: 'Read', kind: 'read', arguments: { path: 'src/App.tsx' } }),
      step({
        tool: 'rg',
        kind: 'search',
        arguments: { pattern: 'owner' },
        detail: '{}\n\n── result ──\nsrc/App.tsx:1',
      }),
      step({
        tool: 'Find',
        kind: 'list',
        arguments: { pattern: '**/*.tsx' },
        detail: '{}\n\n── result ──\nsrc/App.tsx',
      }),
      step({
        tool: 'WebFetch',
        kind: 'fetch',
        arguments: { url: 'https://example.com/a' },
        detail: '{}\n\n── result ──\nExample',
      }),
      step({ tool: 'Goal', arguments: { goal: 'Finish migration' } }),
      step({
        tool: 'WaitFor',
        arguments: { task_id: 'build' },
        detail: '{"task_id":"build"}\n\n── result ──\n'
          + '{"status":"completed","task_id":"build","waited_ms":20}',
      }),
      step({ tool: 'GenerateImage', arguments: { path: 'outputs/hero.png' } }),
      step({
        tool: 'read_skill',
        kind: 'read',
        arguments: { key: 'systematic-debugging' },
        detail: '{}\n\n── result ──\nSkill loaded',
      }),
      step({
        tool: 'todo_write',
        arguments: {
          todos: [
            { id: 'one', content: '梳理消息契约', status: 'completed' },
            { id: 'two', content: '收口工具 owner', status: 'in_progress' },
          ],
        },
      }),
      step({ tool: 'UnrecognizedTool' }),
    ];

    const html = fixtures.map((fixture) => renderToStaticMarkup(
      <ToolStepRenderer
        step={fixture}
        open
        onToggle={() => undefined}
        t={t}
        onOpenFile={() => undefined}
        onRevealFile={() => undefined}
      />,
    )).join('');

    expect(html.match(/data-tool-shell="line"/gu)).toHaveLength(10);
    expect(html).not.toContain('data-tool-shell="row"');
    expect(html.match(/data-tool-shell="standalone"/gu)).toHaveLength(1);
    expect(html).toContain('data-testid="bash-tool-body"');
    expect(html).toContain('data-testid="read-tool-body"');
    expect(html).toContain('data-testid="grep-tool-body"');
    expect(html).toContain('data-testid="glob-tool-body"');
    expect(html).toContain('data-testid="web-fetch-tool-body"');
    expect(html).toContain('data-testid="goal-tool-body"');
    expect(html).toContain('data-testid="wait-for-tool-body"');
    expect(html).toContain('data-testid="media-tool-preview"');
    expect(html).toContain('data-testid="skill-tool-body"');
    expect(html).toContain('data-testid="todo-tool-body"');
  });

  it('uses one artifact object for open/reveal and never renders Office bytes', () => {
    const officeRead = step({
      tool: 'Read',
      kind: 'read',
      arguments: { path: 'outputs/report.docx' },
      detail: '{"path":"outputs/report.docx"}\n\n── result ──\nPK\\u0003\\u0004binary',
    });
    const entry = toolRegistryEntryForStep(officeRead);
    const html = renderToStaticMarkup(
      <ToolStepRenderer
        step={officeRead}
        open
        onToggle={() => undefined}
        t={t}
        onOpenFile={() => undefined}
        onRevealFile={() => undefined}
      />,
    );

    expect(entry.artifact).toEqual({ kind: 'file', path: 'outputs/report.docx' });
    expect(html).toContain('data-testid="tool-artifact-open"');
    expect(html).toContain('data-testid="tool-artifact-reveal"');
    expect(html).not.toContain('PK\\u0003\\u0004binary');
  });
});
