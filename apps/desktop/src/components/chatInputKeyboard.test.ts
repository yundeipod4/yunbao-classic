import { describe, expect, it } from 'vitest';
import { shouldSubmitChatOnEnter } from '../components/chatInputKeyboard';

describe('shouldSubmitChatOnEnter', () => {
  it('submits on plain Enter', () => {
    expect(
      shouldSubmitChatOnEnter(
        { key: 'Enter', shiftKey: false, altKey: false, ctrlKey: false, metaKey: false },
        false,
      ),
    ).toBe(true);
  });

  it('does not submit on Shift+Enter', () => {
    expect(
      shouldSubmitChatOnEnter(
        { key: 'Enter', shiftKey: true, altKey: false, ctrlKey: false, metaKey: false },
        false,
      ),
    ).toBe(false);
  });

  it('does not submit while IME composing', () => {
    expect(
      shouldSubmitChatOnEnter(
        { key: 'Enter', shiftKey: false, altKey: false, ctrlKey: false, metaKey: false },
        true,
      ),
    ).toBe(false);
  });
});

describe('isImeEnter (WKWebView compositionend→keydown 时序护栏)', () => {
  it('flags isComposing / keyCode 229', async () => {
    const { isImeEnter } = await import('../components/chatInputKeyboard');
    expect(isImeEnter({ isComposing: true, keyCode: 13 })).toBe(true);
    expect(isImeEnter({ isComposing: false, keyCode: 229 })).toBe(true);
  });

  it('flags Enter that lands within 60ms of compositionend (Safari order)', async () => {
    const { isImeEnter, setCompositionEndAtForTests } = await import(
      '../components/chatInputKeyboard'
    );
    setCompositionEndAtForTests(1000);
    expect(isImeEnter({ isComposing: false, keyCode: 13 }, 1030)).toBe(true);
    expect(isImeEnter({ isComposing: false, keyCode: 13 }, 1200)).toBe(false);
    setCompositionEndAtForTests(Number.NEGATIVE_INFINITY);
  });
});
