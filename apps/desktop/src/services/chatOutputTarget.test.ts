import { describe, expect, it, vi } from 'vitest';
import type { ToolStep } from '../types';
import { createToolLogResolver, isToolOutputOpenable } from './chatOutputTarget';

const shellStep = (overrides: Partial<ToolStep> = {}): ToolStep => ({
  id: 's1',
  kind: 'execute',
  tool: 'clutch-tools__run_terminal_cmd',
  status: 'completed',
  title: 'Run echo hi',
  detail: '{"command":"echo hi"}',
  ...overrides,
});

const line = '[CHAT] Step 1: clutch-tools__run_terminal_cmd args={"command":"echo hi"}';

describe('chatOutputTarget', () => {
  it('does not send inline, retained, or withheld receipts to the terminal', () => {
    const resolve = createToolLogResolver([line], vi.fn());
    for (const result of [
      { status: 'complete', storage: 'inline', characters: 5, retainedCharacters: 5 },
      { status: 'withheld', characters: 5, retainedCharacters: 0 },
      { status: 'truncated', turnId: 'turn-A', characters: 200, retainedCharacters: 100 },
    ] as const) {
      expect(isToolOutputOpenable(shellStep({ result }))).toBe(false);
      expect(resolve?.(shellStep({ result }))).toBeUndefined();
    }
  });

  it('locates the real audit line, never a command prefix, similar alias or different step', () => {
    const open = vi.fn();
    const resolve = createToolLogResolver([
      'before',
      '[2026-12-15 17:00:00 CST] ' + line,
      '[CHAT] Step 2: clutch-tools__run_terminal_cmd args={"command":"echo hidden"}',
      '[MCP] Step 1: other__run_terminal_cmd args={"command":"echo hi"}',
    ], open)!;
    const action = resolve(shellStep({ stepIndex: 0 }));
    expect(open).not.toHaveBeenCalled();
    action?.();
    expect(open).toHaveBeenCalledExactlyOnceWith(1);
    expect(resolve(shellStep({ stepIndex: 1 }))).toBeUndefined();
    expect(resolve(shellStep({ tool: 'run_terminal_cmd' }))).toBeUndefined();
  });

  it('recognizes the classic short name and original untruncated arguments', () => {
    const open = vi.fn();
    const resolve = createToolLogResolver([line, line.replace('Step 1', 'Step 2')], open)!;
    const step = shellStep({ tool: 'run_terminal_cmd', stepIndex: 1,
      arguments: { command: 'echo hi' }, detail: 'exit_code=0\nhi' });
    expect(isToolOutputOpenable(step)).toBe(true);
    resolve(step)?.();
    expect(open).toHaveBeenCalledExactlyOnceWith(1);
    expect(resolve({ ...step, stepIndex: undefined })).toBeUndefined();
  });

  it('does not invent a target for missing, repeated, embedded or truncated audit lines', () => {
    for (const logs of [[], ['[CHAT] Starting: ' + line], [line, line], [line.slice(0, -1)]]) {
      expect(createToolLogResolver(logs, vi.fn())?.(shellStep({ stepIndex: 0 }))).toBeUndefined();
    }
  });

  it('keeps classic tools with a unique audit line eligible even without a step number', () => {
    const open = vi.fn();
    const resolve = createToolLogResolver(['[MCP] Step 2: web_fetch args={"url": "https://example.com/a"}'], open)!;
    resolve(shellStep({ id: 'fetch', kind: 'fetch', tool: 'web_fetch', title: 'Fetched example.com',
      arguments: { url: 'https://example.com/a' } }))?.();
    expect(open).toHaveBeenCalledExactlyOnceWith(0);
  });
});
