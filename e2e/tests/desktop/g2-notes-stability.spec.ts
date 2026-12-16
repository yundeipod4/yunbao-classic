import { createHash } from 'node:crypto';
import { expect, test, type Page, type Route } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { extname, resolve } from 'node:path';
import { G2_LIVE_DIST_ROOT, G2_LIVE_DIST_MANIFEST } from '../../../apps/desktop/src/testSupport/g2LiveDistTestReference';
import { checkProductTypography } from '../../helpers/productTypography';

const revision = (content: string) => createHash('sha256').update(content).digest('hex');
const noteSnapshot = (content: string) => ({ content, sha256: revision(content) });

const base = process.env.NOTES_FIXTURE_URL ?? 'http://127.0.0.1:3000';
test.setTimeout(30_000);

for (const theme of ['light', 'dark'] as const) test(`notes typography follows all four shared preferences: ${theme}`, async ({ page }, info) => {
  const state = await notesApi(page);
  state.body['A.md'] = 'CURRENT A\n\n正文与 Agent 0123\n\n**粗体 Strong**\n\n`code 0123`';
  await mount(page, theme);
  const editor = await checkProductTypography(page, theme, [{ selector: '.cm-content', offset: 0, reading: true }]);
  await page.getByRole('tab', { name: '预览', exact: true }).click();
  const preview = await checkProductTypography(page, theme, [{ selector: '.notes-markdown-preview p', offset: 0, reading: true }]);
  await page.setViewportSize({ width: 438, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await info.attach('notes-typography.json', { body: JSON.stringify({ editor, preview }, null, 2), contentType: 'application/json' });
  await page.screenshot({ path: info.outputPath('notes-xlarge.png') });
});

async function mount(page: Page, theme = 'light', companion: boolean | 'real' | 'feed' = false, tabCount = 1, authoring = false, fromLibrary = false) {
  page.on('pageerror', error => console.error('Notes fixture page error:', error.message));
  page.on('requestfailed', request => console.error('Notes fixture failed request:', request.url(), request.failure()?.errorText));
  page.on('response', response => { if (response.status() >= 400) console.error('Notes fixture HTTP:', response.status(), response.url()); });
  const entry = await (await page.request.get(`${base}/src/main.tsx`)).text();
  const reactUrl = entry.match(/from "([^"]*\/react\.js[^"]*)"/)?.[1];
  const reactDomUrl = entry.match(/from "([^"]*\/react-dom_client\.js[^"]*)"/)?.[1];
  expect(reactUrl).toBeTruthy();
  expect(reactDomUrl).toBeTruthy();
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.route('**/notes-fixture', route => route.fulfill({
    contentType: 'text/html; charset=utf-8',
    body: `<!doctype html><html data-color-scheme="${theme}"><meta charset="utf-8"><body>
      <div id="sample" style="height:100vh;display:flex;flex-direction:column"></div><script type="module">
      import RefreshRuntime from '/@react-refresh';
      RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};
      window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
      await import('/src/index.css');
      const {default:React}=await import(${JSON.stringify(reactUrl)});
      const {createRoot}=(await import(${JSON.stringify(reactDomUrl)})).default;
      const {LanguageProvider}=await import('/src/components/LanguageContext.tsx');
      const {NotesMode}=await import('/src/components/NotesMode.tsx');
      window.authoringSelections=[];
      const {ChatInputBar}=await import('/src/components/ChatInputBar.tsx');
      ${companion === 'feed' ? `
      const {ChatFeed}=await import('/src/components/ChatFeed.tsx');
      const {canonicalSnapshotForMessages}=await import('/src/testSupport/canonicalProjectionFixtures.ts');
      const {projectChatFeedState}=await import('/src/components/chatFeedProjection.ts');
      const messages=Array.from({length:24},(_,i)=>({id:'message-'+i,agent:i%2?'云宝助手':'User',
        text:'陪写阅读位置 '+i+'\\n\\n'+('这是用于检查阅读位置的独立测试正文。'.repeat(12)),timestamp:'2026-10-23T10:00:00Z'}));
      const projection=projectChatFeedState(canonicalSnapshotForMessages(messages,'idle',{run_id:'note-run-0'}));
      window.openedCompanionFiles=[];
      function Companion(){const [value,setValue]=React.useState(projection);
        window.updateCompanion=(messages,status)=>setValue(projectChatFeedState(canonicalSnapshotForMessages(messages,status,{run_id:'note-run-0'})));
        return React.createElement(ChatFeed,{projection:value,sessionRunId:'note-run-0',workspacePath:'fixture',
          workspaceAuthorized:true,dockPositioning:'absolute',onOpenWorkspaceFile:path=>window.openedCompanionFiles.push(path),
          onSendMessage:()=>{window.sentNotes.push('unexpected');return false;},onPermissionModeChange:()=>{},onDismissSlashNotice:()=>{}});}
      ` : ''}
      window.companionActions=[];window.noteReferences=[];
      window.sentNotes=[];
      const root=createRoot(document.getElementById('sample'));window.unmountNotes=()=>root.unmount();
      root.render(React.createElement(LanguageProvider,null,
        React.createElement('div',{className:'g2-app-root'},React.createElement('div',
          {className:'g2-app-overlay is-notes yunbao-notes-enter'},
          React.createElement(NotesMode,{initialPath:${fromLibrary ? 'null' : "'A.md'"},standalone:true,
            onReferenceToMain:note=>window.noteReferences.push(note),
            ...(${authoring}?{onCreateExpertFromSelection:selection=>window.authoringSelections.push(selection)}:{}),
            ...(${Boolean(companion)}?{chatPane:${companion === 'real'
              ? `React.createElement(ChatInputBar,{notesMode:true,currentRunId:'note-run-0',isRunning:false,isPlainLlmChat:true,
                permissionMode:'full',onPermissionModeChange:()=>{},onDismissSlashNotice:()=>{},
                onSendMessage:(text,attachments)=>{window.sentNotes.push({text,attachments});return false;}})`
              : companion === 'feed' ? `React.createElement(Companion)`
              : "React.createElement('div',{'data-testid':'companion-content'},'原陪写内容')"},
              chatTabs:Array.from({length:${tabCount}},(_,i)=>'note-run-'+i),activeTabId:'note-run-0',
              onNewTab:()=>window.companionActions.push('new'),
              onCloseTab:id=>window.companionActions.push(id)}:{})})))));
      </script></body></html>`,
  }));
  if (process.env.G2_TEST_PRODUCTION_CSS === '1') {
    const index = readFileSync(resolve(process.cwd(), '../apps/desktop/dist/index.html'), 'utf8');
    const css = index.match(/href="\.\/(assets\/index-[^"]+\.css)"/)![1];
    await page.route('**/src/index.css', route => route.fulfill({
      contentType: 'text/javascript',
      body: `const style=document.createElement('style');style.textContent=${JSON.stringify(readFileSync(resolve(process.cwd(), '../apps/desktop/dist', css), 'utf8'))};document.head.append(style);`,
    }));
  }
  await page.goto(`${base}/notes-fixture`);
  if (!fromLibrary) await expect(page.locator('.cm-content')).toContainText('CURRENT A');
  await page.locator('.g2-app-overlay.is-notes').evaluate(async node => {
    await Promise.all(node.getAnimations().map(animation => animation.finished));
  });
}

function createNotesState() {
  return {
    body: { 'A.md': 'CURRENT A', 'B.md': 'CURRENT B' } as Record<string, string>,
    contexts: [] as { filename: string; content: string }[],
    writes: [] as string[],
    writeBodies: [] as { path: string; content: string; allow_empty?: boolean }[],
    restore: undefined as Route | undefined,
    preview: undefined as Route | undefined,
    holdPreview: false,
    holdNoteRead: false,
    noteRead: undefined as Route | undefined,
    holdList: false,
    holdRenameList: false,
    list: undefined as Route | undefined,
    restores: 0,
    deleted: false,
    autoTitle: false,
    rejectWrite: false,
    holdWrite: false,
    write: undefined as Route | undefined,
    exports: [] as string[],
    knowledge: [] as string[],
    generated: [] as { markdown: string; title: string; mode: string }[],
    dropped: undefined as Route | undefined,
    renames: [] as { path: string; title: string }[],
    placements: [] as { path: string }[],
    rejectRename: false,
    holdRename: false,
    renameResponse: undefined as Route | undefined,
    proposals: [] as Record<string, string>[],
    proposalResult: { kind: 'replace', text: '修改后的正文😀' } as Record<string, string>,
    holdProposal: false,
    proposal: undefined as Route | undefined,
  };
}

async function notesApi(page: Page, sharedState?: ReturnType<typeof createNotesState>) {
  const state = sharedState ?? createNotesState();
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url()), path = url.pathname;
    if (path === '/api/preferences/language') return route.fulfill({ json: { active_language: 'zh' } });
    if (path.startsWith('/api/yunbao/task-notes/')) return route.fulfill({ json: { document: null } });
    if (path === '/api/yunbao/annotations/settings') return route.fulfill({ json: { retention_days: 0 } });
    if (path === '/api/yunbao/annotations') return route.fulfill({ json: { annotations: [] } });
    if (path === '/api/models/config') return route.fulfill({ json: { active_model_id: 'chosen', models: [
      { id: 'chosen', name: '本次模型', available: true, model_kind: 'chat' },
      { id: 'other', name: '另一个模型', available: true, model_kind: 'chat' },
    ] } });
    if (path === '/api/yunbao/notes/propose-edit') {
      state.proposals.push(route.request().postDataJSON());
      if (state.holdProposal) { state.proposal = route; return; }
      return route.fulfill({ json: state.proposalResult });
    }
    if (path === '/api/workspace/notes/create') {
      const { title, content } = route.request().postDataJSON();
      const path = title + '.md'; state.body[path] = content;
      return route.fulfill({ json: { path, name: title } });
    }
    if (path === '/api/workspace/notes/read-paths') { state.dropped = route; return; }
    if (path === '/api/workspace/note/rename') {
      const data = route.request().postDataJSON(); state.renames.push(data);
      if (state.rejectRename) return route.fulfill({ status: 500, json: { detail: { message: 'rename rejected' } } });
      if (!state.body[data.path]) return route.fulfill({ status: 404, json: { detail: { message: 'stale path' } } });
      state.body[data.title + '.md'] = state.body[data.path]; delete state.body[data.path];
      if (state.holdRename) { state.renameResponse = route; return; }
      return route.fulfill({ json: { path: data.title + '.md' } });
    }
    if (path === '/api/workspace/notes') {
      if (state.deleted && state.holdList) { state.list = route; return; }
      if (state.holdRenameList && (state.body['保存后的标题.md'] || state.renames.length)) { state.list = route; return; }
      return route.fulfill({ json: { notes: Object.keys(state.body).map(path => ({
        path, abs_path: '/fixture-notes/'+path, name: path.slice(0, -3), mtime: 1, preview: state.body[path], folder: '',
      })), folders: [] } });
    }
    if (path === '/api/workspace/note') {
      if (route.request().method() === 'POST') {
        const { path, content, base_sha256 } = route.request().postDataJSON();
        if (base_sha256 !== revision(state.body[path] ?? "")) return route.fulfill({ status: 409, json: { detail: { code: "note_revision_conflict", message: "笔记已被修改" } } });
        state.writeBodies.push(route.request().postDataJSON());
        if (state.rejectWrite) return route.fulfill({ status: 500, json: { detail: { message: 'fixture disk failed' } } });
        state.writes.push(path); state.body[path] = content;
        if (state.holdWrite) { state.write = route; return; }
        if (state.autoTitle && path === 'A.md') {
          state.body['保存后的标题.md'] = content; delete state.body[path];
          return route.fulfill({ json: { path: '保存后的标题.md', mtime: 2, sha256: revision(state.body['保存后的标题.md']) } });
        }
        return route.fulfill({ json: { path, mtime: 2, sha256: revision(content) } });
      }
      if (state.holdNoteRead) { state.noteRead = route; return; }
      return route.fulfill({ json: noteSnapshot(state.body[url.searchParams.get('path')!]) });
    }
    if (path === '/api/workspace/note/export') state.exports.push(route.request().postDataJSON().path);
    if (path === '/api/yunbao/notes/obsidian') state.knowledge.push(route.request().postDataJSON().path);
    if (path === '/api/yunbao/artifact/generate') {
      state.generated.push(route.request().postDataJSON());
      return route.fulfill({ json: { job_id: 'fixture-job', timeout_sec: 10 } });
    }
    if (path === '/api/yunbao/artifact/job') return route.fulfill({ json: { status: 'done', artifact: { id: 'fixture-artifact' } } });
    if (path === '/api/workspace/note/versions') return route.fulfill({ json: {
      versions: [{ id: '12345', mtime: 12345, chars: 10 }],
    } });
    if (path === '/api/workspace/note/versions/read') {
      if (state.holdPreview) { state.preview = route; return; }
      return route.fulfill({ json: noteSnapshot('OLD A') });
    }
    if (path === '/api/workspace/note/versions/restore') {
      state.restores++; state.restore = route; return;
    }
    if (path === '/api/workspace/note/delete') {
      state.deleted = true; delete state.body['A.md'];
      return route.fulfill({ json: { deleted: true, path: 'A.md' } });
    }
    if (path === '/api/yunbao/notes/context') state.contexts.push(route.request().postDataJSON());
    return route.fulfill({ json: {} });
  });
  return state;
}

test('note preview links resolve the actual target and heading without writing', async ({ page }) => {
  const state = await notesApi(page);
  state.body['A.md'] = 'CURRENT A\n\n[去详情](B.md#详情)\n\n[外部](https://example.com)';
  state.body['B.md'] = 'CURRENT B\r\n\r\n## 详情\r\n目标正文';
  await mount(page);
  await page.getByRole('tab', { name: '预览', exact: true }).click();
  await expect(page.getByRole('link', { name: '外部' })).toHaveAttribute('href', 'https://example.com');
  await page.getByRole('link', { name: '去详情' }).click();
  await expect(page.locator('.cm-content')).toContainText('目标正文');
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe('## 详情');
  expect(state.writes).toEqual([]);
});

