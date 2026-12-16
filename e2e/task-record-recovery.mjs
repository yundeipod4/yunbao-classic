// Background-only recovery regression. All API requests are intercepted.
// Run: node e2e/task-record-recovery.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium, webkit, expect } from '@playwright/test';
import { createServer } from '../apps/desktop/node_modules/vite/dist/node/index.js';

const root = fileURLToPath(new URL('../apps/desktop', import.meta.url));
const saved = JSON.parse(readFileSync(new URL('../packages/shared-types/fixtures/task-notes.json', import.meta.url))).document;
const fixture = '/__record_recovery.tsx';
const server = await createServer({ root, server: { host: '127.0.0.1', port: 0, strictPort: false }, plugins: [{
  name: 'record-recovery-fixture',
  resolveId(id) { if (id === fixture) return id; },
  load(id) {
    if (id === fixture) return `import React from 'react'; import {createRoot} from 'react-dom/client';
      import {useTaskNotes} from '/src/hooks/useTaskNotes.ts';
      import {TaskNotesPanel} from '/src/components/TaskNotesPanel.tsx';
      import {TaskNoteRecoveryActions} from '/src/components/TaskNoteRecoveryActions.tsx';
      import {LanguageProvider} from '/src/components/LanguageContext.tsx';
      import '/src/index.css';
      function Test(){const [runId,setRunId]=React.useState('recovery-a');const records=useTaskNotes(runId,true);
        window.changeRun=setRunId;window.records=records;
        return <TaskNotesPanel {...records} onRefresh={records.refresh} onCancel={records.cancel}
          onUpdate={(range,ids,purpose,focus)=>records.update('original',range,ids,purpose,focus)}
          recoveryActions={records.retryUpdate&&records.retryOptions?<TaskNoteRecoveryActions options={records.retryOptions} purpose={records.retryPurpose??'organize'} onRetry={records.retryUpdate}/>:null}/>;}
      createRoot(document.getElementById('root')).render(<LanguageProvider><Test/></LanguageProvider>);`;
  },
  configureServer(vite) {
    // Fail closed even while browser routing is being torn down.
    vite.middlewares.use('/api', (_req, res) => { res.statusCode = 503; res.end('fixture only'); });
    vite.middlewares.use('/__record_recovery_reader', async (_req, res) => {
      res.setHeader('Content-Type', 'text/html');
      res.end(await vite.transformIndexHtml('/__record_recovery_reader', `<html><head></head><body><div id="root"></div><script type="module" src="${fixture}"></script></body></html>`));
    });
  },
}] });
await server.listen();
try {
  for (const [name, engine] of Object.entries({ chromium, webkit })) {
    const browser = await engine.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 820, height: 800 } });
      const calls = [], errors = [], unexpected = [];
      let outcome = 'empty', configs = 0;
      const errorsByOutcome = { empty: 'MODEL_EMPTY_RESPONSE', partial: 'MODEL_STREAM_INTERRUPTED', timeout: 'MODEL_TIMEOUT',
        quota: 'BUDGET_LIMITED', capacity: 'MATERIAL_TOO_LARGE', sourceLimit: 'MATERIAL_TOO_LARGE',
        receipt: 'INCOMPLETE_RESPONSE', cancelled: 'UPDATE_CANCELLED', conflict: 'REVISION_CONFLICT' };
      page.on('pageerror', error => { errors.push(error.message); console.error(error.message); });
      await page.route('**/api/**', async route => {
        const req = route.request(), path = new URL(req.url()).pathname;
        if (path === '/api/preferences/language' && req.method() === 'GET')
          return route.fulfill({ json: { language: 'zh' } });
        if (path === '/api/models/config' && req.method() === 'GET') {
          configs++;
          return route.fulfill({ json: { active_model_id: 'original', models: [
            { id: 'original', name: 'Original', available: true },
            { id: 'alternative', name: 'Alternative', available: true },
            { id: 'small', name: 'Small', available: true },
            { id: 'offline', name: 'Offline', available: false },
            { id: 'image', name: 'Image', available: true, model_kind: 'image' },
          ] } });
        }
        if (/\/task-notes\/recovery-[ab]$/.test(path) && req.method() === 'GET')
          return route.fulfill({ json: { document: saved, operation: null } });
        if (path.endsWith('/update') && req.method() === 'POST') {
          calls.push(req.postDataJSON());
          if (outcome === 'success') return route.fulfill({ json: { document: saved } });
          if (outcome === 'receipt') return route.fulfill({ contentType: 'application/x-ndjson', body: '\n{"type":' });
          const status = { quota: 403, capacity: 413, sourceLimit: 413, cancelled: 409, conflict: 409, timeout: 504 }[outcome] ?? 503;
          const detail = { code: errorsByOutcome[outcome], message_zh: 'fixture failure',
            ...(outcome === 'capacity' ? { alternative_model_ids: ['alternative'] } : {}) };
          if (outcome === 'conflict') return route.fulfill({ status, json: { detail } });
          return route.fulfill({ contentType: 'application/x-ndjson', body: JSON.stringify({ type: 'error', status, detail }) });
        }
        unexpected.push([req.method(), path]);
        return route.abort();
      });
      await page.goto(server.resolvedUrls.local[0] + '__record_recovery_reader');
      await page.waitForFunction(() => window.records?.loaded);
      const begin = purpose => page.evaluate(purpose => window.records.update('original',
        { from_message_id: 'm1', to_message_id: 'm3' }, ['entry-1'], purpose,
        purpose === 'check' ? { node_id: 'node-1', report_revision: 1 } : undefined), purpose);
      await begin('organize');
      await expect(page.getByRole('button', { name: '重试整理', exact: true })).toBeVisible();
      assert.equal(configs, 0);
      outcome = 'partial';
      await page.getByRole('button', { name: '重试整理', exact: true }).click();
      await expect.poll(() => calls.length).toBe(2);
      assert.deepEqual(calls[0], calls[1]); // Same idempotency receipt and exact range.
      await page.getByRole('button', { name: '换模型重试', exact: true }).click();
      await expect.poll(() => configs).toBe(1);
      const selector = page.getByRole('combobox', { name: '本次重试模型' });
      await selector.click();
      await expect(page.getByRole('option', { name: /Original|Offline|Image/ })).toHaveCount(0);
      await page.getByRole('option', { name: /Alternative/ }).click();
      outcome = 'success';
      await page.getByRole('button', { name: '使用此模型重试' }).click();
      await expect.poll(() => calls.length).toBe(3);
      await page.waitForFunction(() => !window.records.operation && window.records.notice?.includes('已保存'));
      await expect(page.getByRole('button', { name: '重试整理', exact: true })).toHaveCount(0);
      assert.equal(calls[2].model_id, 'alternative');
      assert.notEqual(calls[2].request_id, calls[0].request_id);
      const { model_id, request_id, ...scope } = calls[2];
      const { model_id: originalModel, request_id: originalId, ...originalScope } = calls[0];
      assert.deepEqual(scope, originalScope);
      outcome = 'timeout';
      await begin('check');
      await page.getByRole('button', { name: '重试检查', exact: true }).click();
      await expect.poll(() => calls.length).toBe(5);
      assert.equal(calls[3].model_id, 'original');
      assert.deepEqual(calls[3], calls[4]);
      assert.deepEqual(calls[4].focus, { node_id: 'node-1', report_revision: 1 });
      await page.getByRole('button', { name: '刷新已保存记录', exact: true }).click();
      await expect(page.getByRole('group', { name: '恢复本次任务记录' })).toHaveCount(0);
      await page.waitForFunction(() => window.records.loaded && !window.records.loading);
      outcome = 'cancelled';
      await begin('organize');
      await expect(page.getByRole('group', { name: '恢复本次任务记录' })).toHaveCount(0);
      outcome = 'conflict';
      await begin('organize');
      await expect(page.locator('.task-record-feedback')).toContainText('fixture failure');
      await expect(page.getByRole('group', { name: '恢复本次任务记录' })).toHaveCount(0);
      const retry = page.getByRole('button', { name: '重试整理', exact: true });
      const change = page.getByRole('button', { name: '换模型重试', exact: true });
      outcome = 'sourceLimit';
      await begin('organize');
      await expect(retry.or(change)).toHaveCount(0);
      outcome = 'receipt';
      await begin('organize');
      await expect(retry).toBeVisible();
      await expect(change).toHaveCount(0);
      for (outcome of ['quota', 'capacity']) {
        await begin('organize');
        await expect(retry).toHaveCount(0);
        await expect(change).toBeVisible();
      }
      await change.click();
      await selector.click();
      await expect(page.getByRole('option')).toHaveCount(1);
      await expect(page.getByRole('option', {name: /Alternative/})).toBeVisible();
      await page.keyboard.press('Escape');
      outcome = 'partial';
      await begin('organize');
      await page.evaluate(() => window.changeRun('recovery-b'));
      await page.waitForFunction(() => window.records.runId === 'recovery-b' && window.records.loaded && !window.records.loading);
      await expect(page.getByRole('group', { name: '恢复本次任务记录' })).toHaveCount(0);
      assert.deepEqual(unexpected, []); // No configuration write, watch update or live API.
      assert.deepEqual(errors, []);
      console.log(`${name}: passed (empty, partial, switch, exact scope, receipt, quota, capacity, cancellation, run isolation)`);
    } finally { await browser.close(); }
  }
} finally { await server.close(); }
