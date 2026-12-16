import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { G2_LIVE_DIST_CSS } from '../testSupport/g2LiveDistTestReference';

const settings = readFileSync(new URL('./SystemPreferencesModal.tsx', import.meta.url), 'utf8');
const yunbaoSettings = readFileSync(new URL('./YunbaoSettingsPanel.tsx', import.meta.url), 'utf8');
const models = readFileSync(new URL('./ModelsManager.tsx', import.meta.url), 'utf8');
const skills = readFileSync(new URL('./SkillsRegistry.tsx', import.meta.url), 'utf8');
const settingsPage = readFileSync(new URL('./ui/SettingsPageHeader.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8');
const referenceCss = G2_LIVE_DIST_CSS;

describe('fixed G2 settings visual contract', () => {
  it('uses the shared Dialog shell and the exact G2 settings split view', () => {
    expect(settings).toContain("import { Dialog } from './ui/Dialog';");
    expect(settings).toContain("import { G2IconGlyph, type G2IconName } from './ui/G2IconGlyph';");
    expect(settings).toContain("import { IconButton } from './ui/IconButton';");
    expect(settings).toContain('<Dialog');
    expect(settings).toContain('ariaLabel={t("System Preferences")}');
    expect(settings).not.toContain('title={t("System Preferences")}');
    expect(settings).toContain('panelClassName="g2-settings-dialog"');
    expect(settings).toContain('className="g2-settings-layout"');
    expect(settings).toContain('className="g2-settings-tabs"');
    expect(settings).toContain('className="g2-settings-tabs__header"');
    expect(settings).toContain('className="g2-settings-dialog__title"');
    expect(settings).toContain('g2-settings-tab');
    expect(settings).toContain('className="g2-settings-region"');
    expect(settings).toContain('className="g2-settings-region__header"');
    expect(settings).toContain('<G2IconGlyph name={icon} size={16}');
    expect(settings).toContain('<G2IconGlyph name="close" size={16}');
    expect(settings).not.toContain('g2-settings-status');
    expect(settings).not.toContain('backdrop-blur');
    expect(settings).not.toContain('rounded-[24px]');
    expect(settings).not.toContain('data-testid="settings-close"');
    expect(settings.match(/<YunbaoIcon name="smart_toy"/gu) ?? []).toHaveLength(0);

    expect(css).toMatch(/\.ui-dialog--xl\s*\{[^}]*width:\s*min\(880px, 100%\)/su);
    expect(css).not.toMatch(/\.g2-settings-dialog\s*\{[^}]*\b(?:width|height):/su);
    expect(css).toMatch(/\.g2-settings-layout\s*\{[^}]*display:\s*grid;[^}]*grid-template-columns:\s*184px 1fr;[^}]*grid-template-areas:\s*"tabs region"/su);
    expect(css).toMatch(/\.g2-settings-layout\s*\{[^}]*user-select:\s*none/su);
    expect(css).toMatch(/\.g2-settings-layout\s+:is\(input, textarea, \[contenteditable='true'\]\)\s*\{[^}]*user-select:\s*text/su);
    expect(css).toMatch(/\.g2-settings-tabs\s*\{[^}]*width:\s*184px[^}]*padding:\s*0 8px 8px[^}]*gap:\s*2px[^}]*border-right:\s*\.5px solid var\(--yunbao-g2-line\)/su);
    expect(css).toMatch(/\.g2-settings-tabs__header,\s*\.g2-settings-region__header\s*\{[^}]*height:\s*50px/su);
    expect(css).toMatch(/\.g2-settings-tab\s*\{[^}]*display:\s*flex;[^}]*align-items:\s*center;[^}]*gap:\s*8px;[^}]*padding:\s*8px 10px[^}]*border-radius:\s*var\(--yunbao-g2-radius-md\)[^}]*font-size:\s*var\(--yunbao-product-text-code\)[^}]*font-weight:\s*var\(--yunbao-g2-weight-ui-strong\)/su);
    expect(css).toMatch(/\.g2-settings-tab:hover\s*\{[^}]*color:\s*var\(--yunbao-g2-text-strong\)[^}]*background:\s*var\(--yunbao-g2-hover\)/su);
    expect(css).toMatch(/\.g2-settings-tab\.is-on\s*\{[^}]*color:\s*var\(--yunbao-g2-text\)[^}]*background:\s*var\(--yunbao-product-accent-soft\)/su);
    expect(referenceCss).toMatch(/\.tab\[data-v-[^\]]+\]\{[^}]*transition:background var\(--duration-fast\) var\(--ease-out\),color var\(--duration-fast\) var\(--ease-out\)/su);
    expect(css).toMatch(/\.g2-settings-tab\s*\{[^}]*transition:\s*background var\(--yunbao-motion-fast\) var\(--yunbao-ease-out\), color var\(--yunbao-motion-fast\) var\(--yunbao-ease-out\)/su);
    expect(css).not.toMatch(/\.g2-settings-tab\s*\{[^}]*transition:\s*background-color/su);
    expect(css).toMatch(/\.g2-settings-content\s*\{[^}]*overflow-y:\s*auto;[^}]*padding:\s*8px 32px 20px/su);
    expect(css).toMatch(/\.g2-settings-content::-webkit-scrollbar\s*\{[^}]*width:\s*4px/su);
    expect(css).toMatch(/\.g2-settings-content::-webkit-scrollbar-thumb\s*\{[^}]*background:\s*transparent[^}]*transition:\s*background var\(--yunbao-g2-duration-base\) var\(--yunbao-ease-out\)/su);
    expect(css).toMatch(/\.g2-settings-content\.scrolling::-webkit-scrollbar-thumb\s*\{[^}]*background:\s*color-mix\(in srgb, var\(--yunbao-g2-text\) 12%, transparent\)/su);
    expect(css).toMatch(/\.g2-settings-content\.scrolling::-webkit-scrollbar-thumb:hover\s*\{[^}]*background:\s*color-mix\(in srgb, var\(--yunbao-g2-text\) 25%, transparent\)/su);
    expect(settings).toContain('const [settingsScrolling, setSettingsScrolling] = useState(false);');
    expect(settings).toContain('settingsScrollTimerRef.current = window.setTimeout(() => {');
    expect(settings).toContain('}, 900);');
    expect(settings).toContain("className={`g2-settings-content${settingsScrolling ? ' scrolling' : ''}`}");
    expect(settings).toContain('onScroll={handleSettingsScroll}');
    expect(settingsPage).not.toContain('g2-settings-page-shell__scroll');
    expect(css).not.toMatch(/\.g2-settings-panel\s*\{[^}]*overflow-y:\s*auto/su);
  });

  it('uses the exact G2 four-step SegmentedControl for font scale', () => {
    expect(settings).toContain('<SegmentedControl<AppFontSize>');
    expect(settings).toContain('FONT_SIZE_LABELS[option]');
    expect(settings).not.toContain('id="general-font-size"');
    expect(settings).not.toContain('<SettingsSelect');
  });

  it('uses flat G2 sections instead of the old settings card wall', () => {
    expect(settings).toContain('g2-settings-section');
    expect(settings).not.toContain('bg-surface-container/30 p-6 rounded-2xl');
    expect(settings).not.toContain("language === 'en'\n                              ? 'bg-surface-bright");
  });

  it('keeps General settings on named G2 owners without a second utility layout', () => {
    expect(settings).toContain("import { EmptyState } from './ui/EmptyState';");
    expect(settings).toContain('className="g2-settings-profile"');
    expect(settings).toContain('className="g2-settings-profile-avatar__image"');
    expect(settings).toContain('className="g2-settings-profile__controls"');
    expect(settings).toContain('className="g2-settings-profile__actions"');
    expect(settings).toContain('className="g2-settings-file-input"');
    expect(settings).toContain('<YunbaoFormPicker');
    expect(settings).toContain('className="g2-settings-control"');
    expect(settings).toContain('<EmptyState');
    expect(settings).not.toMatch(
      /\b(?:space-y-|grid-cols-|items-center|justify-center|max-w-md|flex-1|gap-[246]|p-10|text-center|select-none|bg-surface|text-on-surface|yunbao-product-|g2-weight-|mt-0\.5|mb-2)/u,
    );

    expect(css).toMatch(/\.g2-settings-profile\s*\{[^}]*display:\s*flex;[^}]*align-items:\s*center;[^}]*gap:\s*24px;/su);
    expect(css).toMatch(/\.g2-settings-profile__controls\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*gap:\s*8px;/su);
    expect(css).toMatch(/\.g2-settings-control\s*\{[^}]*width:\s*min\(420px, 100%\);/su);
    expect(css).toMatch(/@media \(max-width:\s*640px\)\s*\{[\s\S]*?\.g2-settings-profile\s*\{[^}]*align-items:\s*flex-start;[^}]*flex-direction:\s*column;/su);
  });

  it('routes secret visibility through the fixed G2 IconButton owner', () => {
    expect(models).toContain('<IconButton');
    expect(models).toContain('className="g2-secret-input-toggle"');
    expect(models).not.toContain('absolute right-2 p-1 rounded-md text-on-surface-variant');
  });

  it('ports model management to the fixed G2 ModelPicker and ProviderManager anatomy', () => {
    expect(models).toContain("import { Field } from './ui/Field';");
    expect(models.match(/<Field(?:\s|>)/gu)?.length ?? 0).toBeGreaterThanOrEqual(10);
    expect(models).toContain('className="g2-models-section"');
    expect(models).toContain('className="g2-model-list"');
    expect(models).toContain('className="g2-model-row__copy"');
    expect(models).toContain('className="g2-model-form"');
    expect(models).not.toMatch(/\bspace-y-|\bgrid-cols-|\btext-on-surface|\byunbao-product-|\bg2-weight-/u);

    expect(css).toMatch(/\.g2-model-list\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*padding:\s*4px 0;/su);
    expect(referenceCss).toMatch(/\.model-row\[data-v-[^\]]+\]\{[^}]*display:flex[^}]*align-items:center[^}]*gap:var\(--space-3\)[^}]*padding:var\(--space-2\) var\(--space-3\)[^}]*border-radius:var\(--radius-md\)/su);
    expect(css).toMatch(/\.g2-model-row\s*\{[^}]*display:\s*flex;[^}]*align-items:\s*center;[^}]*gap:\s*var\(--space-3\);[^}]*padding:\s*var\(--space-2\) var\(--space-3\);[^}]*border-radius:\s*var\(--radius-md\)/su);
    expect(referenceCss).toMatch(/\.model-row\.is-current\[data-v-[^\]]+\]\{[^}]*background:var\(--color-selected\)/su);
    expect(css).toMatch(/\.g2-model-row\.is-active\s*\{[^}]*background:\s*var\(--color-selected\);/su);
    expect(css).toMatch(/\.g2-model-form\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*gap:\s*16px/su);
  });

  it('keeps Skills mount surfaces and row actions on named G2 owners', () => {
    expect(skills).toContain('className="g2-skills-mount-section"');
    expect(skills).toContain('className="g2-skills-mounted-row"');
    expect(skills).toContain('<IconButton');
    expect(skills).not.toContain('bg-surface-bright border border-outline-variant rounded-lg');
  });

  it('keeps Yunbao product settings inside the fixed G2 settings and control owners', () => {
    expect(yunbaoSettings).toContain("import { Button } from './ui/Button';");
    expect(yunbaoSettings).toContain("import { IconButton } from './ui/IconButton';");
    expect(yunbaoSettings).toContain("import { SegmentedControl } from './ui/SegmentedControl';");
    expect(yunbaoSettings).toContain("import { Field } from './ui/Field';");
    expect(yunbaoSettings).toContain('className="g2-settings-panel g2-ctyun-settings"');
    expect(yunbaoSettings).toContain('className="g2-settings-section"');
    expect(yunbaoSettings).toContain('className="g2-settings-row"');
    expect(yunbaoSettings).toContain('<YunbaoFormPicker');
    expect(yunbaoSettings).toContain('className="g2-secret-input-toggle"');
    expect(yunbaoSettings).toContain("from '../services/ctyunWorkspacePreferences'");
    expect(yunbaoSettings).toContain('loadCtyunWorkspacePreferences');
    expect(yunbaoSettings).toContain('saveCtyunWorkspacePreferences');
    expect(yunbaoSettings).not.toContain('localStorage');
    expect(yunbaoSettings).not.toContain('SCENARIO_STORAGE_KEY');
    expect(yunbaoSettings).not.toContain('saveCtyunCredentials');
    expect(yunbaoSettings).not.toContain('bg-on-surface text-on-primary');
    expect(yunbaoSettings).not.toContain('rounded-lg border');
    expect(yunbaoSettings).not.toContain('shadow-md');
    expect(yunbaoSettings).not.toContain('g2-action-primary px-4 py-2');
  });
});