test('note heading links support same-note repeat choices and missing targets', async ({ page }) => {
  const state = await notesApi(page);
  state.body['A.md'] = 'CURRENT A\n\n[跳转](#详情)\n\n[缺失](missing.md)\n\n## 详情\n甲\n\n## 详情\n乙';
  await mount(page);
  await page.getByRole('tab', { name: '预览', exact: true }).click();
  await page.getByRole('link', { name: '缺失' }).click();
  await expect(page.getByText('笔记「missing.md」不存在或已移动；未按同名替换。')).toBeVisible();
  await page.getByRole('link', { name: '跳转' }).click();
  await expect(page.getByRole('dialog', { name: '选择笔记位置' })).toBeVisible();
  await page.getByRole('button', { name: '详情 · 第 10 行', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe('## 详情');
  expect(state.writes).toEqual([]);
});

for (const source of ['same', 'changed', 'missing', 'cancelled'] as const) test(`note material keeps its snapshot while checking source: ${source}`, async ({ page }) => {
  const state = await notesApi(page);
  await mount(page, 'light', 'real');
  await page.evaluate(() => {
    (window as any).openedNoteSources = [];
    window.addEventListener('yunbao:open-note-annotation', event => (window as any).openedNoteSources.push((event as CustomEvent).detail));
  });
  await page.locator('.cm-content').click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.getByRole('button', { name: '问选段', exact: true }).click();
  await page.locator('.g2-attachment-chip[data-kind="note"] .g2-attachment-name').click();
  if (source === 'changed') state.body['A.md'] = '现在已经改变';
  if (source === 'missing') delete state.body['A.md'];
  if (source === 'cancelled') state.holdNoteRead = true;
  await page.getByRole('button', { name: '核对当前来源' }).click();
  if (source === 'cancelled') {
    await expect.poll(() => Boolean(state.noteRead)).toBe(true);
    await page.keyboard.press('Escape');
    await state.noteRead!.fulfill({ json: noteSnapshot('CURRENT A') });
    await expect(page.getByRole('dialog')).toHaveCount(0);
  } else {
    await expect(page.getByRole('dialog').locator('pre')).toHaveText('CURRENT A');
    if (source === 'missing') await expect(page.getByRole('alert')).toContainText('来源路径已不存在或已移动');
    else {
      await expect(page.getByRole('dialog').getByRole('status')).toContainText(source === 'same' ? '文字与材料一致' : '当前内容与材料不同');
      await page.getByRole('button', { name: '打开当前笔记', exact: true }).click();
      expect(await page.evaluate(() => (window as any).openedNoteSources)).toEqual([{ path: 'A.md' }]);
    }
  }
  if (source === 'missing' || source === 'cancelled') expect(await page.evaluate(() => (window as any).openedNoteSources)).toEqual([]);
  expect(state.writes).toEqual([]);
});

test('bare note titles require choosing among same-name catalog entries', async ({ page }) => {
  const state = await notesApi(page);
  state.body['A.md'] = 'CURRENT A\n\n[选择目标](B)';
  state.body['Archive/B.md'] = 'CURRENT ARCHIVED B';
  await page.route('**/api/workspace/notes', route => route.fulfill({ json: { notes: Object.keys(state.body).map(path => ({
    path, name: path.split('/').at(-1)!.slice(0, -3), mtime: 1, preview: '', folder: '',
  })), folders: [] } }));
  await mount(page);
  await page.getByRole('tab', { name: '预览', exact: true }).click();
  await page.getByRole('link', { name: '选择目标' }).click();
  await expect(page.getByRole('dialog')).toContainText('B.md');
  await page.getByRole('dialog').getByRole('button', { name: 'Archive/B.md', exact: true }).click();
  await expect(page.locator('.cm-content')).toHaveText('CURRENT ARCHIVED B');
  expect(state.writes).toEqual([]);
});

test('a changed note does not reuse offsets from an open heading choice', async ({ page }) => {
  const state = await notesApi(page);
  state.body['A.md'] = 'CURRENT A\n\n[跳转](#详情)\n\n## 详情\n甲\n\n## 详情\n乙';
  await mount(page);
  await page.getByRole('tab', { name: '预览', exact: true }).click();
  await page.getByRole('link', { name: '跳转' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  state.body['A.md'] = '新的外部正文';
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('yunbao:note-changed', { detail: { path: 'A.md', reveal: true } })));
  await expect(page.locator('.cm-content')).toHaveText('新的外部正文');
  await page.getByRole('dialog').getByRole('button', { name: '详情 · 第 8 行', exact: true }).click();
  await expect(page.getByText('正文已变化，请重新点击标题链接后选择位置。')).toBeVisible();
  expect(state.writes).toEqual([]);
});

test('same-note source activation leaves preview and selects only after the editor exists', async ({ page }) => {
  await notesApi(page); await mount(page);
  await page.getByRole('tab', { name: '预览', exact: true }).click();
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('yunbao:locate-note-annotation', {
    detail: { path: 'A.md', rangeStart: 0, rangeEnd: 7 },
  })));
  await expect(page.locator('.cm-content')).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe('CURRENT');
});

test('inline edit previews without writing and accepts one undoable autosave', async ({ page }) => {
  const state = await notesApi(page); await mount(page);
  await page.locator('.cm-content').click(); await page.keyboard.press('ControlOrMeta+a');
  await page.getByRole('button', { name: '原位编辑', exact: true }).click();
  await page.getByRole('textbox', { name: '修改要求' }).fill('保留事实，精简');
  await page.getByRole('button', { name: '生成建议', exact: true }).click();
  await expect(page.getByTestId('note-edit-proposal')).toHaveText('修改后的正文😀');
  expect(state.writes).toEqual([]);
  expect(state.proposals[0]).toMatchObject({ model_id: 'chosen', path: 'A.md', mode: 'replace', selection: 'CURRENT A' });
  await page.getByRole('button', { name: '接受修改', exact: true }).click();
  await expect(page.locator('.cm-content')).toHaveText('修改后的正文😀');
  await expect.poll(() => state.body['A.md']).toBe('修改后的正文😀');
  await page.locator('.cm-content').click(); await page.keyboard.press('ControlOrMeta+z');
  await expect(page.locator('.cm-content')).toHaveText('CURRENT A');
  await expect.poll(() => state.body['A.md']).toBe('CURRENT A');
});

for (const action of ['cancel', 'stop', 'external-change']) test(`inline edit ignores a late response after ${action}`, async ({ page }) => {
  const state = await notesApi(page); state.holdProposal = true; await mount(page);
  await page.locator('.cm-content').click(); await page.keyboard.press('ControlOrMeta+a');
  await page.getByRole('button', { name: '原位编辑', exact: true }).click();
  await page.getByRole('textbox', { name: '修改要求' }).fill('简化');
  await page.getByRole('button', { name: '生成建议', exact: true }).click();
  await expect.poll(() => Boolean(state.proposal)).toBe(true);
  if (action === 'cancel') await page.getByRole('button', { name: '取消', exact: true }).click();
  else if (action === 'stop') await page.getByRole('button', { name: '停止生成', exact: true }).click();
  else {
    state.body['A.md'] = 'EXTERNALLY CHANGED';
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('yunbao:note-changed', { detail: { path: 'A.md', reveal: true } })));
    await expect(page.getByRole('alert')).toContainText('已变化');
  }
  await state.proposal!.fulfill({ json: state.proposalResult });
  await expect(page.getByRole('button', { name: '接受修改', exact: true })).toHaveCount(0);
  expect(state.writes).toEqual([]);
  await expect(page.locator('.cm-content')).toHaveText(action === 'external-change' ? 'EXTERNALLY CHANGED' : 'CURRENT A');
});

test('inline edit preserves CRLF around the selected duplicate and restores it with undo', async ({ page }) => {
  const state = await notesApi(page);
  state.body['A.md'] = 'CURRENT A\r\n同段😀\r\n同段😀\r\n尾';
  await mount(page);
  // Select the second duplicate using the actual CM view's UTF-16 positions.
  await page.locator('.cm-editor').evaluate(async node => {
    const { EditorView } = await import('/node_modules/.vite/deps/@codemirror_view.js');
    const view = EditorView.findFromDOM(node)!;
    const from = view.state.doc.toString().lastIndexOf('同段😀');
    view.dispatch({ selection: { anchor: from, head: from + '同段😀'.length } });
  });
  await page.getByRole('button', { name: '原位编辑', exact: true }).click();
  await page.getByRole('textbox', { name: '修改要求' }).fill('只改第二段');
  await page.getByRole('button', { name: '生成建议', exact: true }).click();
  await expect(page.getByTestId('note-edit-proposal')).toBeVisible();
  expect(state.proposals[0]).toMatchObject({ before: 'CURRENT A\r\n同段😀\r\n', selection: '同段😀', after: '\r\n尾' });
  await page.getByRole('button', { name: '接受修改', exact: true }).click();
  await expect.poll(() => state.body['A.md']).toBe('CURRENT A\r\n同段😀\r\n修改后的正文😀\r\n尾');
  await page.locator('.cm-content').click(); await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => state.body['A.md']).toBe('CURRENT A\r\n同段😀\r\n同段😀\r\n尾');
});

test('CRLF note multiline formatting retains the original separator and valid editor range', async ({ page }) => {
  const state = await notesApi(page); state.body['A.md'] = 'CURRENT A\r\n第二行😀'; await mount(page);
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await page.locator('.cm-content').click(); await page.keyboard.press('ControlOrMeta+a');
  await page.getByRole('button', { name: '粗体', exact: true }).click();
  await expect.poll(() => state.body['A.md']).toBe('**CURRENT A\r\n第二行😀**');
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => state.body['A.md']).toBe('CURRENT A\r\n第二行😀');
  expect(errors).toEqual([]);
});

test('inline edit empty replacement is an explicit deletion, not an empty response', async ({ page }) => {
  const state = await notesApi(page); state.proposalResult.text = ''; await mount(page);
  await page.locator('.cm-content').click(); await page.keyboard.press('ControlOrMeta+a');
  await page.getByRole('button', { name: '原位编辑', exact: true }).click();
  await page.getByRole('textbox', { name: '修改要求' }).fill('删除这一段');
  await page.getByRole('button', { name: '生成建议', exact: true }).click();
  await expect(page.getByText('删除整个选段，未选中内容保持。')).toBeVisible();
  expect(state.writes).toEqual([]);
  await page.getByRole('button', { name: '接受删除', exact: true }).click();
  await expect.poll(() => state.body['A.md']).toBe('');
  expect(state.writeBodies[0]).toEqual({ path: 'A.md', content: '', base_sha256: revision('CURRENT A'), allow_empty: true });
  await page.locator('.cm-content').click(); await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => state.body['A.md']).toBe('CURRENT A');
  expect(state.writeBodies.at(-1)!.allow_empty).toBeUndefined();
});

test('inline edit save failure retains the accepted editor draft for retry', async ({ page }) => {
  const state = await notesApi(page); state.rejectWrite = true; await mount(page);
  await page.locator('.cm-content').click(); await page.keyboard.press('ControlOrMeta+a');
  await page.getByRole('button', { name: '原位编辑', exact: true }).click();
  await page.getByRole('textbox', { name: '修改要求' }).fill('精简');
  await page.getByRole('button', { name: '生成建议', exact: true }).click();
  await page.getByRole('button', { name: '接受修改', exact: true }).click();
  await expect(page.getByText('保存失败：fixture disk failed')).toBeVisible();
  await expect(page.locator('.cm-content')).toHaveText('修改后的正文😀');
  expect(state.body['A.md']).toBe('CURRENT A');
  state.rejectWrite = false;
  await page.getByRole('button', { name: '重试保存', exact: true }).click();
  await expect.poll(() => state.body['A.md']).toBe('修改后的正文😀');
});

test('inline edit inserts at the captured cursor and treats IME Enter/Escape as composition', async ({ page }) => {
  const state = await notesApi(page); state.proposalResult = { kind: 'insert', text: ' 插入😀' }; await mount(page);
  await page.locator('.cm-content').click(); await page.keyboard.press('ControlOrMeta+End');
  await page.getByRole('button', { name: '原位编辑', exact: true }).click();
  const input = page.getByRole('textbox', { name: '修改要求' });
  await input.fill('在这里续写');
  await input.evaluate(node => {
    for (const key of ['Enter', 'Escape']) node.dispatchEvent(new KeyboardEvent('keydown', { key, isComposing: true, bubbles: true }));
  });
  expect(state.proposals).toEqual([]);
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.getByRole('button', { name: '生成建议', exact: true }).click();
  await page.getByRole('button', { name: '接受修改', exact: true }).click();
  await expect.poll(() => state.body['A.md']).toBe('CURRENT A 插入😀');
});

test('inline edit clarification and model changes never write until acceptance', async ({ page }) => {
  const state = await notesApi(page); state.proposalResult = { kind: 'clarify', question: '写给谁？' }; await mount(page);
  await page.locator('.cm-content').click(); await page.keyboard.press('ControlOrMeta+a');
  await page.getByRole('button', { name: '原位编辑', exact: true }).click();
  await page.getByRole('textbox', { name: '修改要求' }).fill('简洁');
  await page.getByRole('button', { name: '生成建议', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('写给谁');
  await expect(page.getByRole('button', { name: '接受修改', exact: true })).toHaveCount(0);
  await page.getByRole('textbox', { name: '修改要求' }).fill('简洁，给客户');
  state.proposalResult = { kind: 'replace', text: '客户用语' };
  await page.getByRole('button', { name: '重新生成', exact: true }).click();
  await expect(page.getByTestId('note-edit-proposal')).toHaveText('客户用语');
  expect(state.proposals[1].instruction).toContain('写给谁');
  await page.getByRole('combobox', { name: '本次编辑模型' }).click();
  await page.getByRole('option', { name: '另一个模型', exact: true }).click();
  await expect(page.getByTestId('note-edit-proposal')).toHaveCount(0);
  await page.getByRole('button', { name: '生成建议', exact: true }).click();
  await expect(page.getByTestId('note-edit-proposal')).toBeVisible();
  expect(state.proposals[2].model_id).toBe('other');
  expect(state.writes).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(page.locator('.cm-content')).toHaveText('CURRENT A');
});

test('inline edit completed proposal becomes stale after an external update', async ({ page }) => {
  const state = await notesApi(page); await mount(page);
  await page.locator('.cm-content').click(); await page.keyboard.press('ControlOrMeta+a');
  await page.getByRole('button', { name: '原位编辑', exact: true }).click();
  await page.getByRole('textbox', { name: '修改要求' }).fill('简洁');
  await page.getByRole('button', { name: '生成建议', exact: true }).click();
  await expect(page.getByTestId('note-edit-proposal')).toBeVisible();
  state.body['A.md'] = 'NEW SOURCE';
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('yunbao:note-changed', { detail: { path: 'A.md', reveal: true } })));
  await expect(page.getByRole('button', { name: '接受修改', exact: true })).toBeDisabled();
  await expect(page.getByTestId('note-edit-proposal')).toHaveText('修改后的正文😀');
  expect(state.writes).toEqual([]);
});

for (const theme of ['light', 'dark']) test(`inline edit remains readable in a narrow large-font dialog: ${theme}`, async ({ page }, info) => {
  await notesApi(page); await mount(page, theme);
  await page.setViewportSize({ width: 438, height: 800 });
  await page.locator('.cm-content').click(); await page.keyboard.press('ControlOrMeta+a');
  await page.getByRole('button', { name: '原位编辑', exact: true }).click();
  await page.getByRole('textbox', { name: '修改要求' }).fill('简洁');
  await page.getByRole('button', { name: '生成建议', exact: true }).click();
  await expect(page.getByTestId('note-edit-proposal')).toBeVisible();
  await checkProductTypography(page, theme as 'light' | 'dark', [{ selector: '.notes-inline-edit__comparison pre', offset: 0, reading: true }]);
  expect(await page.getByRole('dialog').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('note-inline-edit.png') });
});

