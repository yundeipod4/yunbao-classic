import { describe, expect, it } from 'vitest';
import { g2LiveCssDeclarations } from './g2LiveDistTestReference';

describe('published CSS declaration coverage', () => {
  it('does not lose a later declaration for the same selector', () => {
    const css = '.md p{font-size:inherit;line-height:inherit}.md p{margin:0}';
    expect(g2LiveCssDeclarations('.md p', 'margin', css)).toEqual([
      { value: '0', important: false, conditions: [] },
    ]);
  });

  it('preserves every override, duplicate declaration and nested condition in source order', () => {
    const css = '.md[data-v-abc123] p{margin:1px;margin:2px!important}'
      + '@media (max-width: 640px){@supports (display: grid){.md p{margin:3px}}}'
      + '.md p{margin:0}';
    expect(g2LiveCssDeclarations('.md p', 'margin', css)).toEqual([
      { value: '1px', important: false, conditions: [] },
      { value: '2px', important: true, conditions: [] },
      { value: '3px', important: false, conditions: ['@media (max-width: 640px)', '@supports (display: grid)'] },
      { value: '0', important: false, conditions: [] },
    ]);
  });

  it('retains commas and braces inside selector functions and declaration strings', () => {
    expect(g2LiveCssDeclarations(':is(.a,.b)', 'content', ':is(.a,.b),.c{content:"{a,b}"}')).toEqual([
      { value: '"{a,b}"', important: false, conditions: [] },
    ]);
    expect(() => g2LiveCssDeclarations('.missing', 'color', '.x{color:red}')).toThrow('no CSS declaration');
  });
});
