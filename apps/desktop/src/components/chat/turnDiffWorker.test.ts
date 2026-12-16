import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

// Exercise the actual published worker body, including newline/limit behavior.
const source = readFileSync(new URL('./turnDiff.worker.js', import.meta.url), 'utf8');
function diff(before: string, after: string) {
  let result: any;
  const self = { onmessage: (_: any) => {}, postMessage: (value: any) => { result = value; } };
  runInNewContext(source, { self });
  self.onmessage({ data: { before, after } });
  return result;
}
describe('fixed Kimi 2.2 worker', () => {
  it('retains line numbers, blanks and final-newline differences', () => {
    expect(diff('one\n\nold\n', 'one\n\nnew\n').lines).toEqual([
      {type:'context',text:'one',oldNo:1,newNo:1},
      {type:'context',text:'',oldNo:2,newNo:2},
      {type:'del',text:'old',oldNo:3},
      {type:'add',text:'new',newNo:3},
    ]);
    expect(diff('one', 'one\n').lines.map((line: any) => line.type)).toEqual(['del', 'add']);
    expect(diff('', '').lines).toEqual([]);
  });
  it('handles inputs rejected by the old quadratic cell budget and bounds large diffs', () => {
    const before = Array.from({length:2000}, (_, index) => `line ${index}`).join('\n');
    expect(diff(before, `${before}\nnew`).lines.at(-1)).toMatchObject({type:'add',text:'new'});
    expect(diff('x\n'.repeat(20001), '').unavailable.reason).toBe('line_limit');
  });
});
