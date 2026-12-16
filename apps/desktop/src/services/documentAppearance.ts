import { FONT_SCALE_TO_PX, type AppFontSize } from './fontSizePreference';
import type { ThemePresetId } from './themeApi';

/**
 * Apply the workbench appearance contract to the DOM scope that also owns
 * React portals. The returned cleanup restores the exact previous inline
 * state, which keeps dev HMR and embedded-window remounts deterministic.
 */
export function applyDocumentAppearance(
  appearanceRoot: HTMLElement,
  fontSize: AppFontSize,
  platform: string,
  colorScheme: ThemePresetId,
): () => void {
  const previousFontScale = appearanceRoot.dataset.fontScale;
  const previousLegacyFontSize = appearanceRoot.dataset.fontSize;
  const previousPlatform = appearanceRoot.dataset.platform;
  const previousColorScheme = appearanceRoot.dataset.colorScheme;
  const previousBaseFontSize = appearanceRoot.style.getPropertyValue('--base-ui-font-size');

  appearanceRoot.dataset.fontScale = fontSize;
  delete appearanceRoot.dataset.fontSize;
  appearanceRoot.dataset.platform = platform;
  appearanceRoot.dataset.colorScheme = colorScheme;
  appearanceRoot.style.setProperty('--base-ui-font-size', `${FONT_SCALE_TO_PX[fontSize]}px`);

  return () => {
    if (previousFontScale) appearanceRoot.dataset.fontScale = previousFontScale;
    else delete appearanceRoot.dataset.fontScale;
    if (previousLegacyFontSize) appearanceRoot.dataset.fontSize = previousLegacyFontSize;
    else delete appearanceRoot.dataset.fontSize;
    if (previousPlatform) appearanceRoot.dataset.platform = previousPlatform;
    else delete appearanceRoot.dataset.platform;
    if (previousColorScheme) appearanceRoot.dataset.colorScheme = previousColorScheme;
    else delete appearanceRoot.dataset.colorScheme;
    if (previousBaseFontSize) {
      appearanceRoot.style.setProperty('--base-ui-font-size', previousBaseFontSize);
    } else {
      appearanceRoot.style.removeProperty('--base-ui-font-size');
    }
  };
}
