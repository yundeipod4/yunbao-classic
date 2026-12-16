import { readFileSync } from 'node:fs';

import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { PlanCard } from '../types';
import { G2_LIVE_DIST_CSS, G2_LIVE_DIST_JS } from '../testSupport/g2LiveDistTestReference';
import { PlanCardView } from './PlanCardView';

const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8');
const referenceCss = G2_LIVE_DIST_CSS;
const referenceJs = G2_LIVE_DIST_JS;
const t = (key: string) => key;

function cssRule(selector: string): string {
  const escaped = selector.replaceAll('.', '\\.').replaceAll('\n', '\\n');
  return css.match(new RegExp('(?:^|\\n)' + escaped + '\\s*\\{[^}]*\\}', 'su'))?.[0] ?? '';
}

function render(card: PlanCard) {
  return renderToStaticMarkup(
    <PlanCardView
      card={card}
      t={t}
      interactive
      onApprove={() => undefined}
      onReject={() => undefined}
      onFeedback={() => undefined}
    />,
  );
}

describe('current direct dist-web ApprovalCard presentation', () => {
  it('tracks the current standalone upstream shell instead of the stale Card-composed port', () => {
    expect(referenceJs).toContain('__name:"ApprovalCard"');
    expect(referenceCss).toMatch(/\.appr\[data-v-[^\]]+\]\{display:flex;flex-direction:column;max-height:calc\(var\(--app-height, 100dvh\) - var\(--dock-card-top-clearance\)\);margin:var\(--space-2\) 0;background:var\(--color-surface-raised\);border:var\(--p-hairline\) solid var\(--color-line\);border-radius:var\(--radius-2xl\);box-shadow:var\(--shadow-input\);overflow:hidden auto;animation:kimi-card-in var\(--duration-base\) var\(--ease-out\);container-type:inline-size\}/u);
    expect(referenceCss).toMatch(/\.appr\[data-v-[^\]]+\]:before\{[^}]*position:sticky[^}]*opacity:0[^}]*transition:opacity var\(--duration-slow\) var\(--ease-out\)/u);
    expect(referenceCss).toMatch(/\.abtns\[data-v-[^\]]+\]\{display:flex;align-items:center;justify-content:flex-end;gap:var\(--space-2\);width:100%\}/u);
    expect(referenceJs).toContain('__name:"CardButton"');
    expect(referenceCss).toMatch(/\.cbtn-cap\[data-v-[^\]]+\]\{[^}]*min-width:24px;height:18px/u);

    expect(css).toContain('.appr::before');
    expect(css).toContain('.appr.scrolled::before');
    expect(css).toContain('.abtns');
    expect(css).toContain('.cbtn-cap');
    expect(css).not.toContain('.knum');
    expect(css).not.toContain('.appr.ui-card');
  });

  it('renders direct head/body/foot with the upstream keyboard anatomy', () => {
    const html = render({
      title: 'Shell approval',
      steps: [],
      kind: 'shell',
      status: 'pending',
      command: 'pnpm test',
      cwd: '/tmp/workspace',
      danger: 'destructive command',
    });

    expect(html).toContain('class="appr"');
    expect(html).toContain('class="ah"');
    expect(html).toContain('class="akind"');
    expect(html).not.toContain('ui-card');
    expect(html).toContain('class="ab"');
    expect(html).toContain('class="body-shell"');
    expect(html).toContain('class="shell-cmd"');
    expect(html).toContain('class="shell-danger"');
    expect(html).toContain('class="af"');
    expect(html).toContain('class="abtns"');
    expect(html).toContain('data-button-size="md"');
    expect(html).toContain('data-button-variant="primary"');
    expect(html).toContain('data-g2-icon-name="key-enter"');
    expect(html).toContain('class="cbtn-cap-text">Esc</span>');
    expect(html.indexOf('approval-approve-session')).toBeLessThan(html.indexOf('approval-approve-once'));
    expect(html).toContain('cbtn cbtn--primary');
  });

  it('copies the direct standalone geometry without a second Card owner', () => {
    const approvalRule = cssRule('.appr');
    const headerRule = cssRule('.ah');
    const kindRule = cssRule('.akind');
    const peekRule = cssRule('.apeek');
    const bodyRule = cssRule('.ab');
    const footerRule = cssRule('.af');
    const actionsRule = cssRule('.abtns');

    expect(approvalRule).toContain('margin: var(--space-2) 0');
    expect(approvalRule).toContain('border: var(--p-hairline) solid var(--color-line)');
    expect(approvalRule).toContain('border-radius: var(--radius-2xl)');
    expect(approvalRule).toContain('box-shadow: var(--shadow-input)');
    expect(approvalRule).toContain('overflow: hidden auto');
    expect(headerRule).toContain('gap: 6px');
    expect(headerRule).toContain('padding: var(--space-4) var(--space-4) 0');
    expect(kindRule).toContain('color: var(--color-text)');
    expect(kindRule).toContain('font-size: var(--text-lg)');
    expect(peekRule).toContain('font: var(--content-font-size)/1.571 var(--font-mono)');
    expect(bodyRule).toContain('padding: var(--space-2) var(--space-4) 0');
    expect(footerRule).toContain('padding: 0 var(--space-4) var(--space-4)');
    expect(actionsRule).toContain('gap: var(--space-2)');
  });

  it('uses current direct diff, file, shell and chip surfaces', () => {
    expect(cssRule('.diff')).toContain('border: 1px solid var(--yunbao-g2-line)');
    expect(cssRule('.diff')).toContain('background: var(--yunbao-g2-surface-sunken)');
    expect(cssRule('.shell-cmd')).toContain('border: 1px solid var(--yunbao-g2-line)');
    expect(cssRule('.shell-danger')).toContain('border: 1px solid var(--yunbao-chat-state-danger-line)');
    expect(cssRule('.body-file')).toContain('border: 1px solid var(--yunbao-g2-line)');
    expect(cssRule('.file-content')).toContain('max-height: 240px');
    expect(cssRule('.chip-label')).toContain('border: 1px solid var(--yunbao-g2-line)');
    expect(cssRule('.body-plan')).toContain('max-height: 50vh');
    expect(cssRule('.body-plan')).toContain('overflow-y: auto');
    expect(css).not.toContain('.body-plan.expanded');
  });
});
