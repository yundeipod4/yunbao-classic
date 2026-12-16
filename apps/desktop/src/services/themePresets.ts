import type { ThemePresetId } from './themeApi';

export interface ThemePreset {
  id: ThemePresetId;
  name: string;
  description: string;
}

export const THEME_PRESETS: ThemePreset[] = [
  {
    id: 'light',
    name: 'Light',
    description: 'Use the fixed G2 light appearance.',
  },
  {
    id: 'dark',
    name: 'Dark',
    description: 'Use the fixed G2 dark appearance.',
  },
  {
    id: 'system',
    name: 'System',
    description: 'Follow the macOS light or dark appearance.',
  },
];
