// Isolated reader regression: no sidecar, account, model or business request.
// Run: node e2e/provider-error-reader.mjs [screenshot-directory]
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { chromium, webkit, expect } from '@playwright/test';
import { createServer } from '../apps/desktop/node_modules/vite/dist/node/index.js';

const root = fileURLToPath(new URL('../apps/desktop', import.meta.url));
const fixture = '/__provider_error_fixture.tsx';
const attempt = {
  number: 1, transport: 'stream', status: 'failed', startedAt: '2026-11-16T00:00:00Z',
  elapsedMs: 9000, httpStatus: 200, failurePhase: 'parse', errorType: 'LLMProviderError', usage: null,
  providerError: { source: 'stream', category: 'invalid_request', code: '500002', type: 'PARAM_ERROR', reportedStatus: 400 },
  providerResponseHeaders: { 'x-request-id': 'gateway-fixture-' + 'a'.repeat(180) },
  providerResponseIds: ['response-fixture'],
};
const request = (id, value) => ({ id, sequence: Number(id), provider: 'custom', model: 'fixture', purpose: 'chat', status: 'failed', attempts: [value] });
const { providerError, providerResponseHeaders, providerResponseIds, ...historical } = attempt;
const measured = { requests: [request('1', attempt), request('2', { ...attempt,
  providerError: { source: 'stream', category: 'unknown' } }), request('3', historical)], omitted: 0, incomplete: 0 };
const server = await createServer({ root, server: { host: '127.0.0.1', port: 0, strictPort: false }, plugins: [{
  name: 'provider-error-reader-fixture',
  resolveId(id) { if (id === fixture) return id; },
  load(id) {
    if (id === fixture) return `import React from 'react'; import {createRoot} from 'react-dom/client';
      import {TaskNoteRequestDetails} from '/src/components/TaskNoteRequestDetails.tsx';
      import '/src/index.css';
      createRoot(document.getElementById('root')).render(<div className="task-record-reader"><TaskNoteRequestDetails measured={${JSON.stringify(measured)}} /></div>);`;
  },
  configureServer(vite) {
    vite.middlewares.use('/__provider_error_reader', async (_req, res) => {
      res.setHeader('Content-Type', 'text/html');
      res.end(await vite.transformIndexHtml('/__provider_error_reader', `<html><head></head><body><div id="root"></div><script type="module" src="${fixture}"></script></body></html>`));
    });
  },
}] });
await server.listen();
const output = process.argv[2];
if (output) await mkdir(output, { recursive: true });
try {
  for (const [name, engine] of Object.entries({ chromium, webkit })) {
    const browser = await engine.launch();
    try {
      for (const theme of ['light', 'dark']) {
        const page = await browser.newPage({ viewport: { width: 390, height: 760 }, colorScheme: theme });
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.goto(server.resolvedUrls.local[0] + '__provider_error_reader');
        await page.locator('html').evaluate((node, value) => node.setAttribute('data-color-scheme', value), theme);
        assert.equal(await page.locator('html').evaluate(node => getComputedStyle(node).colorScheme), theme);
        const first = page.locator('[data-model-request="1"]');
        await expect(first.locator('[data-model-attempt]')).toHaveCount(0);
        await first.locator('summary').first().focus();
        await page.keyboard.press('Enter');
        await expect(first).toContainText('HTTP 200');
        await expect(first).toContainText('接口报告状态 400');
        await expect(first).toContainText('代码 500002 · 类型 PARAM_ERROR');
        await expect(first).toContainText('响应 ID：response-fixture');
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
        if (output) await page.screenshot({ path: join(output, `${name}-${theme}.png`), fullPage: true });
        await first.locator('summary').first().click();
        await expect(first.locator('[data-model-attempt]')).toHaveCount(0);
        const unknown = page.locator('[data-model-request="2"]');
        await unknown.locator('summary').first().click();
        await expect(unknown).toContainText('未提供可保留的错误代码和类型');
        const old = page.locator('[data-model-request="3"]');
        await old.locator('summary').first().click();
        await expect(old).not.toContainText('接口错误');
        assert.deepEqual(errors, []);
        await page.close();
        console.log(`${name} ${theme}: passed (disclosure, status distinction, long ID, unknown, historical)`);
      }
    } finally { await browser.close(); }
  }
} finally { await server.close(); }
