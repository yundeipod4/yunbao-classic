import { describe, expect, it } from 'vitest';
import {
  extractImagePathsFromDispatch,
  findPathCandidates,
  isImageWorkspacePath,
  isBinaryWorkspacePath,
  isLargePreviewContent,
  stripPathPunctuation,
  resolveMessagePath,
  parseMessageFileTarget,
} from './workspacePathLinks';

describe('workspacePathLinks', () => {
  it('keeps same-path revision conflicts ambiguous but deduplicates repeated reads of the same immutable source', () => {
    const skillRead = { key:'exact/research',path:'/same/workflows.md',readAt:'2026-11-10',declaredVersion:null,bodyCharacters:10,
      source:'registered_skill_file' as const,nativeRevision:{capabilityId:'research',revision:1,contentHash:'original'} };
    const first = {path:skillRead.path,toolId:'read1',skillRead,skillSource:{executionId:'earlier',invocationId:'member',sequence:3}};
    const second = {...first,toolId:'read2',skillSource:{...first.skillSource,sequence:4}};
    expect(resolveMessagePath('workflows.md','/work',[first,second]).kind).toBe('skill-source');
    expect(resolveMessagePath('workflows.md','/work',[first,{...second,skillRead:{...skillRead,nativeRevision:{...skillRead.nativeRevision,revision:2,contentHash:'changed'}}}]).kind).toBe('ambiguous');
    expect(resolveMessagePath('workflows.md','/work',[first,{path:first.path,toolId:'file-read'}]).kind).toBe('ambiguous');
  });
  it('keeps an exact method receipt separate from workspace paths and refuses same-name guesses', () => {
    const target = { executionId: 'original', invocationId: 'member', sequence: 8 };
    const method = { path: '/native/revisions/1/payload/references/workflows.md', toolId: 'read', skillSource: target };
    expect(resolveMessagePath('workflows.md', '/work', [method])).toEqual({ kind: 'skill-source', path: method.path, target });
    expect(resolveMessagePath('workflows.md', '/work', [method, { path: '/work/workflows.md', toolId: 'other' }]).kind).toBe('ambiguous');
    expect(resolveMessagePath('unknown.md', '/work', [method]).kind).toBe('cwd-assumed');
  });
  it('resolves only unique execution evidence and labels cwd assumptions', () => {
    const evidence = [{path:'/work/a/report.md',toolId:'a'}, {path:'/work/b/report.md',toolId:'b'}];
    expect(resolveMessagePath('a/report.md','/work',evidence)).toEqual({kind:'tool-evidence',...evidence[0]});
    expect(resolveMessagePath('report.md','/work',evidence)).toEqual({kind:'ambiguous',candidates:evidence.map(item=>item.path)});
    expect(resolveMessagePath('missing.md','/work',evidence)).toEqual({kind:'cwd-assumed',path:'/work/missing.md'});
    expect(resolveMessagePath('/other/report.md','/work',evidence)).toEqual({kind:'cwd-assumed',path:'/other/report.md'});
    for (const target of ['', '../report.md', '~/report.md', 'https://host/report.md']) {
      expect(resolveMessagePath(target,'/work',evidence)).toEqual({kind:'cwd-assumed',path:target});
    }
    expect(resolveMessagePath('A/report.md','C:\\work',[{path:'C:\\work\\a\\REPORT.md',toolId:'win'}]))
      .toEqual({kind:'tool-evidence',path:'C:\\work\\a\\REPORT.md',toolId:'win'});
  });
  it('bounds scanning cost for long words without removing paths or changing offsets', () => {
    const word = 'a'.repeat(40_000);
    const line = `${word} 中文：src/main.ts，../docs/plan.md /tmp/report.txt .env`;
    const started = performance.now();
    const hits = findPathCandidates(line);
    const elapsed = performance.now() - started;
    expect(hits.map((hit) => stripPathPunctuation(hit.raw))).toEqual([
      'src/main.ts', '../docs/plan.md', '/tmp/report.txt', '.env',
    ]);
    for (const hit of hits) expect(line.slice(hit.start, hit.end)).toBe(hit.raw);
    // A generous regression ceiling, not a browser frame-time claim (old path: >1.5s).
    expect(elapsed).toBeLessThan(500);
  });

  it('does not turn URI fragments into workspace paths', () => {
    expect(findPathCandidates('https://example.com/a.ts file:///tmp/a.ts mcp://server/report.json')).toEqual([]);
  });

  it('does not mistake slash terminology for files and retains complete Unicode paths', () => {
    const path = '.clutch/artifacts/任务卡片工程链-沉淀指令-优化版.md';
    const line = `PV/UV Linux/Windows I/O HTTP/1.1；见 ${path} 和 /用户/资料/报告.pdf，src/工具.ts`;
    const hits = findPathCandidates(line);
    expect(hits.map(hit => hit.raw)).toEqual([path, '/用户/资料/报告.pdf', 'src/工具.ts']);
    for (const hit of hits) expect(line.slice(hit.start, hit.end)).toBe(hit.raw);
    expect(findPathCandidates('abc.json.invalid')).toEqual([]);
    expect(findPathCandidates('C:\\项目\\结果.txt ~/project ./src ../docs src/components/').map(hit => hit.raw))
      .toEqual(['C:\\项目\\结果.txt', '~/project', './src', '../docs', 'src/components/']);
  });

  it('strips punctuation while retaining a resolvable workspace path', () => {
    expect(stripPathPunctuation('./foo.ts,')).toBe('foo.ts');
    expect(stripPathPunctuation('src/a.tsx)')).toBe('src/a.tsx');
  });

  it('finds relative paths and bare filenames in terminal output', () => {
    const line = 'Edited src/components/Button.tsx and also Button.tsx,';
    const hits = findPathCandidates(line).map((hit) => stripPathPunctuation(hit.raw));

    expect(hits).toContain('src/components/Button.tsx');
    expect(hits).toContain('Button.tsx');
    expect(findPathCandidates('data.csv').map(hit => hit.raw)).toEqual(['data.csv']);
  });

  it('extracts image attachments once and leaves text files separate', () => {
    const prompt = [
      '[Image analysis for .clutch/attachments/1784877032089.png]',
      '[file: .clutch/attachments/1784877032089.png]',
      '@.clutch/attachments/1784877032089.png',
    ].join('\n');

    expect(isImageWorkspacePath('.clutch/attachments/a.png')).toBe(true);
    expect(extractImagePathsFromDispatch(prompt, ['notes.md'])).toEqual([
      '.clutch/attachments/1784877032089.png',
    ]);
  });

  it('guards the file preview from very large content', () => {
    expect(isLargePreviewContent('short')).toBe(false);
    expect(isLargePreviewContent('x'.repeat(500 * 1024))).toBe(true);
  });

  it('classifies Office, PDF, archive, and image outputs before text rendering', () => {
    expect(isBinaryWorkspacePath('report.docx')).toBe(true);
    expect(isBinaryWorkspacePath('sheet.xlsx')).toBe(true);
    expect(isBinaryWorkspacePath('slides.pptx')).toBe(true);
    expect(isBinaryWorkspacePath('paper.pdf')).toBe(true);
    expect(isBinaryWorkspacePath('archive.zip')).toBe(true);
    expect(isBinaryWorkspacePath('diagram.png')).toBe(true);
    expect(isBinaryWorkspacePath('src/App.tsx')).toBe(false);
  });
});

