import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';

import { describe, expect, it, vi } from 'vitest';

import { Checkbox } from './Checkbox';
import { Input } from './Input';
import { Switch } from './Switch';
import { Textarea } from './Textarea';

const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');
const tokenCss = readFileSync(new URL('../../styles/chatTokens.css', import.meta.url), 'utf8');

describe('fixed G2 form controls', () => {
  it('ports the exact 17px checkbox owner', () => {
    const html = renderToStaticMarkup(
      <Checkbox checked onCheckedChange={vi.fn()}>启用工具</Checkbox>,
    );

    expect(html).toContain('class="g2-checkbox is-on"');
    expect(html).toContain('class="g2-checkbox__input"');
    expect(html).toContain('class="g2-checkbox__box"');
    expect(html).toContain('class="g2-checkbox__label"');
    expect(css).toMatch(/\.g2-checkbox__box\s*\{[^}]*width:\s*17px;[^}]*height:\s*17px;[^}]*border:\s*1\.5px solid var\(--yunbao-g2-line-strong\)/su);
    expect(css).toMatch(/\.g2-checkbox\.is-on \.g2-checkbox__box\s*\{[^}]*background:\s*var\(--yunbao-g2-accent\)/su);
  });

  it('ports the exact borderless 36 by 20 switch owner', () => {
    const html = renderToStaticMarkup(
      <Switch checked onCheckedChange={vi.fn()} label="允许联网" />,
    );

    expect(html).toContain('role="switch"');
    expect(html).toContain('aria-checked="true"');
    expect(html).toContain('class="g2-switch is-on"');
    expect(html).toContain('class="g2-switch__thumb"');
    expect(css).toMatch(/\.g2-switch\s*\{[^}]*width:\s*36px;[^}]*height:\s*20px;[^}]*border:\s*none;/su);
    expect(css).toMatch(/\.g2-switch__thumb\s*\{[^}]*top:\s*2px;[^}]*left:\s*2px;[^}]*width:\s*16px;[^}]*height:\s*16px;[^}]*background:\s*var\(--yunbao-g2-text-on-accent\)/su);
    expect(css).toMatch(/\.g2-switch\.is-on \.g2-switch__thumb\s*\{[^}]*transform:\s*translateX\(16px\)/su);
    expect(css).not.toMatch(/\.g2-switch[^}]*:hover \.g2-switch__thumb/su);
  });

  it('ports the exact 38px input and 84px textarea owners', () => {
    const input = renderToStaticMarkup(<Input value="hello" readOnly />);
    const textarea = renderToStaticMarkup(<Textarea value="world" readOnly />);

    expect(input).toContain('class="ui-input ui-input--md"');
    expect(textarea).toContain('class="yunbao-g2-textarea"');
    expect(css).toMatch(/\.ui-input\s*\{[^}]*border:\s*1px solid var\(--color-line-strong\);[^}]*font-family:\s*var\(--font-ui\);[^}]*font-size:\s*var\(--text-base\);[^}]*line-height:\s*var\(--leading-normal\);/su);
    expect(css).toMatch(/\.ui-input--md\s*\{[^}]*height:\s*38px;/su);
    expect(css).toMatch(/\.ui-input--sm\s*\{[^}]*height:\s*32px;[^}]*font-size:\s*var\(--text-sm\);/su);
    expect(css).toMatch(/\.ui-input:hover:not\(:disabled\):not\(:focus\)\s*\{[^}]*border-color:\s*var\(--color-line-strong\);/su);
    expect(css).toMatch(/\.yunbao-g2-textarea\s*\{[^}]*min-height:\s*84px;[^}]*border:\s*1px solid var\(--yunbao-g2-line-strong\);[^}]*font-size:\s*var\(--yunbao-product-text-control\);/su);
    expect(css).toMatch(/\.yunbao-g2-textarea:hover:not\(:disabled\):not\(:focus\)\s*\{[^}]*border-color:\s*var\(--yunbao-g2-line-strong\);/su);
    expect(tokenCss).not.toContain('.yunbao-g2-textarea');
  });
});
