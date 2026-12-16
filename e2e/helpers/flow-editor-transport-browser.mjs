/** Actual browser transport → HTTP → original SDK Project, without a model.
 * The document is a harness, not the unfinished graphical editor. */
import { chromium, expect } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { writeFile } from 'node:fs/promises';

const [sidecar, evidence, flowRef] = process.argv.slice(2);
const repo = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(new URL('../../apps/desktop/package.json', import.meta.url));
const { createServer } = await import(pathToFileURL(join(dirname(require.resolve('vite/package.json')), 'dist/node/index.js')));
const vite = await createServer({ root: join(repo, 'apps/desktop'), configFile: join(repo, 'apps/desktop/vite.config.ts'),
  server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false, watch: null,
    proxy: { '/api': { target: sidecar } } } });
let browser;
try {
  await vite.listen();
  const base = `http://127.0.0.1:${vite.httpServer.address().port}`;
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  await page.route(`${base}/transport-harness`, route => route.fulfill({ contentType: 'text/html',
    body: '<!doctype html><html lang="zh"><title>Flow transport integration</title><body>Transport test harness</body></html>' }));
  await page.goto(`${base}/transport-harness`);
  const initial = await page.evaluate(async ref => {
    window.editor = await import('/src/services/expertFlowEditor.ts');
    window.before = await window.editor.fetchFlowEditorProject();
    window.draft = { base_revision: window.before.revision,
      resource: structuredClone(window.before.resources.find(item => item.kind === 'Flow' && `flow:${item.metadata.id}` === ref)),
      supporting_resources: [], required_unchanged_refs: [] };
    window.draft.resource.metadata.name = '浏览器发布与回执恢复';
    window.draft.resource.spec.graph.loops.rework.maxIterations = 3;
    window.attempt = window.editor.createFlowPublication(window.draft);
    const checked = await window.editor.validateFlowEditorDraft(window.draft);
    const current = await window.editor.fetchFlowEditorProject();
    return { before: window.before, checked, current };
  }, flowRef);
  expect(initial.checked.diagnostics.filter(item => item.severity === 'error')).toEqual([]);
  expect(initial.current).toEqual(initial.before);

  // Only discard the response AFTER the real backend has committed it.
  let committed, firstBody;
  await page.route('**/api/expert-teams/flow-editor/publish', async route => {
    firstBody = route.request().postData();
    const response = await route.fetch();
    expect(response.status()).toBe(200);
    committed = await response.json();
    await route.abort('failed');
  }, { times: 1 });
  const lost = await page.evaluate(async () => {
    try { await window.editor.publishFlowEditorDraft(window.attempt); return { unexpectedSuccess: true }; }
    catch (error) { return { outcome: error.outcome, status: error.status }; }
  });
  expect(lost).toEqual({ outcome: 'unknown', status: null });
  expect(committed.revision).toBe(initial.before.revision + 1);

  const bodies = [];
  page.on('request', request => {
    if (request.url().endsWith('/flow-editor/publish')) bodies.push(request.postData());
  });
  const replay = await page.evaluate(async () => {
    // A newer local draft must not change what the caller explicitly retries.
    window.draft.resource.metadata.name = '尚未发布的后续修改';
    const saved = await window.editor.publishFlowEditorDraft(window.attempt);
    const current = await window.editor.fetchFlowEditorProject();
    const old = await window.editor.fetchFlowEditorProject(window.before.revision);
    return { saved, current, old, localName: window.draft.resource.metadata.name };
  });
  expect(bodies).toEqual([firstBody]);
  expect(replay.saved).toEqual(committed);
  expect(replay.current.revision).toBe(committed.revision);
  expect(replay.old).toEqual(initial.before);
  expect(replay.localName).toBe('尚未发布的后续修改');

  const failures = await page.evaluate(async () => {
    const capture = async action => {
      try { await action(); return { unexpectedSuccess: true }; }
      catch (error) { return { outcome: error.outcome, status: error.status, code: error.code }; }
    };
    const stale = await capture(() => window.editor.publishFlowEditorDraft(window.editor.createFlowPublication(window.draft)));
    const current = await window.editor.fetchFlowEditorProject();
    const invalid = structuredClone(window.draft);
    invalid.base_revision = current.revision;
    invalid.resource.spec.graph.start = 'missing_step';
    const checked = await window.editor.validateFlowEditorDraft(invalid);
    const rejected = await capture(() => window.editor.publishFlowEditorDraft(window.editor.createFlowPublication(invalid)));
    const final = await window.editor.fetchFlowEditorProject();
    return { stale, checked, rejected, final };
  });
  expect(failures.stale).toMatchObject({ outcome: 'rejected', status: 409 });
  expect(failures.checked.diagnostics.some(item => item.severity === 'error')).toBe(true);
  expect(failures.rejected).toMatchObject({ outcome: 'rejected', status: 422 });
  expect(failures.final).toEqual(replay.current);
  await writeFile(join(evidence, 'result.json'), JSON.stringify({ scope: 'browser-transport-not-editor-ui',
    flowRef, initialRevision: initial.before.revision, publishedRevision: committed.revision,
    lost, sameRequestReplay: bodies[0] === firstBody, oldRevisionRetained: true,
    stale: failures.stale, invalid: failures.rejected, diagnostics: failures.checked.diagnostics,
    finalRevision: failures.final.revision }, null, 2));
} finally {
  try { if (browser) await browser.close(); }
  finally { await vite.close(); }
}