describe('message file target syntax', () => {
  it('reads explicit Chinese line citations without inventing files from shorthand or changing literal Markdown targets', () => {
    const source = '挂载未核（references/workflows.md第47行）；退出见 training.log第4行；同文件第33行，brief第3行。';
    const hits = findPathCandidates(source);
    expect(hits.map(hit => hit.raw)).toEqual(['references/workflows.md第47行', 'training.log第4行']);
    expect(hits.map(hit => parseMessageFileTarget(hit.raw))).toEqual([
      { path: 'references/workflows.md', line: 47 }, { path: 'training.log', line: 4 },
    ]);
    for (const hit of hits) expect(source.slice(hit.start, hit.end)).toBe(hit.raw);
    expect(parseMessageFileTarget('报告.md第47行', true)).toEqual({ path: '报告.md第47行' });
    expect(parseMessageFileTarget('report.md第0行')).toEqual({ path: 'report.md第0行' });
    expect(parseMessageFileTarget('report.md第47行备注')).toEqual({ path: 'report.md第47行备注' });
    expect(parseMessageFileTarget('第47行')).toEqual({ path: '第47行' });
  });
  it.each([
    ['report.pdf', {path:'report.pdf'}],
    ['report.docx', {path:'report.docx'}],
    ['LICENSE', {path:'LICENSE'}],
    ['src/a.ts:42', {path:'src/a.ts',line:42}],
    ['src/a.ts:42:7', {path:'src/a.ts',line:42}],
    ['src/a.ts#L42', {path:'src/a.ts',line:42}],
    ['src/a.ts#L42-L48', {path:'src/a.ts',line:42}],
    ['src/a.ts#section', {path:'src/a.ts'}],
    ['src/a.ts?raw=1', {path:'src/a.ts'}],
    ['file%23L42', {path:'file#L42'}],
    ['file%3A42', {path:'file:42'}],
    ['file%29', {path:'file)'}],
    ['folder/a%20b(1).md', {path:'folder/a b(1).md'}],
    ['<a b.md>', {path:'a b.md'}],
    ['a/100%.md', {path:'a/100%.md'}],
    ['C:%5cwork%5ca.ts:42', {path:'C:\\work\\a.ts',line:42}],
  ])('parses Markdown %s before decoding', (source, expected) => {
    expect(parseMessageFileTarget(source as string,true)).toEqual(expected);
  });
  it.each(['https://example.com/a.ts:42','//cdn/a.ts','#section','?q=2','mailto:a@b.c','note:report.md','kimi-code://skill/foo'])('keeps %s out of file navigation', source => {
    expect(parseMessageFileTarget(source,true)).toBeNull();
  });
  it('keeps prose location ranges and offsets complete without decoding literal bytes', () => {
    const source='src/a.ts:42 C:\\work\\file.ts#L42 @src/b.ts:7:2 a/%20.md:2';
    const hits=findPathCandidates(source);
    expect(hits.map(item=>item.raw)).toEqual(['src/a.ts:42','C:\\work\\file.ts#L42','@src/b.ts:7:2','a/%20.md:2']);
    for(const hit of hits) expect(source.slice(hit.start,hit.end)).toBe(hit.raw);
    expect(parseMessageFileTarget('a/%20.md:2')).toEqual({path:'a/%20.md',line:2});
    expect(resolveMessagePath('note:report.md','/work',[])).toEqual({kind:'cwd-assumed',path:'/work/note:report.md'});
  });
});
