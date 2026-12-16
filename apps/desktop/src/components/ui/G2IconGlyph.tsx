import type { SVGProps } from 'react';

import directDistPresentationAbi from '../../uiContract/directDistPresentationAbi.generated.json';
import { MARKDOWN_CODE_ICONS } from './markdownCodeIcons';
import uiIcons from './uiIcons.json';

// The reference sets semantic slots and optical sizes, never the artwork.
export const DIRECT_DIST_ICON_REGISTRY = directDistPresentationAbi.javascript.iconRegistry;

type DirectDistCssRule = {
  readonly scope: string;
  readonly selector: string;
  readonly declarations: Readonly<Record<string, string>>;
};

function directDistRootPixelToken(name: '--p-ic-sm' | '--p-ic-md' | '--p-ic-lg'): number {
  const rules = directDistPresentationAbi.css.rules as readonly DirectDistCssRule[];
  const value = [...rules]
    .reverse()
    .find((rule) => (
      rule.scope === 'global'
      && rule.selector === ':root'
      && typeof rule.declarations[name] === 'string'
    ))
    ?.declarations[name];
  const pixels = value?.endsWith('px') ? Number.parseFloat(value) : Number.NaN;
  if (!Number.isFinite(pixels)) {
    throw new Error(`Direct-dist Presentation ABI is missing ${name}`);
  }
  return pixels;
}

export const DIRECT_DIST_ICON_SIZES = Object.freeze({
  small: directDistRootPixelToken('--p-ic-sm'),
  medium: directDistRootPixelToken('--p-ic-md'),
  large: directDistRootPixelToken('--p-ic-lg'),
});

type DirectDistIconName = keyof typeof DIRECT_DIST_ICON_REGISTRY;
const ICONS = {
  ...uiIcons,
  ...MARKDOWN_CODE_ICONS,
} satisfies Record<DirectDistIconName | keyof typeof uiIcons | keyof typeof MARKDOWN_CODE_ICONS, {
  source: string;
  glyph: string;
  viewBox: string;
  body: string;
}>;

export type G2IconName = keyof typeof ICONS;
export const G2_ICON_BODIES = Object.freeze(Object.fromEntries(
  Object.entries(ICONS).map(([name, icon]) => [name, icon.body]),
)) as Readonly<Record<G2IconName, string>>;

// Static reviewed primitives only. Keep the wrapper stable so streaming text
// does not replace SVG nodes, restart animations or invalidate history layout.
const G2_ICON_MARKUP = Object.fromEntries(
  Object.entries(G2_ICON_BODIES).map(([name, body]) => [name, { __html: body }]),
) as Record<G2IconName, { __html: string }>;

export type G2IconGlyphProps = Omit<SVGProps<SVGSVGElement>, 'dangerouslySetInnerHTML' | 'height' | 'width'> & {
  name: G2IconName;
  size: number;
};

export function G2IconGlyph({ name, size, ...props }: G2IconGlyphProps) {
  const icon = ICONS[name];
  return (
    <svg
      {...props}
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox={icon.viewBox}
      fill="none"
      data-icon-source={icon.source}
      data-icon-glyph={icon.glyph}
      data-g2-icon-name={name}
      dangerouslySetInnerHTML={G2_ICON_MARKUP[name]}
    />
  );
}