test('focus writing preserves the companion input instance, selection and material without sending', async ({ page }) => {
  const state = await notesApi(page); await mount(page, 'light', 'real');
  await page.locator('.cm-content').click(); await page.keyboard.press('ControlOrMeta+a');
  await page.getByRole('button', { name: '问选段', exact: true }).click();
  const input = page.locator('.yunbao-composer-input-row textarea');
  await input.fill('未发送的陪写草稿');
  await input.evaluate(node => {
    (window as any).originalCompanionInput = node;
    (node as HTMLTextAreaElement).setSelectionRange(2, 5);
  });
  await page.getByRole('button', { name: '收起云宝陪写' }).click();
  await expect(input).toHaveCount(1);
  await expect(input).toBeHidden();
  await page.getByRole('button', { name: '打开云宝陪写', exact: true }).click();
  await expect(input).toBeVisible();
  expect(await input.evaluate(node => node === (window as any).originalCompanionInput)).toBe(true);
  await expect(input).toHaveValue('未发送的陪写草稿');
  expect(await input.evaluate(node => [(node as HTMLTextAreaElement).selectionStart, (node as HTMLTextAreaElement).selectionEnd])).toEqual([2, 5]);
  await expect(page.locator('.g2-attachment-chip[data-kind="note"]')).toHaveCount(1);
  expect(await page.evaluate(() => (window as any).sentNotes)).toEqual([]);
  expect(state.writes).toEqual([]);
});

test('hidden companion yields find shortcut and preserves the reader position', async ({ page }) => {
  await notesApi(page); await mount(page, 'light', 'feed');
  const host = page.locator('.notes-chat-body .g2-chat-feed-host');
  const pane = host.locator(':scope > section');
  await expect(host).toBeVisible();
  await pane.hover(); await page.mouse.wheel(0, 900);
  await expect.poll(() => pane.evaluate(node => node.scrollTop)).toBeGreaterThan(300);
  // Wait for the actual scroll to settle, not for a guessed layout delay.
  await pane.evaluate(async node => {
    let previous = -1, stable = 0;
    while (stable < 5) {
      await new Promise(requestAnimationFrame);
      stable = node.scrollTop === previous ? stable + 1 : 0; previous = node.scrollTop;
    }
    (window as any).companionTop = node.scrollTop;
    (window as any).companionHost = node.parentElement;
  });
  await page.getByRole('button', { name: '收起云宝陪写' }).click();
  const prevented = await page.evaluate(() => {
    const apple = /Mac|iPhone|iPad/.test(navigator.platform);
    const event = new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', metaKey: apple, ctrlKey: !apple, bubbles: true, cancelable: true });
    document.dispatchEvent(event); return event.defaultPrevented;
  });
  expect(prevented).toBe(false);
  await expect(host.getByRole('search', { includeHidden: true })).toHaveCount(0);
  await page.getByRole('button', { name: '打开云宝陪写', exact: true }).click();
  expect(await host.evaluate(node => node === (window as any).companionHost)).toBe(true);
  await expect.poll(() => pane.evaluate(node => Math.abs(node.scrollTop - (window as any).companionTop))).toBeLessThan(2);
  await page.evaluate(() => {
    const apple = /Mac|iPhone|iPad/.test(navigator.platform);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', metaKey: apple, ctrlKey: !apple, bubbles: true, cancelable: true }));
  });
  await expect(host.getByRole('search')).toBeVisible();
  expect(await page.evaluate(() => (window as any).sentNotes)).toEqual([]);
});

for (const hidden of [false, true]) test(`companion HTML completion respects foreground ownership: hidden=${hidden}`, async ({ page }) => {
  await notesApi(page); await mount(page, 'light', 'feed');
  await page.evaluate(() => (window as any).updateCompanion([
    { id: 'page-request', agent: 'User', text: '生成 HTML 网页并预览' },
  ], 'running'));
  await expect(page.locator('.notes-chat-body')).toContainText('生成 HTML 网页并预览');
  if (hidden) await page.getByRole('button', { name: '收起云宝陪写' }).click();
  await page.evaluate(() => (window as any).updateCompanion([
    { id: 'page-request', agent: 'User', text: '生成 HTML 网页并预览' },
    { id: 'page-result', agent: '云宝助手', text: '已生成测试页面', filesChanged: ['outputs/focus-test.html'] },
  ], 'idle'));
  await expect(page.locator('.notes-chat-body')).toContainText('已生成测试页面');
  // The projection has committed and passive effects have run before observation.
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  expect(await page.evaluate(() => (window as any).openedCompanionFiles)).toEqual(hidden ? [] : ['outputs/focus-test.html']);
  if (hidden) {
    await page.getByRole('button', { name: '打开云宝陪写', exact: true }).click();
    expect(await page.evaluate(() => (window as any).openedCompanionFiles)).toEqual([]);
  }
});

test('large note and library measurement keeps complete selection and responsive proposal controls', async ({ page }, info) => {
  const state = await notesApi(page);
  const body = 'CURRENT A\n' + '这是一段用于量测的长正文🙂。\n'.repeat(10_000) + 'END';
  state.body['A.md'] = body;
  for (let i = 0; i < 1000; i++) state.body[`量测笔记-${i}.md`] = `笔记 ${i}`;
  state.proposalResult = { kind: 'replace', text: body + '\n修改建议' };
  const start = performance.now();
  await mount(page);
  const mountMs = performance.now() - start;
  await page.locator('.cm-content').click(); await page.keyboard.press('ControlOrMeta+a');
  const selectStart = performance.now();
  await page.getByRole('button', { name: '原位编辑', exact: true }).click();
  const instruction = page.getByRole('textbox', { name: '修改要求' });
  await instruction.fill('保留全部内容');
  const selectionPreviewMs = performance.now() - selectStart;
  const proposalStart = performance.now();
  await page.getByRole('button', { name: '生成建议', exact: true }).click();
  await expect(page.getByTestId('note-edit-proposal')).toHaveText(body + '\n修改建议');
  const proposalMs = performance.now() - proposalStart;
  expect(state.proposals[0].selection).toBe(body);
  const inputStart = performance.now();
  await instruction.fill('重新考虑'); await expect(instruction).toHaveValue('重新考虑');
  const inputMs = performance.now() - inputStart;
  await page.getByRole('button', { name: '取消', exact: true }).click();
  expect(state.writes).toEqual([]);
  const browser = await page.evaluate(() => {
    const memory = (performance as Performance & { memory?: { usedJSHeapSize: number; totalJSHeapSize: number } }).memory;
    return { userAgent: navigator.userAgent, heap: memory
      ? { usedJSHeapSize: memory.usedJSHeapSize, totalJSHeapSize: memory.totalJSHeapSize } : null };
  });
  await info.attach('notes-large-measurement.json', { contentType: 'application/json', body: JSON.stringify({
    noteUtf16Length: body.length, libraryCount: Object.keys(state.body).length,
    mountMs, selectionPreviewMs, proposalMs, inputMs, ...browser,
    scope: 'Single synthetic sample, dev assets, mocked local API; not a before/after speedup or native IME measurement.',
  }, null, 2) });
});

test('asking about a long selection preserves its end and only reaches the named companion', async ({ page }) => {
  const state = await notesApi(page);
  const text = 'CURRENT A\n' + '中文🙂'.repeat(800) + '\nEND OF SELECTION';
  state.body['A.md'] = text;
  await mount(page, 'light', 'real');
  const input = page.locator('.yunbao-composer-input-row textarea');
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('yunbao:attach-note-context', {
    detail: { targetRunId: 'another-run', id: 'wrong', name: 'WRONG TARGET', path: 'A.md', content: 'WRONG TARGET' },
  })));
  await expect(input).toHaveValue('');
  await page.locator('.cm-content').click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.getByRole('button', { name: '问选段', exact: true }).click();
  await expect(input).toHaveValue('');
  const chip = page.locator('.g2-attachment-chip[data-kind="note"]');
  await expect(chip).toContainText('A.md · 选段 L1–L3');
  await chip.getByRole('button', { name: 'A.md · 选段 L1–L3', exact: true }).click();
  await expect(page.getByRole('dialog').locator('pre')).toHaveText(text);
  await page.keyboard.press('Escape');
  await input.fill('解释选段');
  await input.press('Enter');
  await expect.poll(() => page.evaluate(() => (window as any).sentNotes.length)).toBe(1);
  const sent = await page.evaluate(() => (window as any).sentNotes[0]);
  expect(sent.attachments[0].content).toBe(text);
  expect(sent.attachments[0].noteSelection).toEqual({ from: 0, to: text.length, lineStart: 1, lineEnd: 3 });
  // Failed submission keeps the original draft, including its complete tail.
  expect(await input.inputValue()).toBe('解释选段');
  await expect(chip).toHaveCount(1);
});

for (const cached of [false, true]) test(`note undo cannot cross documents, cached=${cached}`, async ({ page }) => {
  const state = await notesApi(page); await mount(page);
  if (cached) {
    await page.locator('.notes-tree__item[title="B"]').click();
    await expect(page.locator('.cm-content')).toHaveText('CURRENT B');
    await page.locator('.notes-tree__item[title="A"]').click();
    await expect(page.locator('.cm-content')).toHaveText('CURRENT A');
  }
  await page.locator('.cm-content').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' edited');
  await page.locator('.notes-tree__item[title="B"]').click();
  await expect(page.locator('.cm-content')).toHaveText('CURRENT B');
  await page.locator('.cm-content').click();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.locator('.cm-content')).toHaveText('CURRENT B');
  await page.keyboard.type('own edit');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.locator('.cm-content')).toHaveText('CURRENT B');
  await page.keyboard.press('ControlOrMeta+s');
  await expect.poll(() => state.body['B.md']).toBe('CURRENT B');
});

test('note cold load keeps the old picture read-only and starts a fresh history', async ({ page }) => {
  const state = await notesApi(page); await mount(page);
  await page.locator('.cm-content').fill('A with edits');
  state.holdNoteRead = true;
  await page.locator('.notes-tree__item[title="B"]').click();
  await expect.poll(() => !!state.noteRead).toBe(true);
  await expect(page.locator('.cm-content')).toHaveText('A with edits');
  await page.locator('.cm-content').evaluate(node => (node as HTMLElement).focus());
  await page.keyboard.press('ControlOrMeta+z');
  await page.keyboard.type('must not edit old note');
  await expect(page.locator('.cm-content')).toHaveText('A with edits');
  await state.noteRead!.fulfill({ json: noteSnapshot('CURRENT B') });
  await expect(page.locator('.cm-content')).toHaveText('CURRENT B');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.locator('.cm-content')).toHaveText('CURRENT B');
  expect(state.writes).toEqual(['A.md']);
});

test('same-note rename preserves undo and applied content is one undo step', async ({ page }) => {
  const state = await notesApi(page); await mount(page);
  await page.locator('.cm-content').fill('A edited');
  await page.getByTitle('点击重命名').click();
  await page.locator('.g2-notes-title-rename').fill('Renamed');
  await page.locator('.g2-notes-title-rename').press('Enter');
  await expect(page.getByTitle('点击重命名')).toHaveText('Renamed.md');
  await page.locator('.cm-content').click();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.locator('.cm-content')).toHaveText('CURRENT A');
  await page.keyboard.press('ControlOrMeta+s');
  await expect.poll(() => state.body['Renamed.md']).toBe('CURRENT A');
  state.body['Renamed.md'] = 'AI APPLIED';
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('yunbao:note-changed', { detail: { path: 'Renamed.md', reveal: true } })));
  await expect(page.locator('.cm-content')).toHaveText('AI APPLIED');
  await page.locator('.cm-content').click();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.locator('.cm-content')).toHaveText('CURRENT A');
});

for (const visit of ['same', 'B', 'A-B-A', 'closed']) test(`web file reading keeps its note visit: ${visit}`, async ({ page }) => {
  const state = await notesApi(page); await mount(page);
  await page.evaluate(() => {
    const OriginalReader = window.FileReader;
    (window as any).releaseNoteFile = () => {};
    window.FileReader = class extends OriginalReader {
      readAsText(file: Blob) {
        (window as any).releaseNoteFile = () => super.readAsText(file);
      }
    };
    const data = new DataTransfer();
    data.items.add(new File(['DELAYED TEXT FOR A'], 'drop.txt', { type: 'text/plain' }));
    document.querySelector('.notes-editor-drop-zone')!.dispatchEvent(new DragEvent('drop', {
      bubbles: true, dataTransfer: data,
    }));
  });
  if (visit !== 'same' && visit !== 'closed') {
    await page.locator('.notes-tree__item[title="B"]').click();
    await expect(page.locator('.cm-content')).toHaveText('CURRENT B');
    if (visit === 'A-B-A') {
      await page.locator('.notes-tree__item[title="A"]').click();
      await expect(page.locator('.cm-content')).toHaveText('CURRENT A');
    }
  }
  if (visit === 'closed') await page.evaluate(() => (window as any).unmountNotes());
  await page.evaluate(() => (window as any).releaseNoteFile());
  if (visit === 'closed') {
    await expect(page.locator('.cm-content')).toHaveCount(0);
    expect(state.writes).toEqual([]);
    return;
  }
  if (visit === 'same') await expect(page.locator('.cm-content')).toContainText('DELAYED TEXT FOR A');
  else {
    await expect(page.getByText('笔记已切换，未插入拖入内容，请在目标笔记重新拖入。')).toBeVisible();
    await expect(page.locator('.cm-content')).not.toContainText('DELAYED TEXT FOR A');
    expect(state.writes).toEqual([]);
  }
});

for (const failure of [false, true]) test(`web drop orders the batch and reports read failure: ${failure}`, async ({ page }) => {
  const state = await notesApi(page); await mount(page, 'light', true);
  await page.evaluate(() => {
    const OriginalReader = window.FileReader;
    (window as any).fileReaders = [];
    window.FileReader = class extends OriginalReader {
      readAsText(file: Blob) {
        (window as any).fileReaders.push({ read: () => super.readAsText(file), fail: () => this.dispatchEvent(new Event('error')) });
      }
    };
    const data = new DataTransfer();
    data.items.add(new File(['FIRST'], 'first.txt', { type: 'text/plain' }));
    data.items.add(new File(['SECOND'], 'second.md', { type: 'text/plain' }));
    document.querySelector('.notes-editor-drop-zone')!.dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer: data }));
    (window as any).fileReaders[1].read();
  });
  await expect(page.locator('.cm-content')).toHaveText('CURRENT A');
  await page.evaluate(fail => (window as any).fileReaders[0][fail ? 'fail' : 'read'](), failure);
  if (failure) {
    await expect(page.getByText('插入失败：无法读取 first.txt')).toBeVisible();
    await expect(page.locator('.cm-content')).toHaveText('CURRENT A');
    expect(state.writes).toEqual([]);
  } else await expect(page.locator('.cm-content')).toHaveText('CURRENT AFIRSTSECOND');
});

