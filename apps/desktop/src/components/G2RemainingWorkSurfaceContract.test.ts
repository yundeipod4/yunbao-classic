import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

const files = readFileSync(new URL('./FilesChangedChips.tsx', import.meta.url), 'utf8');
const goal = readFileSync(new URL('./chat/GoalPanel.tsx', import.meta.url), 'utf8');
const plan = readFileSync(new URL('./chat/PlanPanel.tsx', import.meta.url), 'utf8');
const fold = readFileSync(new URL('./chat/TurnFold.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8');
const utility = /\[font-size:|\[line-height:|\[margin-|divide-|rounded-|text-on-surface|bg-surface|border-outline|\bpx-|\bpy-|\bpt-|\bmt-|shadow-\[|duration-\[|transition-\[|grid-rows-\[/u;

describe('fixed G2 remaining work and evidence surfaces', () => {
  it('keeps Dock output rows on semantic file actions while Timeline uses turn-files', () => {
    for (const className of [
      'g2-output-list',
      'g2-output-row',
      'g2-output-open',
      'g2-output-thumb',
      'g2-output-name',
      'g2-output-reveal',
    ]) expect(files).toContain(className);
    expect(files).toContain('turn-files');
    expect(files).not.toMatch(utility);
    expect(css).toMatch(/\.g2-output-open\s*\{[^}]*min-height:\s*40px[^}]*font-size:\s*var\(--chat-text-body\)/su);
  });

  it('gives live Goal and Plan panels one G2 Dock visual owner', () => {
    for (const className of [
      'g2-goal-panel',
      'g2-goal-row',
      'g2-goal-title',
      'g2-goal-progress',
      'g2-goal-progress-fill',
    ]) expect(goal).toContain(className);
    for (const className of [
      'g2-plan-panel',
      'g2-plan-head',
      'g2-plan-title',
      'g2-plan-summary',
      'g2-plan-list',
      'g2-plan-step',
    ]) expect(plan).toContain(className);
    expect(goal).not.toMatch(utility);
    expect(plan).not.toMatch(utility);
    expect(css).toMatch(/\.g2-plan-step\s*\{[^}]*gap:\s*8px[^}]*padding:\s*4px 0[^}]*font-size:\s*var\(--chat-text-body\)/su);
  });

  it('moves TurnFold geometry and motion to a semantic G2 disclosure owner', () => {
    for (const className of [
      'turn-fold',
      'tf-head',
      'tf-sum',
      'tf-car',
      'tf-body',
      'tf-body-inner',
    ]) expect(fold).toContain(className);
    expect(fold).not.toMatch(utility);
    expect(fold).toContain("t('Work details')");
    expect(css).toMatch(/\.tf-head\s*\{[^}]*gap:\s*var\(--space-2\)[^}]*min-height:\s*20px[^}]*padding:\s*0[^}]*font-size:\s*var\(--text-base\)[^}]*line-height:\s*20px/su);
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)[\s\S]*\.tf-body/su);
  });
});
