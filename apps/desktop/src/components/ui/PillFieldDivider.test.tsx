import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { Divider } from './Divider';
import { Field } from './Field';
import { Pill } from './Pill';

const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');

describe('fixed G2 Pill, Field and Divider', () => {
  it('ports the exact interactive and static Pill anatomy', () => {
    const interactive = renderToStaticMarkup(<Pill active>Selected</Pill>);
    const staticPill = renderToStaticMarkup(<Pill clickable={false}>Metadata</Pill>);

    expect(interactive).toContain('<button');
    expect(interactive).toContain('class="g2-pill is-active"');
    expect(staticPill).toContain('<span class="g2-pill"');
    expect(css).toMatch(/\.g2-pill\s*\{[^}]*height:\s*28px;[^}]*padding:\s*0 10px;[^}]*border:\s*1px solid transparent;[^}]*border-radius:\s*var\(--yunbao-g2-radius-md\)/su);
    expect(css).toMatch(/\.g2-pill\s*\{[^}]*font-size:\s*var\(--yunbao-product-text-code\)/su);
  });

  it('ports the exact label, hint and error Field hierarchy', () => {
    const hinted = renderToStaticMarkup(<Field label="Model" hint="Choose one"><input /></Field>);
    const invalid = renderToStaticMarkup(<Field label="Model" error="Required"><input /></Field>);

    expect(hinted).toContain('class="g2-field__label"');
    expect(hinted).toContain('class="g2-field__hint">Choose one</span>');
    expect(invalid).toContain('class="g2-field has-error"');
    expect(invalid).toContain('class="g2-field__error">Required</span>');
    expect(css).toMatch(/\.g2-field__label\s*\{[^}]*font-size:\s*var\(--yunbao-product-text-code\)/su);
  });

  it('ports both exact one-pixel Divider orientations', () => {
    const horizontal = renderToStaticMarkup(<Divider />);
    const vertical = renderToStaticMarkup(<Divider vertical />);

    expect(horizontal).toContain('<hr class="g2-divider"');
    expect(vertical).toContain('class="g2-divider-v"');
    expect(vertical).toContain('aria-hidden="true"');
  });
});
