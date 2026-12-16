import { readFileSync } from 'node:fs';

import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { Badge } from './Badge';
import { Button } from './Button';
import { Dialog } from './Dialog';
import { IconButton } from './IconButton';
import { Input } from './Input';
import { Kbd } from './Kbd';
import { SegmentedControl } from './SegmentedControl';
import { YunbaoIcon } from './YunbaoIcon';

const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');

describe('current dist-web primitive contract', () => {
  it('uses the direct dist class anatomy and removes the previous g2 primitive owner', () => {
    const html = [
      renderToStaticMarkup(<Button variant="secondary" size="sm">取消</Button>),
      renderToStaticMarkup(<Button loading>发送</Button>),
      renderToStaticMarkup(
        <IconButton size="sm" label="更多">
          <YunbaoIcon name="more_horiz" role="control" />
        </IconButton>,
      ),
      renderToStaticMarkup(<Badge variant="warning" size="sm" dot>确认</Badge>),
      renderToStaticMarkup(<Input readOnly />),
      renderToStaticMarkup(<Kbd keys={['Enter']} />),
      renderToStaticMarkup(
        <SegmentedControl
          value="list"
          options={[{ id: 'list', label: '列表' }, { id: 'tree', label: '树形' }]}
          onChange={vi.fn()}
          ariaLabel="视图"
          size="sm"
        />,
      ),
      renderToStaticMarkup(<Dialog title="标题" onClose={vi.fn()}>正文</Dialog>),
    ].join('\n');

    for (const directClass of [
      'ui-button ui-button--secondary ui-button--sm',
      'ui-button__content',
      'ui-spinner ui-spinner--sm ui-button__spinner',
      'ui-spinner__track',
      'ui-spinner__arc',
      'ui-icon-button ui-icon-button--sm',
      'ui-badge ui-badge--warning ui-badge--sm',
      'ui-badge__dot',
      'ui-input ui-input--md',
      'ui-kbd',
      'ui-kbd__key',
      'ui-seg ui-seg--sm',
      'ui-seg__item is-on',
      'ui-dialog ui-dialog--md',
      'ui-dialog__head',
      'ui-dialog__body',
    ]) {
      expect(html).toContain(directClass);
    }

    expect(html).not.toMatch(/g2-(?:button|icon-button|badge|input|kbd|segmented|dialog)/u);
  });

  it('ports the current loaded dist geometry without legacy keycap or xs icon variants', () => {
    expect(css).toMatch(/\.ui-button\s*\{[^}]*border:\s*1px solid transparent[^}]*border-radius:\s*var\(--radius-md\)/su);
    expect(css).toMatch(/\.ui-button--sm\s*\{[^}]*height:\s*30px[^}]*padding:\s*0 var\(--space-3\)/su);
    expect(css).toMatch(/\.ui-icon-button--sm\s*\{[^}]*width:\s*26px[^}]*height:\s*26px/su);
    expect(css).not.toContain('.ui-icon-button--xs');
    expect(css).toMatch(/\.ui-kbd__key\s*\{[^}]*min-width:\s*var\(--kbd-min-width\)[^}]*border:\s*var\(--p-hairline\) solid var\(--color-line\)[^}]*background:\s*transparent/su);
    expect(css).toMatch(/\.ui-dialog\s*\{[^}]*border-radius:\s*var\(--radius-xl\)[^}]*animation:\s*kimi-card-in/su);
  });
});