const notePng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aVy8AAAAASUVORK5CYII=', 'base64');
async function imageApi(page: Page) {
  const uploads: any[] = [];
  await page.route('**/api/workspace/note/image**', route => {
    if (route.request().method() === 'POST') {
      uploads.push(route.request().postDataJSON());
      return route.fulfill({ json: { src: `.attachments/${String(uploads.length).padStart(32, '0')}.png` } });
    }
    return route.fulfill({ contentType: 'image/png', body: notePng });
  });
  return uploads;
}

for (const visit of ['same', 'B', 'closed']) test(`web image drop inserts into originating note only: ${visit}`, async ({ page }) => {
  const state = await notesApi(page); const uploads = await imageApi(page); await mount(page, 'light', true);
  await page.evaluate(() => {
    const OriginalReader = window.FileReader;
    (window as any).imageReceipts = [];
    window.addEventListener('yunbao:attach-images', (event: Event) => (window as any).imageReceipts.push((event as CustomEvent).detail));
    window.FileReader = class extends OriginalReader {
      readAsDataURL(file: Blob) {
        if (file instanceof File) (window as any).releaseImage = () => super.readAsDataURL(file);
        else super.readAsDataURL(file);
      }
    };
    const data = new DataTransfer();
    data.items.add(new File(['synthetic image bytes'], 'image.png', { type: 'image/png' }));
    document.querySelector('.notes-editor-drop-zone')!.dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer: data }));
  });
  if (visit === 'B') {
    await page.locator('.notes-tree__item[title="B"]').click();
    await expect(page.getByText('图片正在插入，请完成后再保存、切换或关闭笔记')).toBeVisible();
    await expect(page.locator('.cm-content')).toHaveText('CURRENT A');
  }
  if (visit === 'closed') await page.evaluate(() => (window as any).unmountNotes());
  await page.evaluate(() => (window as any).releaseImage());
  await expect.poll(() => uploads.length).toBe(1);
  if (visit !== 'closed') {
    await expect(page.locator('.notes-inline-image img')).toBeVisible();
    await expect.poll(() => state.body['A.md']).toContain('![image](.attachments/');
  }
  if (visit === 'B') {
    await page.locator('.notes-tree__item[title="B"]').click();
    await expect(page.locator('.cm-content')).toHaveText('CURRENT B');
  }
  expect(await page.evaluate(() => (window as any).imageReceipts)).toEqual([]);
});

for (const input of ['picker', 'paste', 'native']) test(`note image ${input} displays, previews, saves and reopens`, async ({ page }) => {
  // Packaged WebView permits data/blob images but not the HTTP sidecar origin.
  // Vite's same-origin /api otherwise hides this production-only failure.
  await page.addInitScript(() => {
    document.addEventListener('DOMContentLoaded', () => {
      const policy = document.createElement('meta');
      policy.httpEquiv = 'Content-Security-Policy';
      policy.content = "img-src data: blob:";
      document.head.append(policy);
    });
  });
  const state = await notesApi(page); const uploads = await imageApi(page); await mount(page);
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  if (input === 'picker') {
    await page.getByLabel('选择笔记图片').setInputFiles({ name: '现场.png', mimeType: 'image/png', buffer: notePng });
  } else if (input === 'paste') {
    await page.locator('.cm-content').evaluate((node, bytes) => {
      const data = new DataTransfer();
      data.items.add(new File([new Uint8Array(bytes)], '现场.png', { type: 'image/png' }));
      node.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    }, [...notePng]);
  } else {
    await page.locator('.cm-content').evaluate(node => {
      const rect = node.getBoundingClientRect();
      window.dispatchEvent(new CustomEvent('yunbao:native-file-drop', { detail: {
        type: 'drop', paths: ['/fixture/现场.png'], position: { x: rect.x + 4, y: rect.y + 10 },
      } }));
    });
  }
  await expect(page.locator('.notes-inline-image img')).toBeVisible();
  await expect.poll(() => page.locator('.notes-inline-image img').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1);
  expect(uploads).toHaveLength(1); expect(uploads[0].note).toBe('A.md');
  await page.getByRole('button', { name: '查看图片：现场', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '现场', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('tab', { name: '预览', exact: true }).click();
  await expect(page.locator('.notes-markdown-preview [data-chat-image-state="loaded"]')).toBeVisible();
  await page.locator('.notes-markdown-preview img').click();
  await expect(page.getByRole('dialog', { name: '现场', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect.poll(() => state.body['A.md']).toContain('![现场](.attachments/');
  await page.reload();
  await expect(page.locator('.notes-inline-image img')).toBeVisible();
  expect(errors).toEqual([]);
});

test('note image pending insertion maps through typing and supports one undo', async ({ page }) => {
  await notesApi(page); await imageApi(page); await mount(page);
  await page.locator('.cm-content').click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.evaluate(() => {
    const OriginalReader = window.FileReader;
    window.FileReader = class extends OriginalReader {
      readAsDataURL(file: Blob) {
        if (file instanceof File) (window as any).releaseImage = () => super.readAsDataURL(file);
        else super.readAsDataURL(file);
      }
    };
    const data = new DataTransfer();
    data.items.add(new File(['image'], 'delayed.png', { type: 'image/png' }));
    document.querySelector('.cm-content')!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await page.keyboard.type(' continued');
  await page.evaluate(() => (window as any).releaseImage());
  await expect(page.locator('.cm-content')).toContainText(' continued');
  await expect(page.locator('.notes-inline-image img')).toBeVisible();
  await page.locator('.cm-content').click();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.locator('.notes-inline-image')).toHaveCount(0);
  await expect(page.locator('.cm-content')).toContainText(' continued');
});

test('consecutive image pastes keep order without losing the original text', async ({ page }) => {
  const state = await notesApi(page); const uploads = await imageApi(page); await mount(page);
  await page.locator('.cm-content').evaluate(node => {
    for (const name of ['first.png', 'second.png']) {
      const data = new DataTransfer();
      data.items.add(new File(['image'], name, { type: 'image/png' }));
      node.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    }
  });
  await expect(page.locator('.notes-inline-image img')).toHaveCount(2);
  await expect.poll(() => state.body['A.md']).toContain('![second]');
  expect(state.body['A.md']).toContain('CURRENT A');
  expect(state.body['A.md'].indexOf('![first]')).toBeLessThan(state.body['A.md'].indexOf('![second]'));
  expect(uploads).toHaveLength(2);
});

test('image drop on actual editor does not also import binary as text', async ({ page }) => {
  const state = await notesApi(page); await imageApi(page); await mount(page);
  await page.locator('.cm-content').evaluate(node => {
    const data = new DataTransfer();
    data.items.add(new File(['IMAGE_BYTES_MUST_NOT_BECOME_TEXT'], 'drop.png', { type: 'image/png' }));
    const rect = node.getBoundingClientRect();
    node.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data,
      clientX: rect.x + 5, clientY: rect.y + 8 }));
  });
  await expect(page.locator('.notes-inline-image img')).toHaveCount(1);
  await expect.poll(() => state.body['A.md']).toContain('![drop]');
  expect(state.body['A.md']).not.toContain('IMAGE_BYTES_MUST_NOT_BECOME_TEXT');
  expect(state.body['A.md'].replace(/!\[drop\]\([^)]*\)/, '').replace(/\n/g, '')).toBe('CURRENT A');
});

test('mixed image and text drop retains the requested image position', async ({ page }) => {
  const state = await notesApi(page); await imageApi(page); await mount(page);
  await page.locator('.cm-content').evaluate(node => {
    const OriginalReader = window.FileReader;
    window.FileReader = class extends OriginalReader {
      readAsDataURL(file: Blob) {
        if (file instanceof File) (window as any).releaseImage = () => super.readAsDataURL(file);
        else super.readAsDataURL(file);
      }
    };
    const data = new DataTransfer();
    data.items.add(new File(['image'], 'first.png', { type: 'image/png' }));
    data.items.add(new File(['APPENDED_TEXT'], 'input.txt', { type: 'text/plain' }));
    const rect = node.getBoundingClientRect();
    document.querySelector('.notes-editor-drop-zone')!.dispatchEvent(new DragEvent('drop', {
      bubbles: true, cancelable: true, dataTransfer: data, clientX: rect.x + 1, clientY: rect.y + 8,
    }));
  });
  await expect.poll(() => page.evaluate(() => typeof (window as any).releaseImage)).toBe('function');
  // Let the independently resolved text read/React update settle before image completion.
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.evaluate(() => (window as any).releaseImage());
  await expect.poll(() => state.body['A.md']).toContain('![first]');
  await expect.poll(() => state.body['A.md']).toContain('APPENDED_TEXT');
  expect(state.body['A.md'].indexOf('![first]')).toBeLessThan(state.body['A.md'].indexOf('CURRENT A'));
});

test('image batch preserves successful files around a rejected image and can be retried', async ({ page }) => {
  const state = await notesApi(page); await imageApi(page);
  await page.route('**/api/workspace/note/image', route => {
    const body = route.request().postDataJSON();
    if (body.data_base64 === Buffer.from('invalid').toString('base64')) {
      return route.fulfill({ status: 400, json: { detail: { message: '不支持的图片内容' } } });
    }
    return route.fallback();
  });
  await mount(page);
  const picker = page.getByLabel('选择笔记图片');
  const first = { name: 'first.png', mimeType: 'image/png', buffer: notePng };
  await picker.setInputFiles([first, { name: 'broken.png', mimeType: 'image/png', buffer: Buffer.from('invalid') },
    { name: 'last.png', mimeType: 'image/png', buffer: notePng }]);
  await expect(page.locator('.notes-inline-image img')).toHaveCount(2);
  await expect(page.getByText(/broken.png.*不支持的图片内容/)).toBeVisible();
  await expect.poll(() => state.body['A.md']).toContain('![last]');
  expect(state.body['A.md']).toContain('CURRENT A');
  expect(state.body['A.md'].indexOf('![first]')).toBeLessThan(state.body['A.md'].indexOf('![last]'));
  await picker.setInputFiles(first);
  await expect(page.locator('.notes-inline-image img')).toHaveCount(3);
  await expect.poll(() => state.body['A.md'].match(/!\[first\]/g)?.length).toBe(2);
  await page.reload();
  await expect(page.locator('.notes-inline-image img')).toHaveCount(3);
});

test('clipboard image without MIME is recognized from its filename', async ({ page }) => {
  const state = await notesApi(page); await imageApi(page); await mount(page);
  await page.locator('.cm-content').evaluate((node, bytes) => {
    const data = new DataTransfer();
    data.items.add(new File([new Uint8Array(bytes)], 'clipboard.png'));
    node.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, [...notePng]);
  await expect(page.locator('.notes-inline-image img')).toHaveCount(1);
  await expect.poll(() => state.body['A.md']).toContain('![clipboard]');
});

test('failed slow image does not leave concurrent typing unsaved', async ({ page }) => {
  const state = await notesApi(page); let upload: Route | undefined;
  await imageApi(page);
  await page.route('**/api/workspace/note/image', route => { upload = route; });
  await mount(page);
  await page.getByLabel('选择笔记图片').setInputFiles({ name: 'bad.png', mimeType: 'image/png', buffer: notePng });
  await expect.poll(() => !!upload).toBe(true);
  await page.getByRole('tab', { name: '预览', exact: true }).click();
  await expect(page.getByText('图片正在插入，请稍候再切换预览')).toBeVisible();
  await page.locator('.cm-content').click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type(' KEEP_TYPING');
  // Allow the original 1.2s save debounce to fire while import is pending.
  await page.waitForTimeout(1400);
  expect(state.writes).toEqual([]);
  await upload!.fulfill({ status: 400, json: { detail: { message: '图片内容无效' } } });
  await expect(page.getByText(/bad.png.*图片内容无效/)).toBeVisible();
  await expect.poll(() => state.body['A.md']).toContain('KEEP_TYPING');
  await page.reload();
  await expect(page.locator('.cm-content')).toContainText('KEEP_TYPING');
});

test('image insertion follows an in-flight automatic note rename', async ({ page }) => {
  const state = await notesApi(page); state.holdWrite = true;
  await imageApi(page); let upload: Route | undefined;
  await page.route('**/api/workspace/note/image', route => { upload = route; });
  await mount(page);
  await page.locator('.cm-content').click(); await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type(' KEEP');
  await expect.poll(() => !!state.write).toBe(true);
  await page.getByLabel('选择笔记图片').setInputFiles({ name: 'rename.png', mimeType: 'image/png', buffer: notePng });
  state.holdWrite = false;
  state.body['Renamed.md'] = state.body['A.md']; delete state.body['A.md'];
  await state.write!.fulfill({ json: { path: 'Renamed.md', mtime: 2, sha256: revision(state.body['Renamed.md']) } });
  await expect(page.locator('.notes-editor-title-button')).toContainText('Renamed');
  await expect.poll(() => !!upload).toBe(true);
  expect(upload!.request().postDataJSON().note).toBe('Renamed.md');
  await upload!.fulfill({ json: { src: '.attachments/00000000000000000000000000000001.png' } });
  await expect(page.locator('.notes-inline-image img')).toHaveCount(1);
  await expect.poll(() => state.body['Renamed.md']).toContain('![rename]');
  expect(state.body['Renamed.md']).toContain('KEEP');
  expect(state.body['A.md']).toBeUndefined();
});

test('note search replaces through the original undo history', async ({ page }) => {
  const state = await notesApi(page); state.body['A.md'] = 'CURRENT A alpha beta alpha'; await mount(page);
  await page.getByRole('button', { name: '查找与替换', exact: true }).click();
  await page.locator('.cm-search input[name="search"]').fill('alpha');
  await page.locator('.cm-search input[name="replace"]').fill('gamma');
  await page.locator('.cm-search button[name="replaceAll"]').click();
  await expect(page.locator('.cm-content')).toHaveText('CURRENT A gamma beta gamma');
  await page.keyboard.press('Escape');
  await page.locator('.cm-content').click(); await page.keyboard.press('ControlOrMeta+z');
  await expect(page.locator('.cm-content')).toHaveText('CURRENT A alpha beta alpha');
});

for (const visit of ['same', 'B', 'A-B-A', 'closed']) test(`delayed note drop keeps the originating visit: ${visit}`, async ({ page }) => {
  const state = await notesApi(page); await mount(page);
  await page.locator('.cm-content').evaluate(node => {
    const rect = node.getBoundingClientRect();
    window.dispatchEvent(new CustomEvent('yunbao:native-file-drop', { detail: {
      type: 'drop', paths: ['/fixture/input.md', '/fixture/attachment.pdf'], position: { x: rect.x + 20, y: rect.y + 10 },
    } }));
  });
  await expect.poll(() => !!state.dropped).toBe(true);
  if (visit !== 'same' && visit !== 'closed') {
    await page.locator('.notes-tree__item[title="B"]').click();
    await expect(page.locator('.cm-content')).toHaveText('CURRENT B');
    if (visit === 'A-B-A') {
      await page.locator('.notes-tree__item[title="A"]').click();
      await expect(page.locator('.cm-content')).toHaveText('CURRENT A');
    }
  }
  if (visit === 'closed') await page.evaluate(() => (window as any).unmountNotes());
  await state.dropped!.fulfill({ json: { documents: [{ content: 'ONLY FOR ORIGINAL A' }] } });
  if (visit === 'same') await expect(page.locator('.cm-content')).toContainText('ONLY FOR ORIGINAL A');
  else {
    if (visit !== 'closed') await expect(page.getByText('笔记已切换，未插入拖入内容，请在目标笔记重新拖入。')).toBeVisible();
    if (visit !== 'closed') await expect(page.locator('.cm-content')).not.toContainText('ONLY FOR ORIGINAL A');
    else await expect(page.locator('.cm-content')).toHaveCount(0);
    expect(state.body['B.md']).toBe('CURRENT B');
    expect(state.writes).toEqual([]);
  }
});

for (const entry of ['create', 'web-import', 'native-import']) for (const visit of ['same', 'B', 'save-failed', 'pending-B', 'pending-before-receipt-B']) {
  test(`late ${entry} receipt preserves newly edited notes: ${visit}`, async ({ page }) => {
    const state = await notesApi(page);
    let receipt: Route | undefined;
    const endpoint = entry === 'create' ? 'create' : entry === 'web-import' ? 'import' : 'import-paths';
    await page.route(`**/api/workspace/notes/${endpoint}`, route => {
      const first = entry === 'web-import' && route.request().postDataJSON().name === 'First.md';
      if (first) {
        state.body['First.md'] = 'FIRST';
        return route.fulfill({ json: { path: 'First.md', name: 'First' } });
      }
      state.body['Created.md'] = 'CREATED';
      receipt = route;
    });
    await mount(page);
    if (entry === 'create') await page.getByRole('button', { name: '新建笔记', exact: true }).click();
    else if (entry === 'web-import') await page.locator('[data-input-owner="notes-import-file-picker"]').setInputFiles([
      { name: 'First.md', mimeType: 'text/markdown', buffer: Buffer.from('FIRST') },
      { name: 'Created.md', mimeType: 'text/markdown', buffer: Buffer.from('CREATED') },
    ]);
    else await page.locator('[data-native-drop-zone="notes-list"]').evaluate(node => {
      const rect = node.getBoundingClientRect();
      window.dispatchEvent(new CustomEvent('yunbao:native-file-drop', { detail: {
        type: 'drop', paths: ['/fixture/First.md', '/fixture/Created.md'], position: { x: rect.x + 20, y: rect.y + 10 },
      } }));
    });
    await expect.poll(() => Boolean(receipt)).toBe(true);
    if (visit === 'B') {
      await page.locator('.notes-tree__item[title="B"]').click();
      await expect(page.locator('.cm-content')).toHaveText('CURRENT B');
    }
    state.rejectWrite = visit === 'save-failed';
    state.holdWrite = visit.startsWith('pending-');
    await page.locator('.cm-content').fill('LATE USER EDIT');
    if (visit === 'pending-before-receipt-B') {
      await page.locator('.notes-tree__item[title="B"]').click();
      await expect.poll(() => Boolean(state.write)).toBe(true);
    }
    await receipt!.fulfill({ json: entry === 'native-import'
      ? { notes: [{ path: 'Created.md', name: 'Created' }] }
      : { path: 'Created.md', name: 'Created' } });
    await expect(page.locator('.notes-tree__item[title="Created"]')).toBeVisible();
    if (visit.startsWith('pending-')) {
      await expect.poll(() => Boolean(state.write)).toBe(true);
      if (visit === 'pending-B') await page.locator('.notes-tree__item[title="B"]').click();
      state.holdWrite = false;
      await state.write!.fulfill({ json: { path: 'A.md', mtime: 2, sha256: revision(state.body['A.md']) } });
      await expect(page.getByTitle('点击重命名')).toHaveText('B.md');
      await expect(page.locator('.cm-content')).toHaveText('CURRENT B');
      expect(state.body['A.md']).toBe('LATE USER EDIT');
      return;
    }
    if (visit === 'same') {
      await expect(page.getByTitle('点击重命名')).toHaveText('Created.md');
      expect(state.body['A.md']).toBe('LATE USER EDIT');
      await page.locator('.notes-tree__item[title="A"]').click();
    } else {
      await expect(page.getByTitle('点击重命名')).toHaveText(visit === 'B' ? /^B\.md(?: ·)?$/ : 'A.md ·');
      if (visit === 'save-failed') {
        await expect(page.getByText('保存失败：fixture disk failed')).toBeVisible();
        state.rejectWrite = false;
      }
    }
    await expect(page.locator('.cm-content')).toHaveText('LATE USER EDIT');
    await page.locator('.cm-content').press('Meta+s');
    await expect.poll(() => state.body[visit === 'B' ? 'B.md' : 'A.md']).toBe('LATE USER EDIT');
  });
}

for (const visit of ['same-edited', 'A-B-A', 'already-saved', 'B', 'unchanged']) {
  test(`late applied-note reads cannot rewind a newer document: ${visit}`, async ({ page }) => {
    const state = await notesApi(page); await mount(page);
    let read: Route | undefined;
    await page.route('**/api/workspace/note?path=A.md', route => {
      if (!read) { read = route; return; }
      return route.fulfill({ json: noteSnapshot(state.body['A.md']) });
    });
    state.body['A.md'] = 'APPLIED snapshot';
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('yunbao:note-changed', { detail: { path: 'A.md', reveal: true } })));
    await expect.poll(() => Boolean(read)).toBe(true);
    if (visit === 'B' || visit === 'A-B-A') {
      await page.locator('.notes-tree__item[title="B"]').click();
      await expect(page.locator('.cm-content')).toHaveText('CURRENT B');
      if (visit === 'A-B-A') {
        await page.locator('.notes-tree__item[title="A"]').click();
        await expect(page.locator('.cm-content')).toHaveText('APPLIED snapshot');
      }
    }
    if (visit !== 'unchanged') await page.locator('.cm-content').fill('NEW USER EDIT');
    if (visit === 'already-saved') {
      await page.locator('.cm-content').press('Meta+s');
      await expect(page.getByText('笔记已在其他位置修改，当前编辑仍保留，尚未覆盖原文。')).toBeVisible();
      expect(state.body['A.md']).toBe('APPLIED snapshot');
    }
    const response = page.waitForResponse(request => request.url().includes('/api/workspace/note?path=A.md'));
    await read!.fulfill({ json: noteSnapshot('APPLIED snapshot') }); await response;
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(page.locator('.cm-content')).toHaveText(visit === 'unchanged' ? 'APPLIED snapshot' : 'NEW USER EDIT');
    if (visit !== 'unchanged') {
      await page.locator('.cm-content').press('Meta+s');
      if (visit === 'same-edited' || visit === 'already-saved') {
        await expect(page.getByText('笔记已在其他位置修改，当前编辑仍保留，尚未覆盖原文。')).toBeVisible();
        expect(state.body['A.md']).toBe('APPLIED snapshot');
      } else {
        await expect.poll(() => state.body[visit === 'B' ? 'B.md' : 'A.md']).toBe('NEW USER EDIT');
      }
    }
  });
}

test('navigation preserves edits made during an automatic-title list refresh', async ({ page }) => {
  const state = await notesApi(page); state.autoTitle = true; state.holdRenameList = true;
  await mount(page);
  await page.locator('.cm-content').fill('# 保存后的标题\nFirst edit');
  await page.locator('.notes-tree__item[title="B"]').click();
  await expect.poll(() => Boolean(state.list)).toBe(true);
  await page.locator('.cm-content').fill('# 保存后的标题\nLate edit');
  state.holdRenameList = false;
  await state.list!.fulfill({ json: { notes: Object.keys(state.body).map(path => ({
    path, name: path.slice(0, -3), mtime: 1, folder: '',
  })), folders: [] } });
  await expect(page.getByText('正文仍在变化，请停止输入后重试')).toBeVisible();
  await expect(page.locator('.cm-content')).toHaveText('# 保存后的标题Late edit');
  await page.locator('.cm-content').press('Meta+s');
  await expect.poll(() => state.body['保存后的标题.md']).toBe('# 保存后的标题\nLate edit');
  expect(state.body['A.md']).toBeUndefined();
  expect(state.body['B.md']).toBe('CURRENT B');
});

test('newer applied-note reads win over older responses for the same path', async ({ page }) => {
  const state = await notesApi(page); await mount(page);
  const reads: Route[] = [];
  await page.route('**/api/workspace/note?path=A.md', route => { reads.push(route); });
  for (let index = 0; index < 2; index++) {
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('yunbao:note-changed', { detail: { path: 'A.md', reveal: true } })));
    await expect.poll(() => reads.length).toBe(index + 1);
  }
  state.body['A.md'] = 'LATEST APPLY';
  await reads[1].fulfill({ json: noteSnapshot('LATEST APPLY') });
  await expect(page.locator('.cm-content')).toHaveText('LATEST APPLY');
  await reads[0].fulfill({ json: noteSnapshot('EARLIER APPLY') });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(page.locator('.cm-content')).toHaveText('LATEST APPLY');
  expect(state.writes).toEqual([]);
});

