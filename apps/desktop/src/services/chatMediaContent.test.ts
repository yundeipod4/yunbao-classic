import { describe, expect, it } from 'vitest';
import {
  BINARY_PLACEHOLDER,
  parseChatContent,
  parseChatTextForDisplay,
} from './chatMediaContent';

describe('chat media parsing', () => {
  it('keeps normal markdown and media markers', () => {
    const parsed = parseChatContent(
      '这是正文 [image: data:image/png;base64,abc] [video: https://example.com/a.mp4]',
    );

    expect(parsed.hasBinaryPayload).toBeFalsy();
    expect(parsed.text).toBe('这是正文');
    expect(parsed.images).toEqual([
      { alt: 'Attached screenshot', src: 'data:image/png;base64,abc' },
    ]);
    expect(parsed.videos).toEqual([
      { src: 'https://example.com/a.mp4', title: 'Generated video' },
    ]);
  });

  it('leaves Markdown images in source order for the shared G2 Markdown renderer', () => {
    const source = '前文\n\n![原图](https://example.com/output.png)\n\n后文';
    const parsed = parseChatContent(source);

    expect(parsed.text).toBe(source);
    expect(parsed.images).toEqual([]);
  });

  it('sanitizes binary payload and blocks direct rendering', () => {
    const corrupted = 'PK\u0003\u0004\u0014\u0008\u0015DocProps';
    const parsed = parseChatContent(corrupted);

    expect(parsed.hasBinaryPayload).toBe(true);
    expect(parsed.binaryHint).toContain('附件');
    expect(parsed.text).toBe(BINARY_PLACEHOLDER);
    expect(parsed.images).toEqual([]);
    expect(parsed.videos).toEqual([]);
  });

  it.each([
    '继续处理。\n\n'.repeat(12),
    '继续处理。\r\n\r\n'.repeat(12),
    '\t中文\t值\n'.repeat(12),
  ])('preserves legitimate Unicode text whitespace: %s', (source) => {
    expect(parseChatTextForDisplay(source)).toEqual({ text: source, hasBinaryPayload: false });
  });

  it('still blocks dense non-whitespace control bytes without a file signature', () => {
    const parsed = parseChatTextForDisplay('文字\u0001\u0002\u0007\u0081'.repeat(12));
    expect(parsed.hasBinaryPayload).toBe(true);
    expect(parsed.text).toBe(BINARY_PLACEHOLDER);
  });

  it('sanitizes plain checker when null bytes exist', () => {
    const parsed = parseChatTextForDisplay('A\0B\0C');

    expect(parsed.hasBinaryPayload).toBe(true);
    expect(parsed.text).toBe(BINARY_PLACEHOLDER);
  });

  it('sanitizes fallback-replacement binary-like text', () => {
    const parsed = parseChatTextForDisplay('PK\u0003\u0004\u0014\u0008��DOC\u0000\u0015\u0000');

    expect(parsed.hasBinaryPayload).toBe(true);
    expect(parsed.text).toBe(BINARY_PLACEHOLDER);
  });

  it('sanitizes PDF-like binary text', () => {
    const parsed = parseChatTextForDisplay('%PDF-1.7\\n%ÿÿÿÿ\\n1 0 obj<< /Type/Catalog >>');

    expect(parsed.hasBinaryPayload).toBe(true);
    expect(parsed.text).toBe(BINARY_PLACEHOLDER);
    expect(parsed.binaryHint).toContain('附件');
  });
});

it('retains repeated image positions in the message just as they were sent', () => {
  const image = 'data:image/png;base64,YQ==';
  expect(parseChatContent(`[image: ${image}]\n[image: ${image}]\ncompare both`).images.map(item => item.src))
    .toEqual([image, image]);
});

it('preserves image attachments and questions about PDF signatures', () => {
  const source = '这张图里的 %PDF-1.7 标记是什么意思？';
  const image = 'data:image/png;base64,YQ==';
  const parsed = parseChatContent(`[image: ${image}]\n${source}`);
  expect(parsed.text).toBe(source);
  expect(parsed.images.map(item => item.src)).toEqual([image]);
});
