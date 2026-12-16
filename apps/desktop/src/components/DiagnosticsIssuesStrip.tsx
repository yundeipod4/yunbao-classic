import React from 'react';
import type { DiagnosticIssue } from '../types';
import { Badge } from './ui/Badge';
import { Card } from './ui/Card';

export function DiagnosticsIssuesStrip({
  issues,
  t,
}: {
  issues: DiagnosticIssue[];
  t: (key: string) => string;
}) {
  if (!issues.length) return null;
  const groups = [
    { title: 'MCP services unavailable', issues: issues.filter(item => item.source === 'mcp') },
    { title: 'Code diagnostics', issues: issues.filter(item => item.source !== 'mcp') },
  ].filter(group => group.issues.length > 0);
  return (
    <div
      data-testid="chat-diagnostics-strip"
      className="g2-chat-frame-strip g2-diagnostics-strip"
    >
      {groups.map(group => <Card key={group.title} className="g2-diagnostics-issues-card">
        <div className="g2-diagnostics-issues-heading">
          <Badge variant="danger" size="sm">
          {t(group.title)} ({group.issues.length})
          </Badge>
        </div>
        <ul className="g2-diagnostics-issues-list">
          {group.issues.slice(0, 12).map((item, index) => (
            <li
              key={`${item.tool}-${item.path}-${item.line}-${index}`}
              className="g2-diagnostics-issues-item"
              title={item.message}
            >
              [{item.tool}] {item.path}
              {item.line ? `:${item.line}` : ''} — {item.message}
            </li>
          ))}
        </ul>
      </Card>)}
    </div>
  );
}