test('a newer applied-note event invalidates old reads before its list refresh resolves', async ({ page }) => {
  const state = await notesApi(page); await mount(page);
  const reads: Route[] = [];
  let list: Route | undefined;
  await page.route('**/api/workspace/note?path=A.md', route => { reads.push(route); });
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('yunbao:note-changed', { detail: { path: 'A.md', reveal: true } })));
  await expect.poll(() => reads.length).toBe(1);
  await page.route('**/api/workspace/notes', route => { list = route; });
  state.body['A.md'] = 'LATEST APPLY';
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('yunbao:note-changed', { detail: { path: 'A.md', reveal: true } })));
  await expect.poll(() => Boolean(list)).toBe(true);
  await reads[0].fulfill({ json: noteSnapshot('EARLIER APPLY') });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await list!.fulfill({ json: { notes: Object.keys(state.body).map(path => ({ path, name: path.slice(0, -3), mtime: 1, folder: '' })), folders: [] } });
  await expect.poll(() => reads.length).toBe(2);
  await reads[1].fulfill({ json: noteSnapshot('LATEST APPLY') });
  await expect(page.locator('.cm-content')).toHaveText('LATEST APPLY');
  expect(state.writes).toEqual([]);
});

test('partial note import reports saved files and the actual failed file', async ({ page }) => {
  const state = await notesApi(page);
  await page.route('**/api/workspace/notes/import', route => {
    const { name, content } = route.request().postDataJSON();
    if (name === 'Failed.md') return route.fulfill({ status: 500, json: { detail: { message: 'fixture import failed' } } });
    state.body[name] = content;
    return route.fulfill({ json: { path: name, name: name.slice(0, -3) } });
  });
  await mount(page);
  await page.locator('[data-input-owner="notes-import-file-picker"]').setInputFiles([
    { name: 'Saved.md', mimeType: 'text/markdown', buffer: Buffer.from('SAVED') },
    { name: 'Failed.md', mimeType: 'text/markdown', buffer: Buffer.from('FAILED') },
  ]);
  await expect(page.getByTitle('点击重命名')).toHaveText('Saved.md');
  await expect(page.getByText('已导入 1 篇；1 篇失败：Failed.md：fixture import failed', { exact: true })).toBeVisible();
  expect(state.body['Saved.md']).toBe('SAVED');
  expect(state.body['Failed.md']).toBeUndefined();
});

for (const oldFirst of [false, true]) test(`applied notes invalidate an earlier ordinary selection read: oldFirst=${oldFirst}`, async ({ page }) => {
  const state = await notesApi(page); await mount(page);
  const reads: Route[] = [];
  let list: Route | undefined;
  await page.route('**/api/workspace/note?path=B.md', route => { reads.push(route); });
  await page.locator('.notes-tree__item[title="B"]').click();
  await expect.poll(() => reads.length).toBe(1);
  await page.route('**/api/workspace/notes', route => { list = route; });
  state.body['B.md'] = 'APPLIED B';
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('yunbao:note-changed', { detail: { path: 'B.md', reveal: true } })));
  await expect.poll(() => Boolean(list)).toBe(true);
  if (oldFirst) {
    await reads[0].fulfill({ json: noteSnapshot('STALE B') });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  }
  await list!.fulfill({ json: { notes: Object.keys(state.body).map(path => ({ path, name: path.slice(0, -3), mtime: 1, folder: '' })), folders: [] } });
  await expect.poll(() => reads.length).toBe(2);
  await reads[1].fulfill({ json: noteSnapshot('APPLIED B') });
  await expect(page.locator('.cm-content')).toHaveText('APPLIED B');
  if (!oldFirst) {
    await reads[0].fulfill({ json: noteSnapshot('STALE B') });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(page.locator('.cm-content')).toHaveText('APPLIED B');
  }
  expect(state.writes).toEqual([]);
});

test('a user selection made while applied-note saving is pending wins over the refresh', async ({ page }) => {
  const state = await notesApi(page); await mount(page);
  state.holdWrite = true;
  await page.locator('.cm-content').fill('SAVED BEFORE LEAVING A');
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('yunbao:note-changed', { detail: { path: 'A.md', reveal: true } })));
  await expect.poll(() => Boolean(state.write)).toBe(true);
  await page.locator('.notes-tree__item[title="B"]').click();
  state.holdWrite = false;
  await state.write!.fulfill({ json: { path: 'A.md', mtime: 2, sha256: revision(state.body['A.md']) } });
  await expect(page.getByTitle('点击重命名')).toHaveText('B.md');
  await expect(page.locator('.cm-content')).toHaveText('CURRENT B');
  expect(state.body['A.md']).toBe('SAVED BEFORE LEAVING A');
  expect(state.body['B.md']).toBe('CURRENT B');
});

for (const list of [false, true]) for (const failed of [false, true]) test(`note rename consumes saved path and retains failed draft: list=${list}, failed=${failed}`, async ({ page }) => {
  const state = await notesApi(page); state.autoTitle = true; state.rejectRename = failed;
  await mount(page);
  await page.locator('.cm-content').fill('# 保存后的标题\nUpdated');
  if (list) {
    await page.locator('.notes-tree__item[title="A"]').click({ button: 'right' });
    await page.getByRole('menuitem', { name: '重命名', exact: true }).click();
  } else await page.getByTitle('点击重命名').click();
  const input = page.locator(list ? '.notes-tree__rename' : '.g2-notes-title-rename');
  await input.fill('Wanted title'); await input.press('Enter');
  await expect.poll(() => state.renames.length).toBe(1);
  expect(state.renames[0].path).toBe('保存后的标题.md');
  if (failed) {
    await expect(page.getByText('rename rejected', { exact: true })).toBeVisible();
    await expect(input).toHaveValue('Wanted title');
    state.rejectRename = false;
    await input.press('Enter');
    await expect.poll(() => state.renames.length).toBe(2);
  }
  await expect(page.getByTitle('点击重命名')).toHaveText('Wanted title.md');
});

