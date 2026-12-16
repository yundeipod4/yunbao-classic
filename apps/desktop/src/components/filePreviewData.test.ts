import { describe, expect, it } from 'vitest';
import { formatPreviewJson, parsePreviewCsv } from './filePreviewData';

describe('read-only structured file preview', () => {
  it('parses CSV records rather than physical lines, preserving empty cells and quoted content', () => {
    expect(parsePreviewCsv('\uFEFFname,detail,\r\nA,"one, two\r\nthree ""quoted""",\r\n').rows)
      .toEqual([['name', 'detail', ''], ['A', 'one, two\r\nthree "quoted"', '']]);
    expect(parsePreviewCsv('a,b\n\n,,').rows).toEqual([['a', 'b'], [''], ['', '', '']]);
    expect(parsePreviewCsv('')).toMatchObject({ rows: [], truncated: false });
  });
  it('bounds rows and columns without silently claiming a complete preview', () => {
    expect(parsePreviewCsv(Array(200).fill('a,b').join('\n') + '\n')).toMatchObject({ truncated: false });
    const rows = parsePreviewCsv(Array(201).fill('a,b').join('\n'));
    expect(rows.rows).toHaveLength(200);
    expect(rows.truncated).toBe(true);
    const columns = parsePreviewCsv(Array(101).fill('a').join(','));
    expect(columns.rows[0]).toHaveLength(100);
    expect(columns.truncated).toBe(true);
  });
  it.each(['a,"unterminated', 'a,b"c', 'a,"b"oops'])('reports malformed CSV rather than inventing cells: %s', value => {
    expect(parsePreviewCsv(value).error).toBeTruthy();
  });
  it('formats JSON without rounding numbers, reordering numeric keys or discarding duplicate keys', () => {
    const raw = '{"2":9007199254740993,"1":1e+99,"2":-0,"text":"a,\\\"b", "empty":[]}';
    expect(formatPreviewJson(raw)).toEqual({ text: '{\n  "2": 9007199254740993,\n  "1": 1e+99,\n  "2": -0,\n  "text": "a,\\\"b",\n  "empty": []\n}' });
    expect(formatPreviewJson('{"nested":[{},[true,null]]}').text)
      .toBe('{\n  "nested": [\n    {},\n    [\n      true,\n      null\n    ]\n  ]\n}');
  });
  it('retains invalid JSON verbatim with an explicit diagnostic', () => {
    expect(formatPreviewJson('{wrong')).toMatchObject({ text: '{wrong', error: expect.any(String) });
  });
});
