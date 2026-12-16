import { describe, expect, it } from 'vitest';
import { isMap, isScalar, parseDocument, stringify } from 'yaml';
import { parseFrontmatter } from './markdownFrontmatter';
import { G2_LIVE_DIST_JS } from '../testSupport/g2LiveDistTestReference';

const start = G2_LIVE_DIST_JS.indexOf('function UU(');
const end = G2_LIVE_DIST_JS.indexOf('const Ntt=', start);
if (start < 0 || end < 0) throw new Error('2.4.0 Frontmatter source not found');
const native = new Function('Ott', 'Av', 'Yo', 'Ftt',
  G2_LIVE_DIST_JS.slice(start, end) + ';return Dtt',
)(parseDocument, isMap, isScalar, stringify);

describe('2.4.0 metadata', () => {
  it.each(['', '{}', 'title: test', 'n: 0\nb: false\nempty: ""\nnull:',
    'tags: [one, true, 0, null, ""]', 'obj: {key: value}\nempty: []\nnested: [[a]]',
    'a: 1\na: 2', '1: key', '? [a,b]\n: value', 'a: !unsupported test', 'a: &ref [one]\nb: *ref',
    '- list', 'string', 'title: [unfinished', 'a: |\n  first\n  second', 'date: 2026-09-30', 'a: ' + 'x'.repeat(65534),
  ])('matches native core-schema / source fallback', source => {
    expect(parseFrontmatter(source)).toEqual(native(source));
  });
});