for (const list of [false, true]) test(`editing while rename and list receipts are delayed never recreates the old note: list=${list}`, async ({ page }) => {
  const state = await notesApi(page); state.holdRename = true; state.holdRenameList = true;
  await mount(page);
  if (list) {
    await page.locator('.notes-tree__item[title="A"]').click({ button: 'right' });
    await page.getByRole('menuitem', { name: '重命名', exact: true }).click();
  } else await page.getByTitle('点击重命名').click();
  const input = page.locator(list ? '.notes-tree__rename' : '.g2-notes-title-rename');
  await input.fill('Renamed'); await input.press('Enter');
  await expect.poll(() => Boolean(state.renameResponse)).toBe(true);
  await page.locator('.cm-content').fill('Typed while rename was pending');
  await page.locator('.cm-content').press('Meta+s');
  await state.renameResponse!.fulfill({ json: { path: 'Renamed.md' } });
  await expect.poll(() => Boolean(state.list)).toBe(true);
  await page.locator('.cm-content').fill('Typed while list was pending');
  await page.locator('.cm-content').press('Meta+s');
  await expect.poll(() => state.body['Renamed.md']).toBe('Typed while list was pending');
  expect(state.body['A.md']).toBeUndefined();
  expect(state.writes).not.toContain('A.md');
  state.holdRenameList = false;
  await state.list!.fulfill({ json: { notes: Object.keys(state.body).map(path => ({ path, name: path.slice(0, -3), mtime: 1, folder: '' })), folders: [] } });
  await expect(page.getByTitle('点击重命名')).toHaveText('Renamed.md');
});

test('editing while a move receipt is delayed saves only to the moved note', async ({ page }) => {
  const state = await notesApi(page);
  let placement: Route | undefined;
  const listed = () => ({ notes: Object.keys(state.body).map(path => ({ path, name: path.split('/').at(-1)!.slice(0, -3), mtime: 1,
    abs_path: '/fixture-notes/' + path, folder: path.includes('/') ? 'Archive' : '' })), folders: ['Archive'] });
  await page.route('**/api/workspace/notes', route => route.fulfill({ json: listed() }));
  await page.route('**/api/workspace/notes/place', route => {
    state.body['Archive/A.md'] = state.body['A.md']; delete state.body['A.md'];
    placement = route;
  });
  await mount(page);
  await page.locator('.notes-tree__item[title="A"]').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '移动到…', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Archive', exact: true }).click();
  await expect.poll(() => Boolean(placement)).toBe(true);
  await page.locator('.cm-content').fill('Typed after the backend moved A');
  await page.locator('.cm-content').press('Meta+s');
  // Two paints let the queued save run if placement has not reserved it.
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  expect(state.writes).toEqual([]);
  await placement!.fulfill({ json: { path: 'Archive/A.md', name: 'A', paths: Object.keys(state.body), ...listed() } });
  await expect.poll(() => state.body['Archive/A.md']).toBe('Typed after the backend moved A');
  expect(state.body['A.md']).toBeUndefined();
  expect(state.writes).toEqual(['Archive/A.md']);
  await expect(page.locator('.cm-content')).toHaveText('Typed after the backend moved A');
});

async function history(page: Page) {
  await page.getByRole('button', { name: '更多', exact: true }).click();
  await page.getByRole('menuitem', { name: '历史记录' }).click();
  await page.locator('.notes-history-row').filter({ hasText: '第1版' }).click();
}

test('expert capture requires an editable selection and successful note save', async ({ page }) => {
  const state = await notesApi(page);
  await mount(page, 'light', false, 1, true);
  const capture = async () => {
    await page.getByRole('button', { name: '更多', exact: true }).click();
    await page.getByRole('menuitem', { name: '选文创建专家', exact: true }).click();
  };
  await capture();
  await expect(page.locator('.notes-editor-status')).toContainText('先在编辑正文中选中');
  expect(await page.evaluate(() => (window as any).authoringSelections)).toEqual([]);
  let failedSave: Route | undefined;
  await page.route('**/api/workspace/note', route => {
    if (route.request().method() !== 'POST') return route.fallback();
    failedSave = route;
  });
  const editor = page.locator('.cm-content');
  await editor.fill('SELECTED UNSAVED RULE');
  await editor.click();
  await page.keyboard.press('ControlOrMeta+A');
  await capture();
  await expect.poll(() => Boolean(failedSave)).toBe(true);
  expect(await page.evaluate(() => (window as any).authoringSelections)).toEqual([]);
  await failedSave!.fulfill({ status: 503, json: { detail: 'fixture save failed' } });
  await expect(page.locator('.notes-editor-status')).toContainText('保存失败');
  await expect(editor).toContainText('SELECTED UNSAVED RULE');
  expect(await page.evaluate(() => (window as any).authoringSelections)).toEqual([]);
  await page.route('**/api/workspace/note', route => {
    if (route.request().method() !== 'POST') return route.fallback();
    state.body['A.md'] = route.request().postDataJSON().content;
    return route.fulfill({ json: { path: 'A.md', mtime: 2, sha256: revision(state.body['A.md']) } });
  });
  await capture();
  await expect.poll(() => page.evaluate(() => (window as any).authoringSelections.length)).toBe(1);
  expect(await page.evaluate(() => (window as any).authoringSelections[0])).toMatchObject({
    kind: 'note_selection', name: 'A', path: '/fixture-notes/A.md', content: 'SELECTED UNSAVED RULE', from: 0, to: 21,
  });
  expect(state.body['A.md']).toBe('SELECTED UNSAVED RULE');
  await page.getByRole('tab', { name: '预览', exact: true }).click();
  await capture();
  await expect(page.locator('.notes-editor-status')).toContainText('先在编辑正文中选中');
  expect(await page.evaluate(() => (window as any).authoringSelections.length)).toBe(1);
});

for (const kind of ['knowledge', 'generate'] as const) for (const failed of [false, true]) {
  test(`note ${kind} owns the slow save and releases failure: ${failed}`, async ({ page }) => {
    const state = await notesApi(page); state.holdWrite = true;
    await mount(page);
    const label = kind === 'knowledge' ? '添加到知识库' : '生成网页 · 博物馆';
    const busyLabel = kind === 'knowledge' ? /添加到知识库|发送中/ : /生成网页/;
    const start = async () => {
      await page.getByRole('button', { name: '更多', exact: true }).click();
      await page.getByRole('menuitem', { name: label, exact: true }).click();
    };
    await page.locator('.cm-content').fill('Edited A for outbound operation');
    await start();
    await expect.poll(() => !!state.write).toBe(true);
    await page.getByRole('button', { name: '更多', exact: true }).click();
    await expect(page.getByRole('menuitem', { name: busyLabel })).toBeDisabled();
    await page.keyboard.press('Escape');
    if (!failed) {
      await page.locator('.notes-tree__item[title="B"]').click();
    }
    state.holdWrite = false;
    if (failed) state.body['A.md'] = 'CURRENT A'; // Failed storage did not commit.
    await state.write!.fulfill(failed
      ? { status: 500, json: { detail: { message: 'fixture disk failed' } } }
      : { json: { path: 'A.md', mtime: 2, sha256: revision(state.body['A.md']) } });
    if (failed) {
      await expect(page.getByText('保存失败：fixture disk failed')).toBeVisible();
      expect(state.knowledge).toEqual([]); expect(state.generated).toEqual([]);
      await start();
    }
    if (kind === 'knowledge') await expect.poll(() => state.knowledge).toEqual(['A.md']);
    else await expect.poll(() => state.generated).toEqual([
      expect.objectContaining({ title: 'A', markdown: 'Edited A for outbound operation', mode: 'note' }),
    ]);
    await expect(page.getByText(kind === 'knowledge' ? 'A.md：已添加到知识库 ✓' : 'A.md：已生成网页，博物馆可见 ✓', { exact: true })).toBeVisible();
    if (!failed) await expect(page.locator('.cm-content')).toHaveText('CURRENT B');
  });
}

test('an open document menu survives autosave renaming the same note', async ({ page }) => {
  const state = await notesApi(page); state.holdWrite = true;
  await mount(page);
  await page.locator('.cm-content').fill('# 保存后的标题\nA 的正文');
  await expect.poll(() => !!state.write).toBe(true);
  await page.getByRole('button', { name: '更多', exact: true }).click();
  const menu = page.getByRole('menu');
  await expect(menu).toBeVisible();
  await menu.evaluate(node => { (window as any).originalNoteMenu = node; });
  state.body['保存后的标题.md'] = state.body['A.md']; delete state.body['A.md'];
  state.holdWrite = false;
  await state.write!.fulfill({ json: { path: '保存后的标题.md', mtime: 2, sha256: revision(state.body['保存后的标题.md']) } });
  await expect(page.locator('.notes-tree__item[title="保存后的标题"]')).toBeVisible();
  await expect(menu).toBeVisible();
  expect(await menu.evaluate(node => node === (window as any).originalNoteMenu)).toBe(true);
  await page.getByRole('menuitem', { name: '引用到对话', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).noteReferences)).toEqual([
    expect.objectContaining({ path: '/fixture-notes/保存后的标题.md', content: '# 保存后的标题\nA 的正文' }),
  ]);
});

for (const action of ['导出 Markdown', '添加到知识库', '引用到对话', '生成网页 · 博物馆']) {
  for (const failed of [false, true]) test(`note action uses its saved identity: ${action}, failed=${failed}`, async ({ page }) => {
    const state = await notesApi(page); state.autoTitle = true; state.rejectWrite = failed;
    await mount(page);
    await page.locator('.cm-content').fill('# 保存后的标题\n新正文');
    await page.getByRole('button', { name: '更多', exact: true }).click();
    await page.getByRole('menuitem', { name: action, exact: true }).click();
    if (failed) {
      await expect(page.getByText('保存失败：fixture disk failed')).toBeVisible();
      expect(state.exports).toEqual([]); expect(state.knowledge).toEqual([]); expect(state.generated).toEqual([]);
      expect(await page.evaluate(() => (window as any).noteReferences)).toEqual([]);
      return;
    }
    if (action === '导出 Markdown') await expect.poll(() => state.exports).toEqual(['保存后的标题.md']);
    else if (action === '添加到知识库') await expect.poll(() => state.knowledge).toEqual(['保存后的标题.md']);
    else if (action === '生成网页 · 博物馆') await expect.poll(() => state.generated).toEqual([
      expect.objectContaining({ title: '保存后的标题', markdown: '# 保存后的标题\n新正文' }),
    ]);
    else await expect.poll(() => page.evaluate(() => (window as any).noteReferences)).toEqual([
      expect.objectContaining({ path: '/fixture-notes/保存后的标题.md', content: '# 保存后的标题\n新正文' }),
    ]);
  });
}

for (const action of ['导出 Markdown', '添加到知识库', '引用到对话', '生成网页 · 博物馆']) test(`saving A then selecting B keeps the original outbound note: ${action}`, async ({ page }) => {
  const state = await notesApi(page); state.autoTitle = true; state.holdRenameList = true;
  await mount(page);
  await page.locator('.cm-content').fill('# 保存后的标题\nA 的正文');
  await page.getByRole('button', { name: '更多', exact: true }).click();
  await page.getByRole('menuitem', { name: action, exact: true }).click();
  await expect.poll(() => !!state.list).toBe(true);
  await page.locator('.notes-tree__item[title="B"]').click();
  await expect(page.locator('.cm-content')).toContainText('CURRENT B');
  state.holdRenameList = false;
  await state.list!.fulfill({ json: { notes: Object.keys(state.body).map(path => ({
    path, abs_path: '/fixture-notes/'+path, name: path.slice(0, -3), mtime: 2, preview: state.body[path],
  })) } });
  if (action === '导出 Markdown') await expect.poll(() => state.exports).toEqual(['保存后的标题.md']);
  else if (action === '添加到知识库') await expect.poll(() => state.knowledge).toEqual(['保存后的标题.md']);
  else if (action === '生成网页 · 博物馆') await expect.poll(() => state.generated).toEqual([
    expect.objectContaining({ title: '保存后的标题', markdown: '# 保存后的标题\nA 的正文' }),
  ]);
  else await expect.poll(() => page.evaluate(() => (window as any).noteReferences)).toEqual([
    expect.objectContaining({ path: '/fixture-notes/保存后的标题.md', content: '# 保存后的标题\nA 的正文' }),
  ]);
  await expect(page.locator('.cm-content')).toContainText('CURRENT B');
  expect(state.contexts.at(-1)?.filename).toBe('B.md');
});

for (const action of ['导出 Markdown', '添加到知识库', '引用到对话', '生成网页 · 博物馆']) test(`queued note action follows an in-flight autosave rename: ${action}`, async ({ page }) => {
  const state = await notesApi(page); state.holdWrite = true;
  await mount(page);
  await page.locator('.cm-content').fill('# 保存后的标题\nA 的新正文');
  await expect.poll(() => !!state.write).toBe(true);
  await page.getByRole('button', { name: '更多', exact: true }).click();
  await page.getByRole('menuitem', { name: action, exact: true }).click();
  state.body['保存后的标题.md'] = state.body['A.md']; delete state.body['A.md'];
  state.holdWrite = false;
  await state.write!.fulfill({ json: { path: '保存后的标题.md', mtime: 2, sha256: revision(state.body['保存后的标题.md']) } });
  if (action === '导出 Markdown') await expect.poll(() => state.exports).toEqual(['保存后的标题.md']);
  else if (action === '添加到知识库') await expect.poll(() => state.knowledge).toEqual(['保存后的标题.md']);
  else if (action === '生成网页 · 博物馆') await expect.poll(() => state.generated).toEqual([
    expect.objectContaining({ title: '保存后的标题', markdown: '# 保存后的标题\nA 的新正文' }),
  ]);
  else await expect.poll(() => page.evaluate(() => (window as any).noteReferences)).toEqual([
    expect.objectContaining({ path: '/fixture-notes/保存后的标题.md', content: '# 保存后的标题\nA 的新正文' }),
  ]);
  expect(state.writes).toEqual(['A.md']);
});

