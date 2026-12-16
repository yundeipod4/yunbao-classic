import React from 'react';
import { useLanguage } from './LanguageContext';
import { SettingsPageHeader, SettingsPageShell } from './ui/SettingsPageHeader';
import { THEME_PRESETS } from '../services/themePresets';
import type { ThemePresetId } from '../services/themeApi';
import { Field } from './ui/Field';
import { SegmentedControl } from './ui/SegmentedControl';

export { THEME_PRESETS, type ThemePreset } from '../services/themePresets';

interface ThemeManagerProps {
  currentThemeId: string;
  setThemeId: (id: string) => void;
}

export function ThemeAppearanceField({ currentThemeId, setThemeId }: ThemeManagerProps) {
  const { t } = useLanguage();

  return (
    <Field
      className="g2-theme-appearance"
      label={t('Light/Dark')}
      hint={t(THEME_PRESETS.find((theme) => theme.id === currentThemeId)?.description
        ?? 'Follow the macOS light or dark appearance.')}
    >
      <SegmentedControl<ThemePresetId>
        value={currentThemeId as ThemePresetId}
        ariaLabel={t('Light/Dark')}
        options={THEME_PRESETS.map((theme) => ({
          id: theme.id,
          label: t(theme.name),
        }))}
        onChange={setThemeId}
      />
    </Field>
  );
}

export const ThemeManager: React.FC<ThemeManagerProps> = ({
  currentThemeId,
  setThemeId,
}) => {
  const { t } = useLanguage();

  return (
    <div className="g2-settings-page-root is-theme-manager">
      <SettingsPageShell>
        <SettingsPageHeader
          isModalStyle
          icon="palette"
          title={t('Workspace Theme Configurator')}
          description={t('Customize the developer workspace environment with cohesive colors, borders, shadows, and eye-friendly presets.')}
        />

        <ThemeAppearanceField currentThemeId={currentThemeId} setThemeId={setThemeId} />

      </SettingsPageShell>
    </div>
  );
};
