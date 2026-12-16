import { readFileSync } from 'node:fs';

import { describe, expect, it, vi } from 'vitest';

import type { ToolStep } from '../types';
import { normalizeToolSteps } from './structuredStateNormalization';
import {
  canonicalToolNameForStep,
  normalizeToolName,
  parseToolStepDetail,
  toolArgumentsForStep,
  toolFocusForStep,
  toolKindForStep,
  toolResultRecordForStep,
} from './toolSemantics';

function step(overrides: Partial<ToolStep> = {}): ToolStep {
  return {
    id: 'tool-1',
    kind: 'other',
    tool: 'tool',
    status: 'completed',
    title: 'tool',
    ...overrides,
  };
}

describe('neutral Tool semantics owner', () => {
  it.each([
    ['exit_code=0\nevidence', false],
    ['exit_code=7\nfailed evidence', true],
    ['exit_code=0\nbefore\n── error ──\nafter', false],
    ['Error executing tool: command timed out\nbefore\n── result ──\nafter', true],
    ['Error executing tool: command timed out after 1s\npartial evidence', true],
  ])('reads the legacy executor receipt without inventing a target: %s', (detail, isError) => {
    expect(parseToolStepDetail(detail)).toEqual({target:null, body:detail, isError, meta:null});
  });
  it('reads an envelope starting at the beginning and does not treat commands as output', () => {
    expect(parseToolStepDetail('── error ──\noriginal failure').body).toBe('original failure');
    expect(parseToolStepDetail('printf "exit_code=0"').body).toBeNull();
    expect(parseToolStepDetail('{"command":"exit_code=0"}').body).toBeNull();
  });
  it('keeps the default preview limit and only reads full inline evidence when requested', () => {
    const body = `${'x'.repeat(8000)}END_MARKER`;
    const detail = `target\n── result ──\n${body}`;
    expect(parseToolStepDetail(detail).body).toHaveLength(6000);
    expect(parseToolStepDetail(detail, Infinity).body).toBe(body);
  });
  it('preserves normalized summary prefixes without normalizing the entire tool output', () => {
    for (const value of [
      '  核对\n\t结果  ',
      'x'.repeat(160),
      'x'.repeat(160) + '   ',
      'x'.repeat(160) + '\nlast',
      'x'.repeat(159) + '\nlast',
      '\u00a0' + '中文 😀\t'.repeat(10000),
      'head\n' + 'x'.repeat(100000),
    ]) {
      const normalized = value.replace(/\s+/gu, ' ').trim();
      const expected = normalized.length > 160 ? `${normalized.slice(0, 160)}…` : normalized;
      expect(toolFocusForStep(step({ arguments: { command: value } }))).toBe(expected);
    }
  });

  it('reads only the result JSON when routing a tool without parsing its unused argument focus', () => {
    const result = '{"media_url":"/api/files/preview","mime_type":"image/png"}';
    const tool = step({ detail: `{"command":"echo preview"}\n\n── result (2ms) ──\n${result}` });
    const parse = vi.spyOn(JSON, 'parse');
    try {
      expect(toolResultRecordForStep(tool)).toEqual({
        media_url: '/api/files/preview', mime_type: 'image/png',
      });
      expect(parse.mock.calls.map(([source]) => source)).toEqual([result]);
    } finally {
      parse.mockRestore();
    }
  });

  it.each([
    ['arguments only', '{"media_url":"not-a-result"}', {}],
    ['result', 'target\n── result ──\n{"status":"completed"}', {status:'completed'}],
    ['error', 'target\n── ERROR (3ms) ──\n{"status":"failed"}', {status:'failed'}],
    ['empty', 'target\n── result ──\n', {}],
    ['text', 'target\n── result ──\nnot JSON', {}],
    ['array', 'target\n── result ──\n["not a record"]', {}],
    ['existing body limit', `target\n── result ──\n{"value":"${'x'.repeat(6000)}"}`, {}],
  ] as const)('preserves result-only legacy envelope semantics: %s', (_name, detail, expected) => {
    expect(toolResultRecordForStep(step({detail}))).toEqual(expected);
  });

  it('normalizes namespaced aliases, coarse kind, arguments and focus once', () => {
    const shell = step({
      tool: 'clutch-tools__run_terminal_cmd',
      detail: '{"command":"pnpm test"}\n\n── result (2ms) ──\npassed',
    });
    const search = step({
      tool: 'web_search',
      arguments: { query: 'fixed G2 owner' },
    });

    expect(normalizeToolName('TodoList')).toBe('todo');
    expect(canonicalToolNameForStep(shell)).toBe('bash');
    expect(toolKindForStep(shell)).toBe('execute');
    expect(toolArgumentsForStep(shell)).toEqual({ command: 'pnpm test' });
    expect(toolFocusForStep(shell)).toBe('pnpm test');
    expect(canonicalToolNameForStep(search)).toBe('search');
    expect(toolKindForStep(search)).toBe('search');
    expect(toolFocusForStep(search)).toBe('fixed G2 owner');
  });

  it('uses an explicit canonical kind only as the fallback for an unknown provider name', () => {
    const unknownRead = step({
      tool: 'provider__inspect_document',
      kind: 'read',
      arguments: { path: 'docs/contract.md' },
    });

    expect(canonicalToolNameForStep(unknownRead)).toBe('read');
    expect(toolKindForStep(unknownRead)).toBe('read');
    expect(toolFocusForStep(unknownRead)).toBe('docs/contract.md');
  });

  it('parses the provider detail envelope without making renderers or Terminal reparse it', () => {
    expect(parseToolStepDetail(
      '{"path":"src/App.tsx"}\n\n── error (17ms) ──\npermission denied',
    )).toEqual({
      target: 'src/App.tsx',
      body: 'permission denied',
      isError: true,
      meta: '17ms',
    });
  });

  it('preserves fixed-G2 defaultExpanded through transport normalization', () => {
    const normalized = normalizeToolSteps([{
      id: 'read-default-open',
      tool: 'Read',
      status: 'completed',
      arguments: { path: 'README.md' },
      default_expanded: true,
    }]);

    expect(normalized?.[0]).toMatchObject({
      id: 'read-default-open',
      defaultExpanded: true,
    });
  });

  it('removes duplicate semantic inference from normalization, activity, registry and output targeting', () => {
    const normalization = readFileSync(
      new URL('./structuredStateNormalization.ts', import.meta.url),
      'utf8',
    );
    const activity = readFileSync(new URL('./agentActivitySteps.ts', import.meta.url), 'utf8');
    const outputTarget = readFileSync(new URL('./chatOutputTarget.ts', import.meta.url), 'utf8');
    const registry = readFileSync(
      new URL('../components/toolRenderers/toolRegistry.ts', import.meta.url),
      'utf8',
    );

    expect(normalization).toContain("from './toolSemantics'");
    expect(activity).toContain("from './toolSemantics'");
    expect(outputTarget).toContain("from './toolSemantics'");
    expect(registry).toContain("from '../../services/toolSemantics'");

    expect(normalization).not.toMatch(/function (?:shortToolName|inferToolKind)\b/u);
    expect(activity).not.toMatch(/function (?:shortToolName|inferToolKind|targetFromArguments)\b/u);
    expect(outputTarget).not.toMatch(/function shortTool\b|JSON\.parse\(/u);
    expect(registry).not.toMatch(
      /\bNAME_ALIASES\b|function detailArguments\b|function canonicalToolNameForStep\b|export function normalizeToolName\b|export function toolArgumentsForStep\b/u,
    );
  });
});
