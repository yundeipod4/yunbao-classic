import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('fixed G2 rewind feedback ownership', () => {
  it('keeps file rewind out of chat state and renders one transient G2 notice', () => {
    const commands = readFileSync(new URL('./yunbaoRuntimeCommands.ts', import.meta.url), 'utf8');
    const clutchDriver = readFileSync(
      new URL('./clutchYunbaoRuntimePort.ts', import.meta.url),
      'utf8',
    );
    const feed = readFileSync(new URL('../components/ChatFeed.tsx', import.meta.url), 'utf8');

    expect(commands).not.toContain('replaceState(result.state)');
    expect(commands).toContain('return yunbaoRuntimePort.commands.rewindLatestFileWrites(runId);');
    expect(commands).not.toContain('await rewindFileWrites(');
    expect(commands).not.toContain("code: 'rewind_failed'");
    expect(clutchDriver).toContain('const result = await rewindFileWrites(runId, 1);');
    expect(clutchDriver).toContain('return result.detail;');
    expect(clutchDriver).toContain("code: 'rewind_failed'");
    expect(feed).toContain("import { UndoToast } from './chat/UndoToast';");
    expect(feed.match(/<UndoToast/gu)).toHaveLength(1);
    expect(feed).toContain('const [undoNotice, setUndoNotice]');
    expect(feed).toContain('setUndoNotice(detail);');
    expect(feed).not.toContain('rewindNotice');
    expect(feed).not.toContain('editUndoNotice');
  });
});
