import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { unreadScheduledEvents } from './ScheduledTasksBar';

const events = [
  { id: 'e1', task_id: 't', title: 'one', status: 'notified' as const, timestamp: '1' },
  { id: 'e2', task_id: 't', title: 'two', status: 'completed' as const, timestamp: '2' },
  { id: 'e3', task_id: 't', title: 'three', status: 'failed' as const, timestamp: '3' },
];

describe('scheduled task event visibility', () => {
  it('shows only results newer than the last locally acknowledged event', () => {
    expect(unreadScheduledEvents(events, 'e1').map((event) => event.id)).toEqual(['e2', 'e3']);
    expect(unreadScheduledEvents(events, 'e3')).toEqual([]);
  });

  it('composes fixed G2 action-toast, panel, field and button owners', () => {
    const source = readFileSync(new URL('./ScheduledTasksBar.tsx', import.meta.url), 'utf8');
    const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8');

    expect(source).toContain('<ActionToast');
    expect(source).toContain("from './ui/G2Menu'");
    expect(source).toContain('<G2Menu');
    expect(source).toContain('<PanelHeader');
    expect(source.match(/<Button\b/gu)?.length ?? 0).toBeGreaterThanOrEqual(3);
    expect(source).toContain('<Banner variant="danger"');
    expect(source).toContain('className="g2-scheduled-panel"');
    expect(source).not.toContain('yunbao-popover-surface');
    expect(source).not.toMatch(/rounded-(?:lg|xl)|shadow-md|z-(?:40|50)|bg-surface-container-low/u);
    expect(css).toMatch(/\.g2-scheduled-host\s*\{[^}]*bottom:\s*calc\(100% \+ 8px\)/su);
    expect(css).toMatch(/\.g2-scheduled-panel\s*\{[^}]*max-height:\s*min\(420px, 60vh\)/su);
  });
});
