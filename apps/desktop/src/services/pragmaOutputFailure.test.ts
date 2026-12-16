import { describe, expect, it } from 'vitest';
import { pragmaOutputFailure } from './pragmaOutputFailure';

describe('native output failure disclosure', () => {
  it('keeps Unicode, whitespace, embedded separators and the whole attempted output', () => {
    const output = '😀\n  原文\nRaw output:\n末尾  ';
    const length = Array.from(output).length;
    const message = `Final answer exceeds 5 characters (including punctuation and whitespace). Actual length: ${length} characters. Shorten by at least ${length - 5} characters.`;
    const error = JSON.stringify([{ code: 'custom', message, path: [] }]) + '\nRaw output:\n' + output;
    expect(pragmaOutputFailure(error)).toEqual({ output, summary: `回答为 ${length} 字，超过 5 字限制。可在当前任务中继续调整。` });
  });
  it.each(['connection failed', '[malformed]\nRaw output:\nlong text',
    'Final answer exceeds 180 characters.\nRaw output:\nshort',
    'Final answer exceeds 5 characters. Actual length: 100 characters. Shorten by at least 95 characters.\nRaw output:\nshort text',
    JSON.stringify([{ code: 'custom', path: ['nested'], message: 'Final answer exceeds 5 characters.' }]) + '\nRaw output:\nlong text',
  ])('leaves unrecognized or incomplete evidence intact: %s', error => {
    expect(pragmaOutputFailure(error)).toBeNull();
  });
});
