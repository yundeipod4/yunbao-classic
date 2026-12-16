import { describe, expect, it } from 'vitest';
import { applyDocumentAppearance } from './documentAppearance';

function appearanceRootStub() {
  const values = new Map<string, string>([['--existing', '#111111']]);
  const root = {
    dataset: { fontScale: 'large', platform: 'macos' } as DOMStringMap,
    style: {
      getPropertyValue: (property: string) => values.get(property) ?? '',
      setProperty: (property: string, value: string) => {
        values.set(property, value);
      },
      removeProperty: (property: string) => {
        const previous = values.get(property) ?? '';
        values.delete(property);
        return previous;
      },
    },
  } as unknown as HTMLElement;
  return { root, values };
}

describe('document appearance scope', () => {
  it('shares typography and theme tokens with portal surfaces and restores them', () => {
    const { root, values } = appearanceRootStub();
    const cleanup = applyDocumentAppearance(root, 'medium', 'web', 'dark');

    expect(root.dataset.fontScale).toBe('medium');
    expect(root.dataset.fontSize).toBeUndefined();
    expect(root.dataset.platform).toBe('web');
    expect(root.dataset.colorScheme).toBe('dark');
    expect(values.get('--base-ui-font-size')).toBe('14px');

    cleanup();

    expect(root.dataset.fontScale).toBe('large');
    expect(root.dataset.platform).toBe('macos');
    expect(root.dataset.colorScheme).toBeUndefined();
    expect(values.has('--base-ui-font-size')).toBe(false);
    expect(values.get('--existing')).toBe('#111111');
  });
});
