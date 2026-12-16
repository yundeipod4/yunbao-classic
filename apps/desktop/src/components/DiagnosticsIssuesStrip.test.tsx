import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { normalizeDiagnosticIssues } from '../services/structuredStateNormalization';
import { DiagnosticsIssuesStrip } from './DiagnosticsIssuesStrip';

it('preserves MCP scope through decoding and presents unavailable services separately from code errors', () => {
  const issues = normalizeDiagnosticIssues([
    { source: 'mcp', tool: 'Remote', message: 'Connection unavailable' },
    { tool: 'python', path: 'bad.py', line: '4', message: 'syntax error' },
  ])!;
  const html = renderToStaticMarkup(<DiagnosticsIssuesStrip issues={issues} t={key => key} />);
  expect(html).toContain('MCP services unavailable');
  expect(html).toContain('Code diagnostics');
  expect(html).toContain('Connection unavailable');
  expect(html).toContain('bad.py:4');
});