test('typing during an autosave rename writes the latest text only to the renamed note', async ({ page }) => {
  const state = await notesApi(page); state.holdWrite = true;
  await mount(page);
  await page.locator('.cm-content').fill('# 保存后的标题\n第一版');
  await expect.poll(() => !!state.write).toBe(true);
  await page.locator('.cm-content').fill('# 保存后的标题\n继续输入的第二版');
  state.body['保存后的标题.md'] = state.body['A.md']; delete state.body['A.md'];
  state.holdWrite = false;
  await state.write!.fulfill({ json: { path: '保存后的标题.md', mtime: 2, sha256: revision(state.body['保存后的标题.md']) } });
  await expect.poll(() => state.writes).toEqual(['A.md', '保存后的标题.md']);
  await expect(page.locator('.cm-content')).toContainText('继续输入的第二版');
  expect(state.body['保存后的标题.md']).toBe('# 保存后的标题\n继续输入的第二版');
  expect(state.body['A.md']).toBeUndefined();
});

test('note editor H3 through H6 preserve the shared heading scale when the preference changes', async ({page}) => {
  const state = await notesApi(page);
  state.body['A.md'] = 'CURRENT A\n\n### Third heading\n\n#### Fourth heading\n\n##### Fifth heading\n\n###### Sixth heading';
  await mount(page);
  for (const fontScale of ['small', 'medium', 'large', 'xlarge'] as const) {
    await page.evaluate(async fontScale => {
      const {applyDocumentAppearance} = await import('/src/services/documentAppearance.ts');
      applyDocumentAppearance(document.documentElement, fontScale, 'macos', 'light');
    }, fontScale);
    const sizes = await page.locator('.cm-line').filter({hasText: /(?:Third|Fourth|Fifth|Sixth) heading/})
      .evaluateAll(lines => lines.map(line => getComputedStyle(line.querySelector('span')!).fontSize));
    expect(sizes).toHaveLength(4);
    for (const size of sizes.slice(1)) expect(size).toBe(sizes[0]);
    expect(Number.parseFloat(sizes[0])).toBeGreaterThan(fontScale === 'small' ? 12 : fontScale === 'medium' ? 14 : fontScale === 'large' ? 16 : 18);
  }
});

async function settleMenu(page: Page) {
  await page.getByRole('menu').evaluate(async node => {
    await Promise.all(node.getAnimations().map(animation => animation.finished));
  });
}

for (const width of [1280, 360]) test(`history restore action remains pointer-accessible at ${width}px`, async ({ page }, info) => {
  const state = await notesApi(page); await mount(page); await history(page);
  await page.setViewportSize({ width, height: 800 });
  await page.screenshot({ path: info.outputPath('history-preview.png') });
  await page.getByRole('button', { name: '恢复此版本' }).click({ timeout: 2500 });
  await expect.poll(() => state.restores).toBe(1);
});

test('late history preview belongs to its original note', async ({ page }) => {
  const state = await notesApi(page); state.holdPreview = true;
  await mount(page); await history(page);
  await expect.poll(() => !!state.preview).toBe(true);
  await page.locator('.notes-tree__item[title="B"]').click();
  await expect(page.locator('.cm-content')).toContainText('CURRENT B');
  await state.preview!.fulfill({ json: noteSnapshot('OLD A') });
  await page.waitForTimeout(350);
  await expect(page.locator('.cm-content')).toContainText('CURRENT B');
  await expect(page.getByRole('button', { name: '恢复此版本' })).toHaveCount(0);
});

test('restoring A then switching to B never replaces B or its companion context', async ({ page }) => {
  const state = await notesApi(page); await mount(page); await history(page);
  // Keyboard isolates response ownership from the independently tested pointer geometry.
  await page.getByRole('button', { name: '恢复此版本' }).focus(); await page.keyboard.press('Enter');
  await expect.poll(() => !!state.restore).toBe(true);
  await page.locator('.notes-tree__item[title="B"]').click();
  await expect(page.locator('.cm-content')).toContainText('CURRENT B');
  state.body['A.md'] = 'RESTORED A';
  await state.restore!.fulfill({ json: { path: 'A.md', mtime: 2, content: state.body['A.md'], sha256: revision(state.body['A.md']) } });
  await page.waitForTimeout(450);
  await expect(page.locator('.cm-content')).toContainText('CURRENT B');
  expect(state.contexts.at(-1)?.filename).toBe('B.md');
  await page.locator('.notes-tree__item[title="A"]').click();
  await expect(page.locator('.cm-content')).toContainText('RESTORED A');
});

test('restore cannot overwrite edits made after leaving the preview', async ({ page }) => {
  const state = await notesApi(page); await mount(page); await history(page);
  await page.getByRole('button', { name: '恢复此版本' }).focus(); await page.keyboard.press('Enter');
  await expect.poll(() => !!state.restore).toBe(true);
  await page.getByRole('button', { name: '退出预览' }).focus(); await page.keyboard.press('Enter');
  await page.locator('.cm-content').fill('NEW DRAFT');
  await page.waitForTimeout(1400);
  expect(state.writes).toHaveLength(0);
  state.body['A.md'] = 'RESTORED A';
  await state.restore!.fulfill({ json: { path: 'A.md', mtime: 2, content: state.body['A.md'], sha256: revision(state.body['A.md']) } });
  await page.waitForTimeout(1600);
  await expect(page.locator('.cm-content')).toContainText('NEW DRAFT');
  expect(state.body['A.md']).toBe('NEW DRAFT');
});

test('returning to A while its restore is pending does not retain the pre-restore cache', async ({ page }) => {
  const state = await notesApi(page); await mount(page); await history(page);
  await page.getByRole('button', { name: '恢复此版本' }).click();
  await expect.poll(() => !!state.restore).toBe(true);
  await page.locator('.notes-tree__item[title="B"]').click();
  await expect(page.locator('.cm-content')).toContainText('CURRENT B');
  await page.locator('.notes-tree__item[title="A"]').click();
  await expect(page.locator('.cm-content')).toContainText('CURRENT A');
  state.body['A.md'] = 'RESTORED A';
  await state.restore!.fulfill({ json: { path: 'A.md', mtime: 2, content: state.body['A.md'], sha256: revision(state.body['A.md']) } });
  await expect(page.locator('.cm-content')).toContainText('RESTORED A', { timeout: 1500 });
});

test('restore failure retains its preview and can be retried once', async ({ page }) => {
  const state = await notesApi(page); await mount(page); await history(page);
  const restore = page.getByRole('button', { name: '恢复此版本' });
  await restore.click();
  await expect.poll(() => !!state.restore).toBe(true);
  await expect(restore).toBeDisabled();
  await state.restore!.fulfill({ status: 503, json: { detail: 'fixture restore failed' } });
  await expect(page.locator('.notes-markdown-preview')).toContainText('OLD A');
  await expect(restore).toBeEnabled();
  await restore.click();
  await expect.poll(() => state.restores).toBe(2);
  state.body['A.md'] = 'RESTORED A';
  await state.restore!.fulfill({ json: { path: 'A.md', mtime: 2, content: state.body['A.md'], sha256: revision(state.body['A.md']) } });
  await expect(page.locator('.cm-content')).toContainText('RESTORED A');
});

test('closing history cancels a pending preview result', async ({ page }) => {
  const state = await notesApi(page); state.holdPreview = true;
  await mount(page); await history(page);
  await expect.poll(() => !!state.preview).toBe(true);
  await page.getByRole('button', { name: '关闭历史记录' }).click();
  await state.preview!.fulfill({ json: noteSnapshot('OLD A') });
  await page.waitForTimeout(350);
  await expect(page.locator('.cm-content')).toContainText('CURRENT A');
  await expect(page.getByRole('button', { name: '恢复此版本' })).toHaveCount(0);
});

test('delete invalidates autosave before a delayed list refresh', async ({ page }) => {
  const state = await notesApi(page); state.holdList = true;
  await mount(page); await page.locator('.cm-content').fill('UNSAVED A');
  await page.getByRole('button', { name: '更多', exact: true }).click();
  await page.getByRole('menuitem', { name: '删除', exact: true }).click();
  await page.getByRole('menuitem', { name: '确认删除?', exact: true }).click();
  await expect.poll(() => state.deleted).toBe(true);
  const writesAtDelete = state.writes.length;
  await page.waitForTimeout(1800);
  expect(state.writes.length).toBe(writesAtDelete);
  expect(state.body['A.md']).toBeUndefined();
});

for (const width of [1280, 360]) test(`deleting the last note from a collapsed list retains a create entry at ${width}px`, async ({ page }) => {
  const state = await notesApi(page); delete state.body['B.md'];
  await mount(page);
  await page.getByRole('button', { name: '收起笔记列表' }).click();
  await expect(page.getByRole('button', { name: '展开笔记列表' })).toBeVisible();
  await page.setViewportSize({ width, height: 800 });
  await page.getByRole('button', { name: '更多', exact: true }).click();
  await page.getByRole('menuitem', { name: '删除', exact: true }).click();
  await page.getByRole('menuitem', { name: '确认删除?', exact: true }).click();
  await expect.poll(() => state.deleted).toBe(true);
  await expect(page.getByRole('button', { name: '新建笔记', exact: true })).toBeVisible();
});

test('standalone note menu paints above the actual window host and remains clickable', async ({ page }, info) => {
  await notesApi(page); await mount(page);
  await page.getByRole('button', { name: '更多', exact: true }).click();
  const item = page.getByRole('menuitem', { name: '历史记录', exact: true });
  await expect(item).toBeVisible();
  await settleMenu(page);
  await page.screenshot({path:info.outputPath('host-menu.png')});
  expect(await item.evaluate(node => {
    const r = node.getBoundingClientRect();
    return node.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
  })).toBe(true);
  await item.click();
  await expect(page.getByRole('button', { name: '关闭历史记录' })).toBeVisible();
});

for (const width of [1280, 360]) test(`companion reopens from the top-left document chrome without a middle rail at ${width}px`, async ({page}, info) => {
  await notesApi(page); await mount(page, 'light', true);
  const editor = await page.locator('.cm-content').elementHandle();
  await page.getByRole('button', { name: '收起云宝陪写' }).click();
  await page.setViewportSize({width,height:800});
  const trigger = page.getByRole('button', { name:'打开云宝陪写',exact:true });
  await expect(trigger).toBeVisible();
  const bounds = (await trigger.boundingBox())!;
  const header = (await page.locator('[data-notes-chrome-owner="document"]').boundingBox())!;
  expect(bounds.x).toBeLessThan(header.x + 150);
  expect(bounds.y).toBeLessThan(header.y + header.height);
  await expect(page.locator('.notes-chat-rail')).toHaveCount(0);
  await page.screenshot({path:info.outputPath('companion-entry.png')});
  await trigger.click();
  await expect(page.getByTestId('companion-content')).toBeVisible();
  if (width === 360) expect((await page.locator('.notes-chat-pane').boundingBox())!.width).toBe(width);
  await page.getByRole('button', { name: '陪写会话菜单' }).click();
  await page.getByRole('menuitem', {name:'新建陪写会话',exact:true}).click();
  expect(await page.evaluate(()=>(window as any).companionActions)).toEqual(['new']);
  await page.getByRole('button', { name: '收起云宝陪写' }).click();
  expect(await page.locator('.cm-content').evaluate((node, old) => node === old, editor)).toBe(true);
  await expect(page.locator('.cm-content')).toContainText('CURRENT A');
});

for (const width of [1280, 360]) test(`empty notes retain the same companion entry and return to the library at ${width}px`, async ({ page }) => {
  const state = await notesApi(page); delete state.body['B.md'];
  await mount(page, 'light', true);
  await page.getByRole('button', { name: '收起云宝陪写' }).click();
  await page.setViewportSize({ width, height: 800 });
  await page.getByRole('button', { name: '更多', exact: true }).click();
  await page.getByRole('menuitem', { name: '删除', exact: true }).click();
  await page.getByRole('menuitem', { name: '确认删除?', exact: true }).click();
  const library = page.locator('[data-notes-chrome-owner="list"]');
  await library.getByRole('button', { name: '打开云宝陪写', exact: true }).click();
  await expect(page.getByTestId('companion-content')).toBeVisible();
  await page.getByRole('button', { name: '收起云宝陪写' }).click();
  await expect(library.getByRole('button', { name: '新建笔记', exact: true })).toBeVisible();
});

test('shared note tooltips are above the document host', async ({ page }, info) => {
  await notesApi(page); await mount(page);
  // The shared tooltip intentionally ignores a stationary/unknown pointer.
  await page.mouse.move(700, 500);
  await page.getByRole('button', { name: '更多', exact: true }).hover();
  const tooltip = page.getByRole('tooltip').filter({ hasText: '更多' });
  await expect(tooltip).toBeVisible();
  await tooltip.evaluate(async node => {
    await Promise.all(node.getAnimations().map(animation => animation.finished));
  });
  expect(await tooltip.evaluate(node => Number(getComputedStyle(node).zIndex))).toBeGreaterThan(
    await page.locator('.g2-app-overlay.is-notes').evaluate(node => Number(getComputedStyle(node).zIndex)),
  );
  await page.screenshot({ path: info.outputPath('note-tooltip.png') });
});

test('activating a menu dismisses its tooltip until the pointer re-enters', async ({ page }) => {
  await notesApi(page); await mount(page);
  await page.mouse.move(700, 500);
  const trigger = page.getByRole('button', { name: '更多', exact: true });
  await trigger.hover();
  await expect(page.getByRole('tooltip')).toBeVisible();
  await trigger.click();
  await settleMenu(page);
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  await page.mouse.move(700, 500);
  await trigger.hover();
  await page.waitForTimeout(300);
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.mouse.move(700, 500);
  await trigger.hover();
  await expect(page.getByRole('tooltip')).toBeVisible();
});

test('five companion tabs leave menu and close targets accessible in a narrow window', async ({ page }, info) => {
  await notesApi(page); await mount(page, 'light', true, 5);
  await page.getByRole('button', { name: '收起云宝陪写' }).click();
  await page.setViewportSize({ width: 360, height: 800 });
  await page.getByRole('button', { name: '打开云宝陪写' }).click();
  const lastTab = (await page.getByRole('tablist', { name: '陪写会话' }).getByRole('tab').last().boundingBox())!;
  const menu = (await page.getByRole('button', { name: '陪写会话菜单' }).boundingBox())!;
  expect(lastTab.x + lastTab.width).toBeLessThanOrEqual(menu.x);
  await page.screenshot({ path: info.outputPath('companion-five-tabs.png') });
  await page.getByRole('button', { name: '陪写会话菜单' }).click();
  await page.getByRole('menuitem', { name: '关闭当前陪写会话' }).click();
  expect(await page.evaluate(() => (window as any).companionActions)).toEqual(['note-run-0']);
  await page.getByRole('button', { name: '收起云宝陪写' }).click();
  await expect(page.locator('.cm-content')).toBeVisible();
});

