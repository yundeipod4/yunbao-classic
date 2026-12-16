import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { G2_ICON_BODIES } from './G2IconGlyph';

const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');

describe('active direct-dist animated icon contract', () => {
  it('keeps animated parts scoped to each instance, including create-folder', () => {
    const left = `${G2_ICON_BODIES['left-panel']}${G2_ICON_BODIES['left-panel-expand']}`;
    const right = `${G2_ICON_BODIES['right-panel']}${G2_ICON_BODIES['right-panel-expand']}`;
    const newChat = G2_ICON_BODIES['add-conversation'];

    expect(left).toContain('data-part="bar-divider"');
    expect(left).toContain('data-part="bar-box"');
    expect(left).toContain('data-part="bar-arrow"');
    expect(left).toContain('data-part="bar-arrow-expand"');
    expect(right).toContain('data-part="rbar-divider"');
    expect(right).toContain('data-part="rbar-box"');
    expect(right).toContain('data-part="rbar-arrow"');
    expect(right).toContain('data-part="rbar-arrow-expand"');
    expect(right).toContain('M14.7 4.5v15');
    expect(newChat).toContain('data-part="chat-outline"');
    expect(newChat).toContain('data-part="chat-plus"');
    expect(G2_ICON_BODIES['folder-plus']).toContain('data-part="folder-plus"');
    for (const body of Object.values(G2_ICON_BODIES)) expect(body).not.toContain(' id="');
  });

  it('ports the exact hover timing and disables it for reduced motion', () => {
    expect(css).toContain('--g2-anim-icon-spin: .4167s;');
    expect(css).toContain('--g2-anim-leftbar: .5333s;');
    expect(css).toContain('--g2-anim-leftbar-shrink: .2s;');
    expect(css).toContain('button:hover [data-part="bar-divider"]');
    expect(css).toContain('@keyframes g2-leftbar-arrow');
    expect(css).toContain('@keyframes g2-leftbar-arrow-expand');
    expect(css).toContain('button:hover [data-part="rbar-divider"]');
    expect(css).toContain('@keyframes g2-rightbar-arrow');
    expect(css).toContain('@keyframes g2-rightbar-arrow-expand');
    expect(css).toContain('transform-origin: 14.7px 12px;');
    expect(css).toContain('@keyframes g2-new-chat-plus-spin');
    const reduced = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)', css.indexOf('@keyframes g2-new-chat-plus-spin')));
    const rule = reduced.slice(0, reduced.indexOf('}'));
    for (const part of ['bar-divider', 'bar-arrow', 'bar-arrow-expand', 'rbar-divider', 'rbar-arrow', 'rbar-arrow-expand', 'chat-plus', 'folder-plus']) {
      expect(rule).toContain(`[data-part="${part}"]`);
    }
    expect(rule).toContain('animation: none !important');
    expect(rule).toContain('transition: none !important');
  });
});
