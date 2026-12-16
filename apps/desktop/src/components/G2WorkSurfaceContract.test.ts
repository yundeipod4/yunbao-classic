import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

const todo = readFileSync(new URL('./chat/TodoCard.tsx', import.meta.url), 'utf8');
const tasks = readFileSync(new URL('./chat/TasksPane.tsx', import.meta.url), 'utf8');
const statusGlyph = readFileSync(new URL('./chat/StatusGlyph.tsx', import.meta.url), 'utf8');
const subagents = readFileSync(new URL('./chat/SubagentGrid.tsx', import.meta.url), 'utf8');
const agentDetail = readFileSync(new URL('./chat/AgentDetailPanel.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8');
const utility = /\[font-size:|\[display:|\[min-height:|divide-|rounded-|text-on-surface|bg-surface|border-outline|\bpx-|\bpy-|\bmt-|\bmr-|shadow-\[|duration-\[|transition-\[/u;

describe('fixed G2 Todo, task and subagent work surfaces', () => {
  it('uses official status components for tasks and the distinct TodoCard glyphs', () => {
    expect(statusGlyph).toContain('<G2StatusDot');
    expect(statusGlyph).toContain('<YunbaoIcon');
    expect(statusGlyph).not.toMatch(/[○●✓✗]/u);
    expect(todo).toContain('<G2Spinner');
    expect(todo).toContain('check_circle');
    expect(tasks).toContain('<StatusGlyph');
    expect(css).toMatch(/\.g2-status-glyph\s*\{[^}]*width:\s*16px[^}]*display:\s*inline-flex/su);
  });

  it('ports TodoCard rows instead of a bordered Tailwind list', () => {
    expect(todo).toContain('g2-todo-card');
    expect(todo).toContain('g2-todo-list');
    expect(todo).toContain('g2-todo-row');
    expect(todo).toContain('g2-todo-name');
    expect(todo).not.toMatch(utility);
    expect(css).toMatch(/\.g2-todo-card\s*\{[^}]*font-size:\s*var\(--text-base\)/su);
    expect(css).toMatch(/\.g2-todo-list\s*\{[^}]*gap:\s*var\(--space-3\)/su);
    expect(css).toMatch(/\.g2-todo-row\s*\{[^}]*gap:\s*var\(--space-2\)/su);
    expect(css).not.toMatch(/\.g2-todo-row\.is-completed \.g2-todo-name\s*\{[^}]*text-decoration:\s*line-through/su);
    expect(css).toMatch(/@media \(max-width: 640px\)[\s\S]*?\.g2-todo-card\s*\{[^}]*font-size:\s*var\(--text-lg\)[^}]*\}[\s\S]*?\.g2-todo-row\s*\{[^}]*padding:\s*var\(--space-2\) var\(--space-3\)/su);
  });

  it('ports TasksPane flat rows and details to one semantic owner', () => {
    for (const className of [
      'g2-tasks-pane',
      'g2-task-row',
      'g2-task-main',
      'g2-task-title',
      'g2-task-kind',
      'g2-task-output',
    ]) expect(tasks).toContain(className);
    expect(tasks).not.toMatch(utility);
    expect(css).toMatch(/\.g2-task-main\s*\{[^}]*gap:\s*7px[^}]*font-size:\s*var\(--chat-text-control\)/su);
    expect(css).not.toMatch(/\.g2-task-main\s*\{[^}]*min-height:\s*32px/su);
    expect(tasks).not.toContain('stateLabel(');
    expect(tasks).not.toContain('stateIcon(');
  });

  it('ports the G2 SubagentGrid card structure and removes inline geometry', () => {
    for (const className of [
      'g2-subagent-grid',
      'g2-subagent-card',
      'g2-subagent-open',
      'g2-subagent-top',
      'g2-subagent-number',
      'g2-subagent-name',
      'g2-subagent-summary',
      'g2-subagent-status',
    ]) expect(subagents).toContain(className);
    expect(subagents).not.toContain('gridTemplateColumns');
    expect(subagents).not.toMatch(utility);
    expect(css).toContain('--yunbao-subagent-card-min: 180px');
    expect(css).toMatch(/\.g2-subagent-grid\s*\{[^}]*grid-template-columns:\s*repeat\(auto-fill, minmax\(var\(--yunbao-subagent-card-min\), 1fr\)\)[^}]*gap:\s*8px/su);
    expect(css).toMatch(/\.g2-subagent-card\s*\{[^}]*padding:\s*12px[^}]*border-radius:\s*var\(--yunbao-g2-radius-lg\)[^}]*background:\s*var\(--yunbao-g2-selected\)/su);
    expect(css).not.toMatch(/\.g2-subagent-card\s*\{[^}]*min-height:/su);
  });

  it('ports the selected subagent into the fixed G2 shared detail-panel primitive', () => {
    for (const className of [
      'ap',
      'ap-body',
      'ap-type',
      'ap-reason',
      'ap-field',
      'ap-progress',
      'ap-call',
    ]) expect(agentDetail).toContain(className);
    expect(agentDetail).toContain('<PanelHeader');
    expect(agentDetail).toContain('<Badge');
    expect(agentDetail).not.toMatch(utility);
    expect(css).toMatch(/\.ap-body\s*\{[^}]*overflow-y:\s*auto[^}]*padding:\s*12px 14px[^}]*font:\s*var\(--yunbao-g2-weight-regular\) var\(--chat-text-body\)\/1\.5 var\(--yunbao-font-ui\)/su);
  });
});
