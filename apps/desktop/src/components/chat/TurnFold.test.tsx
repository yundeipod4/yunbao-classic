import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { TurnFold } from './TurnFold';

describe('TurnFold reference lifecycle', () => {
  it('keeps the active Dist fold open without a duplicate header while streaming', () => {
    const html = renderToStaticMarkup(
      <TurnFold unitCount={2} live t={(key) => key}>
        <div>Streaming activity</div>
      </TurnFold>,
    );

    expect(html).toContain('class="turn-fold open streaming"');
    expect(html).not.toContain('class="tf-head"');
    expect(html).toContain('class="tf-body open"');
    expect(html).toContain('class="tf-body-inner"');
    expect(html).toContain('Streaming activity');
  });

  it('keeps one stable disclosure owner with delayed animated content', () => {
    const html = renderToStaticMarkup(
      <TurnFold unitCount={3} t={(key) => key}>
        <div>Tools</div>
      </TurnFold>,
    );
    const source = readFileSync(new URL('./TurnFold.tsx', import.meta.url), 'utf8');
    const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');

    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('data-fold-mounted="false"');
    expect(html).toContain('class="tf-head"');
    expect(html).toContain('class="tf-sum"');
    expect(source.match(/requestAnimationFrame/g)).toHaveLength(2);
    expect(source).toContain('200');
    expect(source).toContain('tf-body');
    expect(css).toMatch(/\.tf-body\s*\{[^}]*grid-template-rows:\s*minmax\(0,\s*0fr\)/s);
    expect(css).toMatch(/\.tf-body\.open\s*\{[^}]*grid-template-rows:\s*minmax\(0,\s*1fr\)/s);
  });
});