test('note menus have one keyboard owner and return focus to their icon', async ({ page }, info) => {
  await notesApi(page); await mount(page);
  const library = page.getByRole('button', { name: '笔记菜单', exact: true });
  await library.click();
  await settleMenu(page);
  expect(await page.getByRole('menuitem', { name: '新建文件夹', exact: true }).evaluate(node => {
    const r = node.getBoundingClientRect();
    return node.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
  })).toBe(true);
  await page.screenshot({ path: info.outputPath('library-menu.png') });
  await expect(page.getByRole('menuitem', { name: '新建文件夹', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitem', { name: '导入 Markdown…' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(library).toBeFocused();
  await library.click();
  await page.getByRole('button', { name: '更多', exact: true }).click();
  await expect(page.getByRole('menu')).toHaveCount(1);
  await expect(page.getByRole('menuitem', { name: '历史记录' })).toBeVisible();
});

test('note header icons retain 32px targets and menus remain inside a narrow viewport', async ({ page }, info) => {
  await notesApi(page); await mount(page);
  const more = page.getByRole('button', { name: '更多', exact: true });
  expect((await more.boundingBox())!.width).toBe(32);
  await page.setViewportSize({ width: 360, height: 400 });
  await more.click();
  await settleMenu(page);
  await page.screenshot({ path: info.outputPath('narrow-menu.png') });
  const menu = page.getByRole('menu');
  const bounds = (await menu.boundingBox())!;
  expect(bounds.x).toBeGreaterThanOrEqual(8);
  expect(bounds.y).toBeGreaterThanOrEqual(8);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(352);
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(392);
  await page.getByRole('menuitem', { name: '历史记录' }).click();
  await expect(page.getByRole('button', { name: '关闭历史记录' })).toBeVisible();
});

test('note list follows dragging, has no reduced-motion wait and restores the chosen width', async ({ page }) => {
  await notesApi(page); await mount(page);
  const list = page.locator('.notes-sidebar-shell');
  const handle = page.locator('.notes-list-resizer');
  const rect = (await handle.boundingBox())!;
  const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
  const width = (await list.boundingBox())!.width;
  await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 76, y);
  const delta = await list.evaluate(async (panel, width) => {
    await new Promise(resolve => requestAnimationFrame(resolve));
    return panel.getBoundingClientRect().width - width;
  }, width);
  await page.mouse.up();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const collapsed = await page.getByRole('button', { name: '收起笔记列表' }).evaluate(async button => {
    button.click();
    for (let frame = 0; frame < 3; frame++) await new Promise(resolve => requestAnimationFrame(resolve));
    return !button.isConnected;
  });
  await page.getByRole('button', { name: '展开笔记列表' }).click();
  await expect.soft.poll(async () => (await list.boundingBox())?.width).toBeCloseTo(width + 76, 0);
  expect.soft(delta).toBeCloseTo(76, 0);
  expect(collapsed).toBe(true);
});

test('an unavailable library is distinct from an empty one and creation stays recoverable', async ({ page }, info) => {
  const state = await notesApi(page);
  state.body = {};
  await page.route('**/api/workspace/notes', route => route.fulfill({
    status: 503, json: { detail: { message: '笔记库暂不可读' } },
  }), { times: 1 });
  await mount(page, 'light', false, 1, false, true);
  await expect(page.getByRole('alert')).toContainText('笔记库暂不可读');
  await expect(page.getByText('还没有笔记', { exact: false })).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 714 });
  await expect(page.getByRole('alert')).toContainText('笔记库暂不可读');
  await page.getByRole('button', { name: '重新读取笔记' }).click();
  const write = page.getByRole('button', { name: '写一篇笔记' });
  await expect(write).toBeVisible();
  await page.screenshot({path: info.outputPath('notes-empty-mobile.png')});
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.screenshot({path: info.outputPath('notes-empty.png')});
  let submissions = 0;
  let pending: Route | undefined;
  await page.route('**/api/workspace/notes/create', route => { submissions++; pending = route; });
  await write.click();
  await expect.poll(() => submissions).toBe(1);
  await expect(page.getByRole('button', { name: '新建笔记', exact: true })).toBeDisabled();
  await pending!.fulfill({ status: 503, json: { detail: { message: '磁盘暂不可写' } } });
  await expect(page.getByRole('alert')).toContainText('磁盘暂不可写');
  await page.setViewportSize({ width: 390, height: 714 });
  await expect(page.getByRole('alert')).toContainText('磁盘暂不可写');
  await write.click();
  await expect.poll(() => submissions).toBe(2);
  state.body['未命名.md'] = '新的笔记';
  await pending!.fulfill({ json: { path: '未命名.md', name: '未命名' } });
  await expect(page.locator('.cm-content')).toContainText('新的笔记');
  await expect(page.getByText('磁盘暂不可写', { exact: false })).toHaveCount(0);
  expect(state.writes).toEqual([]);
});

test('right-click actions and collapsed-list icons retain the same note and editor', async ({ page }) => {
  await notesApi(page); await mount(page);
  const editor = await page.locator('.cm-content').elementHandle();
  const row = page.locator('.notes-tree__item[title="A"]');
  await row.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '移动到…' }).click();
  await expect(page.getByRole('menuitem', { name: '返回', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menuitem', { name: '重命名', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(row).toBeFocused();
  await page.getByRole('button', { name: '收起笔记列表' }).click();
  const expand = page.getByRole('button', { name: '展开笔记列表' });
  await expect(expand).toBeVisible();
  await expand.click();
  await expect(page.getByRole('button', { name: '收起笔记列表' })).toBeVisible();
  expect(await page.locator('.cm-content').evaluate((node, old) => node === old, editor)).toBe(true);
  await page.getByRole('button', { name: '更多', exact: true }).click();
  await page.locator('.notes-tree__item[title="B"]').click();
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(page.locator('.cm-content')).toContainText('CURRENT B');
});

test('reduced-motion note menu is anchored from its first painted frame', async ({ page }, info) => {
  await notesApi(page); await mount(page, 'dark');
  await page.getByRole('button', {name: '笔记菜单', exact: true}).click();
  await page.keyboard.press('Escape');
  await page.emulateMedia({reducedMotion: 'reduce'});
  await page.setViewportSize({width: 360, height: 400});
  await page.evaluate(() => {
    (window as any).menuFrames = [];
    const observer = new MutationObserver(() => {
      const menu = document.querySelector<HTMLElement>('.g2-notes-menu');
      if (!menu) return;
      observer.disconnect();
      const sample = () => {
        const bounds = menu.getBoundingClientRect();
        const css = getComputedStyle(menu);
        (window as any).menuFrames.push({x: bounds.x, y: bounds.y,
          right: bounds.right, bottom: bounds.bottom, inline: menu.getAttribute('style'),
          computed: [css.left, css.top, css.transform, css.transitionProperty, css.transitionDuration]});
        if ((window as any).menuFrames.length < 3) requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    });
    observer.observe(document.body, {childList: true, subtree: true});
  });
  await page.getByRole('button', {name: '更多', exact: true}).click();
  await expect.poll(() => page.evaluate(() => (window as any).menuFrames.length)).toBe(3);
  const frames = await page.evaluate(() => (window as any).menuFrames);
  await info.attach('menu-first-paints.json', {body: JSON.stringify(frames), contentType: 'application/json'});
  for (const frame of frames) {
    expect(frame.x).toBeGreaterThanOrEqual(8);
    expect(frame.y).toBeGreaterThanOrEqual(8);
    expect(frame.right).toBeLessThanOrEqual(352);
    expect(frame.bottom).toBeLessThanOrEqual(392);
  }
});

for (const theme of ['light', 'dark']) test(`notes shared controls match runnable ${G2_LIVE_DIST_MANIFEST.authority.referenceVersion}: ${theme}`, async ({ page, context }, info) => {
  const root = G2_LIVE_DIST_ROOT;
  const script = G2_LIVE_DIST_MANIFEST.artifacts.script.path, stylesheet = G2_LIVE_DIST_MANIFEST.artifacts.stylesheet.path;
  const js = readFileSync(resolve(root!, script), 'utf8');
  expect(js.match(/Tb\.mount\("#app"\);/gu)).toHaveLength(1);
  const reference = await context.newPage();
  await reference.addInitScript(theme => localStorage.setItem('kimi-web.color-scheme', theme), theme);
  await reference.route('**/*', route => {
    const url = new URL(route.request().url()), path = url.pathname.slice(1);
    if (url.origin !== 'http://kimi-reference.test') return route.abort();
    if (!path) return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html data-color-scheme="${theme}"><meta charset="utf-8"><link rel="stylesheet" href="/${stylesheet}"><body><main id="sample"></main><script type="module">
      import {create,node,menu,item,icon,button,i18n,iconKey,resolveIcon} from '/${script}';
      create({setup(){return()=>node('div',{},[
        node(button,{size:'md',label:'更多'},()=>node(icon,{name:'dots-horizontal',size:'md'})),
        node(menu,{},()=>node(item,{},()=>[node(icon,{name:'folder-plus',size:'md'}),'新建文件夹']))
      ])}}).use(i18n).provide(iconKey,name=>resolveIcon(name)?.component).mount('#sample');</script></body></html>` });
    if (path === script) return route.fulfill({ contentType: 'text/javascript', body: js.replace('Tb.mount("#app");', '') + '\nexport {Jk as create,j as node,ps as menu,on as item,be as icon,an as button,xm as i18n,pY as iconKey,gbt as resolveIcon};' });
    if (!path.startsWith('assets/')) return route.abort();
    const mime: Record<string, string> = { '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2' };
    return route.fulfill({ body: readFileSync(resolve(root!, path)), contentType: mime[extname(path)] ?? 'application/octet-stream' });
  });
  await reference.goto('http://kimi-reference.test/');
  await expect(reference.getByRole('menuitem')).toBeVisible();
  await notesApi(page); await mount(page, theme);
  const style = (p: Page, selector: string) => p.locator(selector).first().evaluate(el => {
    const css = getComputedStyle(el);
    return Object.fromEntries(['fontFamily', 'fontSize', 'lineHeight', 'fontWeight', 'padding', 'borderRadius', 'border', 'boxShadow', 'backgroundColor', 'color', 'gap'].map(key => [key, css[key as any]]));
  });
  const glyph = (p: Page, selector: string) => p.locator(selector).evaluate(el => ({
    viewBox: el.getAttribute('viewBox'),
    paths: Array.from(el.querySelectorAll('path')).map(path => ({ d: path.getAttribute('d'), fill: path.getAttribute('fill') })),
  }));
  expect(await glyph(page, '[aria-label="更多"] svg')).toEqual(await glyph(reference, '[aria-label="更多"] svg'));
  await page.getByRole('button', { name: '笔记菜单', exact: true }).click();
  await page.mouse.move(700, 600);
  // Compare settled theme/motion, not an opening transition frame.
  await page.waitForTimeout(250);
  expect(await style(page, '.g2-notes-menu')).toEqual(await style(reference, '.ui-menu'));
  // Focus follows product actions; compare rows with the same focus state.
  await reference.getByRole('menuitem').focus();
  await reference.keyboard.press('ArrowDown');
  await page.keyboard.press('Home');
  expect(await style(page, '.g2-notes-menu .ui-menu-item')).toEqual(await style(reference, '.ui-menu-item'));
  await page.screenshot({ path: info.outputPath(`notes-${theme}.png`) });
  await page.keyboard.press('Escape');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 360, height: 400 });
  await page.getByRole('button', { name: '更多', exact: true }).click();
  expect(await page.getByRole('menu').evaluate(el => getComputedStyle(el).animationName)).toBe('none');
  await page.screenshot({ path: info.outputPath(`notes-narrow-${theme}.png`) });
  await reference.close();
});

for (const notify of [true, false]) test(`cross-window stale note save preserves accepted content and local draft: notify=${notify}`, async ({ page, context }) => {
  const state = await notesApi(page);
  const other = await context.newPage();
  await notesApi(other, state);
  await mount(page); await mount(other);
  await page.locator('.cm-content').fill('LOCAL UNSAVED');
  // Represents the other window's successful apply; the HTTP CAS is tested
  // against the real backend separately, and this uses the actual event bridge.
  state.body['A.md'] = 'ACCEPTED OTHER WINDOW';
  if (notify) await other.evaluate(async () => {
    const { publishNoteChange } = await import('/src/services/noteChanges.ts');
    publishNoteChange({ path: 'A.md' });
  });
  await expect(page.getByText('笔记已在其他位置修改，当前编辑仍保留，尚未覆盖原文。')).toBeVisible();
  await expect(page.locator('.cm-content')).toHaveText('LOCAL UNSAVED');
  expect(state.body['A.md']).toBe('ACCEPTED OTHER WINDOW');
  await page.getByRole('button', { name: '另存当前编辑' }).click();
  await expect(page.getByText('当前编辑已另存副本，原笔记的新版本保持不变')).toBeVisible();
  expect(state.body['A（编辑副本）.md']).toBe('LOCAL UNSAVED');
  expect(state.body['A.md']).toBe('ACCEPTED OTHER WINDOW');
  await other.close();
});

test('clean note refreshes from another window without navigating unrelated notes', async ({ page, context }) => {
  const state = await notesApi(page);
  const other = await context.newPage(); await notesApi(other, state);
  await mount(page); await mount(other);
  await other.locator('.cm-content').fill('CURRENT A UPDATED');
  await expect.poll(() => state.body['A.md']).toBe('CURRENT A UPDATED');
  await expect(page.locator('.cm-content')).toHaveText('CURRENT A UPDATED');
  await other.evaluate(async () => {
    const { publishNoteChange } = await import('/src/services/noteChanges.ts');
    publishNoteChange({ path: 'B.md', reveal: true });
  });
  await expect(page.locator('.cm-content')).toHaveText('CURRENT A UPDATED');
  await other.close();
});

for (const laterWrite of [false, true]) test(`restore receipt pairs content and base without a fallible reread: laterWrite=${laterWrite}`, async ({ page }) => {
  const state = await notesApi(page); await mount(page); await history(page);
  await page.getByRole('button', { name: '恢复此版本' }).click();
  await expect.poll(() => !!state.restore).toBe(true);
  let extraReads = 0;
  await page.route('**/api/workspace/note?path=A.md', route => {
    extraReads++;
    return route.fulfill({ status: 503, json: { detail: { message: 'read unavailable' } } });
  });
  state.body['A.md'] = laterWrite ? 'OTHER WINDOW' : 'RESTORED A';
  await state.restore!.fulfill({ json: { path: 'A.md', mtime: 2, content: 'RESTORED A', sha256: revision('RESTORED A') } });
  await expect(page.locator('.cm-content')).toHaveText('RESTORED A');
  expect(extraReads).toBe(0);
  await page.locator('.cm-content').fill('RESTORED A edited');
  await page.locator('.cm-content').press('ControlOrMeta+s');
  if (laterWrite) {
    await expect(page.getByText('笔记已在其他位置修改，当前编辑仍保留，尚未覆盖原文。')).toBeVisible();
    expect(state.body['A.md']).toBe('OTHER WINDOW');
    await expect(page.locator('.cm-content')).toHaveText('RESTORED A edited');
  } else await expect.poll(() => state.body['A.md']).toBe('RESTORED A edited');
});
