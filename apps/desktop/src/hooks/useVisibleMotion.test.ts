import { afterEach, describe, expect, it, vi } from 'vitest';
import { useVisibleMotion } from './useVisibleMotion';

const lifecycle = vi.hoisted(() => ({ setup: undefined as undefined | (() => () => void), setEnabled: vi.fn() }));
vi.mock('react', () => ({
  useState: () => [false, lifecycle.setEnabled],
  useEffect: (setup: () => () => void) => { lifecycle.setup = setup; },
}));
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

describe('visible CSS motion policy', () => {
  it('stops on hidden/reduced motion, resumes when visible, and removes listeners', () => {
    const page = Object.assign(new EventTarget(), { hidden: false });
    const preference = Object.assign(new EventTarget(), { matches: false });
    const removePage = vi.spyOn(page, 'removeEventListener');
    const removePreference = vi.spyOn(preference, 'removeEventListener');
    const matchMedia = vi.fn(() => preference);
    vi.stubGlobal('document', page);
    vi.stubGlobal('window', { matchMedia });

    expect(useVisibleMotion()).toBe(false); // Initial static artwork is never blank.
    const cleanup = lifecycle.setup!();
    expect(matchMedia).toHaveBeenCalledWith('(prefers-reduced-motion: reduce)');
    expect(lifecycle.setEnabled).toHaveBeenLastCalledWith(true);
    page.hidden = true;
    page.dispatchEvent(new Event('visibilitychange'));
    expect(lifecycle.setEnabled).toHaveBeenLastCalledWith(false);
    page.hidden = false;
    preference.matches = true;
    page.dispatchEvent(new Event('visibilitychange'));
    expect(lifecycle.setEnabled).toHaveBeenLastCalledWith(false);
    preference.matches = false;
    preference.dispatchEvent(new Event('change'));
    expect(lifecycle.setEnabled).toHaveBeenLastCalledWith(true);

    cleanup();
    expect(removePage).toHaveBeenCalledWith('visibilitychange', expect.any(Function));
    expect(removePreference).toHaveBeenCalledWith('change', expect.any(Function));
    lifecycle.setEnabled.mockClear();
    page.dispatchEvent(new Event('visibilitychange'));
    preference.dispatchEvent(new Event('change'));
    expect(lifecycle.setEnabled).not.toHaveBeenCalled();
  });
});
