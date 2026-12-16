import { describe, expect, it } from 'vitest';
import { parseMarkdownBlocks } from '../services/markdownBlocks';

it('uses legal fence indentation and info strings consistently with the render guard', () => {
  expect(parseMarkdownBlocks('paragraph\n    ```js\nx').every(block => block.type === 'text')).toBe(true);
  expect(parseMarkdownBlocks('```bad`info\nx').every(block => block.type === 'text')).toBe(true);
  expect(parseMarkdownBlocks('```js\nx\n    ```\ny\n```')[0]).toMatchObject({type:'code',code:'x\n    ```\ny\n',closed:true});
});

describe('parseMarkdownBlocks（#56 批次A 块解析器）', () => {
  it('纯文本 → 单个 text 块', () => {
    const blocks = parseMarkdownBlocks('你好\n第二行');
    expect(blocks).toEqual([{ type: 'text', text: '你好\n第二行' }]);
  });

  it('代码围栏：语言/内容/closed', () => {
    const blocks = parseMarkdownBlocks('前文\n```python\nprint(1)\n```\n后文');
    expect(blocks).toEqual([
      { type: 'text', text: '前文' },
      { type: 'code', lang: 'python', code: 'print(1)\n', closed: true },
      { type: 'text', text: '后文' },
    ]);
  });

  it('未闭合代码围栏（流式中）closed=false', () => {
    const blocks = parseMarkdownBlocks('```js\nconst a = 1;');
    expect(blocks).toEqual([{ type: 'code', lang: 'js', code: 'const a = 1;', closed: false }]);
  });

  it('波浪线代码围栏与反引号围栏使用同一 code 块', () => {
    expect(parseMarkdownBlocks('前文\n~~~js\nconst a = 1;\n~~~\n后文')).toEqual([
      { type: 'text', text: '前文' },
      { type: 'code', lang: 'js', code: 'const a = 1;\n', closed: true },
      { type: 'text', text: '后文' },
    ]);
  });

  it('波浪线代码流式未闭合时保留原文和 closed=false', () => {
    expect(parseMarkdownBlocks('~~~js\nconst a =')).toEqual([
      { type: 'code', lang: 'js', code: 'const a =', closed: false },
    ]);
  });

  it.each(['~', '`'])('代码围栏只接受同字符且足够长的结束标记：%s', (marker) => {
    const other = marker === '~' ? '`' : '~';
    const body = ['const a = 1;', other.repeat(4), marker.repeat(3), 'after'];
    const md = [marker.repeat(4) + 'js', ...body, marker.repeat(5)].join('\n');
    expect(parseMarkdownBlocks(md)).toEqual([
      { type: 'code', lang: 'js', code: body.join('\n') + '\n', closed: true },
    ]);
  });

  it('波浪线 note 标签是普通代码，不扩大云宝笔记写入协议', () => {
    expect(parseMarkdownBlocks('~~~note:方案.md\n# 标题\n~~~')).toEqual([
      { type: 'code', lang: 'note:方案.md', code: '# 标题\n', closed: true },
    ]);
  });

  it('quoted note examples keep their complete code info instead of activating the write protocol', () => {
    expect(parseMarkdownBlocks('```note:example.md|base-sha256=new\n# Evidence\n```', { noteBlocks: false })).toEqual([
      { type: 'code', lang: 'note:example.md|base-sha256=new', code: '# Evidence\n', closed: true },
    ]);
  });

  it.each(['\n', '\r\n'])('普通围栏保留复制内容的末尾换行并规范 CRLF：%j', (eol) => {
    const code = ['const a = 1;  ', '', ''];
    expect(parseMarkdownBlocks(['```js', ...code, '```'].join(eol))).toEqual([
      { type: 'code', lang: 'js', code: code.join('\n') + '\n', closed: true },
    ]);
  });

  it.each(['', '\n', '\n\n'])('未闭合普通围栏不补写或吞掉尾部字节：%j', (tail) => {
    expect(parseMarkdownBlocks('```js\nconst a = 1;  ' + tail)).toEqual([
      { type: 'code', lang: 'js', code: 'const a = 1;  ' + tail, closed: false },
    ]);
  });

  it('空围栏不因结束标记生成换行内容', () => {
    expect(parseMarkdownBlocks('```js\n```')).toEqual([
      { type: 'code', lang: 'js', code: '', closed: true },
    ]);
  });

  it('note 围栏：filename 解析 + 内容', () => {
    const blocks = parseMarkdownBlocks('```note:方案.md\n# 标题\n正文\n```');
    expect(blocks).toEqual([
      {
        type: 'note',
        filename: '方案.md',
        content: '# 标题\n正文',
        closed: true,
        protocolVersion: 1,
        baseSha256: undefined,
        unambiguous: true,
      },
    ]);
  });

  it('v2 note 用四反引号保留完整正文、精确路径和版本基线', () => {
    const sha = 'a'.repeat(64);
    const md = [
      `\`\`\`\`note:归档/方案.md|base-sha256=${sha}`,
      '# 方案',
      '```ts',
      'const complete = true;',
      '```',
      '代码块后的正文仍须保留',
      '````',
    ].join('\n');
    const blocks = parseMarkdownBlocks(md);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({
      type: 'note',
      filename: '归档/方案.md',
      closed: true,
      protocolVersion: 2,
      baseSha256: sha,
      unambiguous: true,
    });
    const note = blocks[0] as Extract<ReturnType<typeof parseMarkdownBlocks>[0], { type: 'note' }>;
    expect(note.content).toContain('const complete = true;');
    expect(note.content).toContain('代码块后的正文仍须保留');
  });

  it('note 裸标签（无文件名）', () => {
    const blocks = parseMarkdownBlocks('```note\n内容\n```');
    expect(blocks[0]).toMatchObject({ type: 'note', filename: '', closed: true });
  });

  it('⭐ note 内嵌代码块不被内层 ``` 截断（云宝实测坑回归）', () => {
    const md = '```note:代码笔记.md\n# 笔记\n```cpp\nint main() {}\n```\n尾部内容\n```';
    const blocks = parseMarkdownBlocks(md);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({ type: 'note', filename: '代码笔记.md', closed: true });
    const note = blocks[0] as Extract<ReturnType<typeof parseMarkdownBlocks>[0], { type: 'note' }>;
    expect(note.content).toContain('int main() {}');
    expect(note.content).toContain('尾部内容'); // 内层结束后仍属 note
  });

  it('note 未闭合（流式中）closed=false', () => {
    const blocks = parseMarkdownBlocks('```note:草稿.md\n写到一半');
    expect(blocks[0]).toMatchObject({ type: 'note', closed: false });
  });

  it('GFM 表格：表头/对齐/行', () => {
    const md = '| 名称 | 数量 | 价格 |\n|:---|:---:|---:|\n| A | 1 | 9.9 |\n| B | 2 | 19 |';
    const blocks = parseMarkdownBlocks(md);
    expect(blocks).toEqual([
      {
        type: 'table',
        source: md,
        headers: ['名称', '数量', '价格'],
        aligns: ['left', 'center', 'right'],
        rows: [
          ['A', '1', '9.9'],
          ['B', '2', '19'],
        ],
      },
    ]);
  });

  it('表格转义竖线留在原单元格，不能错列或丢掉后面的内容', () => {
    const md = [
      String.raw`| Name\|kind | Value |`,
      '| --- | --- |',
      String.raw`| x \| y | z |`,
      '| `a\\|b` | code |',
      String.raw`| x \\| y | z |`,
      String.raw`| x \\\| y | z |`,
      String.raw`| escaped at end | tail\|`,
    ].join('\n');
    expect(parseMarkdownBlocks(md)).toEqual([{
      type: 'table',
      source: md,
      headers: ['Name|kind', 'Value'],
      aligns: ['left', 'left'],
      rows: [
        ['x | y', 'z'],
        ['`a|b`', 'code'],
        [String.raw`x \| y`, 'z'],
        [String.raw`x \\| y`, 'z'],
        ['escaped at end', 'tail|'],
      ],
    }]);
  });

  it('没有外侧竖线的表格仍保留空单元格', () => {
    expect(parseMarkdownBlocks('Name | Value\n--- | ---\nx |\n| y |')).toEqual([{
      type: 'table',
      source: 'Name | Value\n--- | ---\nx |\n| y |',
      headers: ['Name', 'Value'],
      aligns: ['left', 'left'],
      rows: [['x', ''], ['y', '']],
    }]);
  });

  it('分隔线 --- / *** 独立行', () => {
    const blocks = parseMarkdownBlocks('上\n---\n下\n***\n尾');
    expect(blocks.map((b) => b.type)).toEqual(['text', 'divider', 'text', 'divider', 'text']);
  });

  it('表格分隔行不会被误判成 divider（含 | 走表格）', () => {
    const md = '| a | b |\n|---|---|\n| 1 | 2 |';
    const blocks = parseMarkdownBlocks(md);
    expect(blocks).toHaveLength(1);
    expect(blocks[0].type).toBe('table');
  });

  it('编号列表保留序号与子块归属，note 内的列表不变成交互卡片', () => {
    const md = '1. 选项一\n2. 选项二\n```note:x.md\n1. 笔记里的列表\n2. 不该变卡片\n```';
    const blocks = parseMarkdownBlocks(md);
    expect(blocks[0]).toMatchObject({ type: 'list', kind: 'ordered', items: [
      { ordinal: 1, content: '选项一', children: '' }, { ordinal: 2, content: '选项二', children: '' },
    ] });
    expect(blocks[1]).toMatchObject({ type: 'note', content: '1. 笔记里的列表\n2. 不该变卡片' });
  });

  it('tasks/docs 围栏兜底为 code 块（UI 后续批次升级）', () => {
    const blocks = parseMarkdownBlocks('```docs\n/tmp/a.md\n```');
    expect(blocks[0]).toMatchObject({ type: 'code', lang: 'docs', closed: true });
  });

  it.each(['\n', '\r\n'])('source ranges retain exact offsets through table and code transitions: %j', newline => {
    const chunks = ['Intro', 'selected | value', '--- | ---', '', '```js', 'value()', '```', 'tail'];
    const source = chunks.join(newline);
    const blocks = parseMarkdownBlocks(source, {sourceRanges: true});
    expect(blocks.map(block => block.type)).toEqual(['text', 'table', 'text', 'code', 'text']);
    expect(blocks[1].sourceRange).toEqual({start: source.indexOf('selected'), end: source.indexOf('--- | ---') + '--- | ---'.length + newline.length});
    expect(blocks[3].sourceRange).toEqual({start: source.indexOf('```js'), end: source.indexOf('tail')});
    expect(blocks[4].sourceRange).toEqual({start: source.indexOf('tail'), end: source.length});
  });

  it('same-line math and prose have separate non-overlapping source ranges', () => {
    const source = '$$x$$ selected\nnext';
    expect(parseMarkdownBlocks(source, {sourceRanges: true})).toEqual([
      {type: 'math', content: 'x', source: '$$x$$', sourceRange: {start: 0, end: 5}},
      {type: 'text', text: ' selected\nnext', sourceRange: {start: 5, end: source.length}},
    ]);
  });
});
