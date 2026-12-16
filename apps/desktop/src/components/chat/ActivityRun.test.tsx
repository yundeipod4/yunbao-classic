import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { ToolStep } from '../../types';
import { translateText } from '../LanguageContext';
import { projectLiveActivityItems } from './activityProjection';
import {
  ActivityRun,
  createToolDisclosureState,
  reconcileToolDisclosureState,
  toggleToolDisclosureState,
} from './ActivityRun';

const t = (key: string) => translateText(key, 'en');

function tool(overrides: Partial<ToolStep>): ToolStep {
  return {
    id: 'tool',
    kind: 'other',
    tool: 'tool',
    status: 'completed',
    title: 'tool',
    ...overrides,
  };
}

describe('fixed-G2 per-tool disclosure', () => {
  it('separates delegating from waiting and combines unlabelled calls without losing failures', () => {
    const html = renderToStaticMarkup(<ActivityRun items={projectLiveActivityItems([
      tool({ id: 'a', tool: 'spawn_expert' }), tool({ id: 'b', tool: 'spawn_expert' }),
      tool({ id: 'answers', tool: 'wait_experts' }),
      tool({ id: 'x', tool: 'unknown_one' }), tool({ id: 'y', tool: 'unknown_two', status: 'failed' }),
    ])} t={t} />);
    expect(html.replace(/<[^>]*>/g, '')).toContain('2 delegations · 1 wait · 2 tool calls (1 failed)');
  });
  it('summarizes completed tool categories beside the current real thinking', () => {
    const html = renderToStaticMarkup(<ActivityRun items={[
      ...projectLiveActivityItems([tool({id: 'ls', tool: 'list_dir', kind: 'list', arguments: {path: '.clutch/artifacts'}})]),
      {type: 'thinking', blockId: 'reasoning', text: '核查结果', streaming: true},
    ]} t={t} />);
    expect(html.replace(/<[^>]*>/g, '')).toContain('Thinking… · Listed 1 directory');
    expect(html).not.toContain('Thinking... · running');
  });

  it('counts calls by canonical category and marks failures without duplicate status prose', () => {
    const html = renderToStaticMarkup(<ActivityRun items={projectLiveActivityItems([
      tool({id: 'read-1', tool: 'Read', kind: 'read'}),
      tool({id: 'read-2', tool: 'read_file', kind: 'read', status: 'failed'}),
      tool({id: 'bash', tool: 'Bash', kind: 'execute'}),
    ])} t={t} />);
    expect(html.replace(/<[^>]*>/g, '')).toContain('Read 2 files (1 failed) · Ran 1 command');
    expect(html).not.toContain('Ran 3 actions');
  });

  it('retains Yunbao cancellation through the existing tool projection without showing success or running', () => {
    const html = renderToStaticMarkup(<ActivityRun items={projectLiveActivityItems([
      tool({ id: 'done', status: 'completed' }),
      tool({ id: 'stopped', status: 'cancelled' }),
    ])} t={t} forceOpen />);
    expect(html).toContain('data-activity-state="cancelled"');
    expect(html).toContain('aria-label="cancelled"');
    expect(html).toContain('Cancelled');
    expect(html).not.toContain('data-activity-state="done"');
    expect(html).not.toContain('data-status="running"');
  });

  it('renders thinking and tools through one contiguous ActivityRun owner', () => {
    const items = [
      {
        type: 'thinking' as const,
        blockId: 'thinking-1',
        text: '先核对真实事件',
        streaming: true,
      },
      ...projectLiveActivityItems([
        tool({
          id: 'read-after-thinking',
          kind: 'read',
          tool: 'Read',
          arguments: { path: 'README.md' },
          status: 'running',
        }),
      ]),
    ];
    const html = renderToStaticMarkup(
      <ActivityRun items={items} t={t} forceOpen />,
    );

    expect(html).toContain('data-testid="activity-run"');
    expect(html).toContain('class="activity-run open"');
    expect(html).toContain('class="ar-head is-static"');
    expect(html).toContain('class="ar-sr-only"');
    expect(html).not.toContain('ar-glyph');
    expect(html).toContain('class="ar-sum"');
    expect(html).toContain('class="ar-body open"');
    expect(html).toContain('class="ar-body-inner"');
    expect(html).toContain('data-testid="activity-thinking-row"');
    expect(html).toContain('先核对真实事件');
    expect(html).toContain('data-testid="read-tool-body"');
  });

  it('renders multiple default-expanded tools open at the same time', () => {
    const steps = [
      tool({
        id: 'read',
        kind: 'read',
        tool: 'Read',
        title: 'Read README.md',
        arguments: { path: 'README.md' },
        defaultExpanded: true,
      }),
      tool({
        id: 'grep',
        kind: 'search',
        tool: 'Grep',
        title: 'Search owner',
        arguments: { pattern: 'owner' },
        defaultExpanded: true,
      }),
    ];
    const html = renderToStaticMarkup(
      <ActivityRun items={projectLiveActivityItems(steps)} t={t} />,
    );

    expect(html.match(/aria-expanded="true"/gu)).toHaveLength(2);
    expect(html).toContain('class="activity-run"');
    expect(html).toContain('class="ar-head" aria-expanded="false"');
    expect(html.match(/class="tool-line/gmu)).toHaveLength(2);
    expect(html).toContain('data-testid="read-tool-body"');
    expect(html).toContain('data-testid="grep-tool-body"');
  });

  it('toggles each tool independently and applies an automatic open signal only once', () => {
    const read = tool({
      id: 'read',
      kind: 'read',
      tool: 'Read',
      arguments: { path: 'README.md' },
      defaultExpanded: true,
    });
    const grep = tool({
      id: 'grep',
      kind: 'search',
      tool: 'Grep',
      arguments: { pattern: 'owner' },
      defaultExpanded: true,
    });
    let state = createToolDisclosureState(projectLiveActivityItems([read, grep]));

    expect([...state.openIds]).toEqual(['read', 'grep']);
    state = toggleToolDisclosureState(state, 'read');
    expect([...state.openIds]).toEqual(['grep']);

    state = reconcileToolDisclosureState(
      state,
      projectLiveActivityItems([{ ...read, status: 'running' }, grep]),
    );
    expect([...state.openIds]).toEqual(['grep']);

    const swarm = tool({
      id: 'swarm',
      tool: 'AgentSwarm',
      status: 'running',
      arguments: { description: 'Audit every owner' },
    });
    state = reconcileToolDisclosureState(
      state,
      projectLiveActivityItems([read, grep, swarm]),
    );
    expect([...state.openIds]).toEqual(['grep', 'swarm']);

    state = toggleToolDisclosureState(state, 'swarm');
    state = reconcileToolDisclosureState(
      state,
      projectLiveActivityItems([read, grep, { ...swarm, title: 'Still auditing' }]),
    );
    expect([...state.openIds]).toEqual(['grep']);
  });
});
