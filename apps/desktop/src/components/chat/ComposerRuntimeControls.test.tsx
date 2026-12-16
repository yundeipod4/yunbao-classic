import { existsSync, readFileSync } from 'node:fs';

import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { G2_LIVE_DIST_CSS } from '../../testSupport/g2LiveDistTestReference';

import {
  ComposerRuntimeControls,
  type ComposerRuntimeControlsContract,
} from './ComposerRuntimeControls';

const contract: ComposerRuntimeControlsContract = {
  modelId: 'kimi-k3',
  modelLabel: 'kimi-k3',
  models: [
    { id: 'kimi-k3', label: 'kimi-k3', provider: 'Moonshot', contextWindow: 262_144 },
    { id: 'glm-5.3', label: 'glm-5.3', provider: '智谱', contextWindow: 1_024_000 },
  ],
  effortId: 'medium',
  effortLabel: '思考',
  efforts: [
    { id: 'low', label: '低' },
    { id: 'medium', label: '中' },
    { id: 'high', label: '高' },
  ],
  effortSelectable: true,
  branchLabel: 'main',
  agentId: 'yunbao',
  agentLabel: '云宝助手',
  agents: [{ id: 'yunbao', label: '云宝助手' }],
  workflowId: '',
  workflowLabel: '—',
  workflows: [],
  appVersion: '0.2.8',
  onSelectModel: () => undefined,
  onSelectEffort: () => undefined,
  onSelectAgent: () => undefined,
  onSelectWorkflow: () => undefined,
  onClearWorkflow: () => undefined,
  onManageModels: () => undefined,
  onManageAgents: () => undefined,
  onManageWorkflows: () => undefined,
};

