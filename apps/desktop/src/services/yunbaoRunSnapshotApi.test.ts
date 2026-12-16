import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { createInMemoryYunbaoRuntimePort } from './inMemoryYunbaoRuntimePort';
import { createEmptyYunbaoRunSnapshot } from './yunbaoRuntimePort';
import { fetchYunbaoRunSnapshot } from './yunbaoRunSnapshotApi';

describe('Yunbao run snapshot API boundary', () => {
  it('loads inactive sessions through the selected neutral Runtime port', async () => {
    const expected = {
      ...createEmptyYunbaoRunSnapshot('run-reference'),
      messages: [{ id: 'assistant-text', agent: '云宝助手', text: '读取完成' }],
    };
    const port = createInMemoryYunbaoRuntimePort(expected);

    const snapshot = await fetchYunbaoRunSnapshot('run-reference', port);

    expect(snapshot).toBe(expected);
  });

  it('does not select or adapt a concrete Runtime inside the UI loader', () => {
    const source = readFileSync(new URL('./yunbaoRunSnapshotApi.ts', import.meta.url), 'utf8');

    expect(source).toContain('port.commands.readRunSnapshot(runId)');
    expect(source).not.toMatch(/\bClutchState\b|fetchRunState|adaptClutchState/u);
  });
});