describe('fixed G2 Composer runtime controls', () => {
  it('keeps model and thinking in one Composer pill and reserves the full picker as the second G2 layer', () => {
    const html = renderToStaticMarkup(<ComposerRuntimeControls contract={contract} />);

    expect(html).toContain('data-testid="composer-model-trigger"');
    expect(html).toContain('class="g2-model-pill"');
    expect(html).toContain('kimi-k3');
    expect(html).toContain('思考');
    expect(html).not.toContain('footer-');
    expect(html).not.toContain('Branch:');

    const source = readFileSync(new URL('./ComposerRuntimeControls.tsx', import.meta.url), 'utf8');
    expect(source).toContain("import { G2ModelPicker }");
    expect(source).toContain('className="g2-model-quick-list"');
    expect(source).toContain('className="g2-model-menu-row g2-model-menu-more"');
    expect(source).toContain("setPickerOpen(true)");
    expect(source).toContain('<G2ModelPicker');
  });

  it('keeps the quick-model menu open so the refreshed thinking depth can be selected immediately', () => {
    const source = readFileSync(new URL('./ComposerRuntimeControls.tsx', import.meta.url), 'utf8');
    const quickSelectionOwner = source.match(
      /const selectQuickModel = \(modelId: string\) => \{[\s\S]*?\n  \};/u,
    )?.[0] ?? '';

    expect(quickSelectionOwner).toContain('contract.onSelectModel(modelId)');
    expect(quickSelectionOwner).not.toContain('close()');
    expect(source.match(/onClick=\{\(\) => selectQuickModel\(model\.id\)\}/gu)).toHaveLength(3);
    expect(source).toContain('onChange={contract.onSelectEffort}');
  });

  it('retires the global Footer owner and reserves bottom geometry only once', () => {
    const app = readFileSync(new URL('../../App.tsx', import.meta.url), 'utf8');
    const feed = readFileSync(new URL('../ChatFeed.tsx', import.meta.url), 'utf8');
    const composer = readFileSync(new URL('../ChatInputBar.tsx', import.meta.url), 'utf8');
    const layout = readFileSync(new URL('../../constants/layout.ts', import.meta.url), 'utf8');
    const manifest = readFileSync(new URL('../../uiContract/productSurfaceManifest.ts', import.meta.url), 'utf8');

    expect(app).not.toContain('<footer');
    expect(app).not.toContain('yunbao-app-footer');
    expect(app).not.toContain("from './components/FooterMenu'");
    expect(existsSync(new URL('../FooterMenu.tsx', import.meta.url))).toBe(false);
    expect(feed).toContain('runtimeControls={runtimeControls}');
    expect(composer).toContain('<ComposerRuntimeControls contract={runtimeControls} />');
    expect(manifest).not.toContain('FooterMenu.tsx');
    expect(manifest).toContain('components/chat/ComposerRuntimeControls.tsx');
    expect(manifest).toContain('components/ChatInputBar.tsx');
    expect(layout).not.toContain('APP_FOOTER_HEIGHT_PX');
    expect(layout).not.toContain('APP_INPUT_DOCK_FOOTER_GAP_PX');
    expect(layout).not.toContain('APP_INPUT_DOCK_BOTTOM_PX');
  });

  it('ports the Dist model-pill and dropdown geometry into semantic CSS', () => {
    const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');
    const tokens = readFileSync(new URL('../../styles/chatTokens.css', import.meta.url), 'utf8');
    const source = readFileSync(new URL('./ComposerRuntimeControls.tsx', import.meta.url), 'utf8');

    expect(source).toContain("import { G2IconGlyph } from '../ui/G2IconGlyph';");
    expect(source).not.toContain("import { YunbaoIcon }");
    expect(source).toContain('<G2IconGlyph name="check" size={16}');
    expect(source).toContain('<G2IconGlyph className="g2-model-pill-chevron" name="chevron-down" size={16}');
    expect(source).toContain('<G2IconGlyph className="g2-model-menu-more-icon" name="list" size={16}');
    expect(source).toContain('<G2IconGlyph className="g2-model-menu-more-arrow" name="chevron-right" size={16}');
    expect(source).toContain('<G2IconGlyph name={advanced ? \'chevron-up\' : \'chevron-down\'} size={16}');
    const strong = G2_LIVE_DIST_CSS.match(/--color-text-strong:\s*([^;]+)/u)![1].trim();
    expect(tokens).toContain(`--yunbao-g2-text-strong: ${strong};`);
    expect(tokens).toContain('--yunbao-g2-radius-dropdown-row: calc(var(--yunbao-g2-radius-lg) - 4px - 0.5px);');
    expect(css).toMatch(/\.g2-composer-runtime-controls\s*\{[^}]*position:\s*static/s);
    expect(css).toMatch(/\.g2-model-pill\s*\{[^}]*height:\s*32px[^}]*overflow:\s*hidden[^}]*flex:\s*0 1 auto[^}]*min-width:\s*0[^}]*max-width:\s*320px[^}]*gap:\s*4px[^}]*padding:\s*0 12px[^}]*border:\s*\.5px solid transparent[^}]*border-radius:\s*var\(--yunbao-g2-radius-full\)[^}]*font:\s*var\(--yunbao-g2-weight-medium\) var\(--yunbao-product-text-control\)\/var\(--yunbao-g2-leading-normal\) var\(--yunbao-font-ui\)/s);
    expect(source).toContain("import { G2Menu, G2MenuItem, G2MenuSeparator }");
    expect(source).toContain("import { SegmentedControl } from '../ui/SegmentedControl'");
    expect(source).toContain('<G2Menu className="g2-model-dropdown"');
    expect(source.match(/<G2MenuItem\b/gu)?.length ?? 0).toBeGreaterThanOrEqual(2);
    expect(source).toContain('<G2MenuSeparator className="g2-model-menu-divider" />');
    expect(source).not.toMatch(/<button[\s\S]{0,180}className="g2-model-menu-row"/u);
    expect(source).not.toContain('className="yunbao-popover-surface g2-menu g2-model-dropdown"');
    expect(css).toMatch(/\.g2-model-dropdown\s*\{[^}]*bottom:\s*calc\(100% \+ 4px\)[^}]*right:\s*calc\(var\(--yunbao-g2-composer-control-inset\) \+ var\(--yunbao-g2-composer-send-size\) \+ 4px\)[^}]*min-width:\s*200px[^}]*padding:\s*4px[^}]*gap:\s*1px[^}]*transform-origin:\s*bottom right[^}]*overflow-y:\s*auto[^}]*overscroll-behavior:\s*contain/s);
    expect(css).not.toMatch(/\.g2-model-dropdown\s*\{[^}]*(?:border|border-radius|background|box-shadow):/s);
    expect(css).toMatch(/\.g2-model-menu-section\s*\{[^}]*padding:\s*4px 9px 2px[^}]*color:\s*var\(--yunbao-g2-text-muted\)[^}]*font:\s*var\(--yunbao-g2-weight-strong\) var\(--yunbao-product-text-meta\)\/1\.25 var\(--yunbao-font-ui\)[^}]*letter-spacing:\s*\.04em[^}]*text-transform:\s*uppercase/s);
    expect(css).toMatch(/\.g2-model-menu-row\s*\{[^}]*border-radius:\s*var\(--yunbao-g2-radius-dropdown-row\)[^}]*font-family:\s*var\(--yunbao-font-ui\)[^}]*font-size:\s*var\(--yunbao-product-text-control\)[^}]*font-weight:\s*var\(--yunbao-g2-weight-regular\)[^}]*line-height:\s*normal/s);
    expect(css).toMatch(/\.g2-model-menu-row\.is-active\s*\{[^}]*background:\s*var\(--yunbao-g2-selected\)/s);
    expect(css).toMatch(/\.g2-model-menu-row:hover \.g2-model-menu-name\s*\{[^}]*color:\s*var\(--yunbao-g2-text-strong\)/s);
    expect(css).toMatch(/\.g2-model-thinking-row\s*\{[^}]*padding:\s*6px 9px/s);
    expect(source).toContain('<SegmentedControl');
    expect(source).toContain('size="xs"');
    expect(source).not.toContain('className="g2-effort-segments"');
    expect(css).not.toContain('.g2-effort-segments');
    expect(css).toMatch(/\.g2-model-quick-list\s*\{[^}]*display:\s*flex[^}]*flex-direction:\s*column[^}]*gap:\s*1px[^}]*max-height:\s*min\(320px, 40vh\)[^}]*overscroll-behavior:\s*contain/s);
    expect(css).toMatch(/\.g2-model-menu-divider\s*\{[^}]*margin:\s*3px 0/s);
    expect(css).toMatch(/\.g2-model-menu-cache-note\s*\{[^}]*width:\s*0[^}]*min-width:\s*100%[^}]*padding:\s*2px 7px 4px/s);
    expect(css).not.toMatch(/\.g2-model-menu-cache-note\s*\{[^}]*max-width:/s);
    expect(css).toMatch(/\.g2-model-pill::after\s*\{[^}]*background:\s*var\(--yunbao-g2-hover\)[^}]*opacity:\s*0/s);
    expect(css).toMatch(/\.g2-model-menu-more-arrow\s*\{[^}]*color:\s*var\(--yunbao-g2-text-faint\)[^}]*transition:\s*color var\(--yunbao-g2-duration-base\)/s);
    expect(css).toMatch(/\.g2-model-menu-more:hover \.g2-model-menu-more-arrow\s*\{[^}]*color:\s*var\(--yunbao-g2-text-muted\)/s);
    expect(css).not.toMatch(/\.g2-model-menu-more:hover[^}]*transform:/s);
  });
});
