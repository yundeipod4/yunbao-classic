/**
 * D5 / D50 — in-chat verification report card.
 */
import React from 'react';
import { resolveYunbaoIconName, YunbaoIcon } from './ui/YunbaoIcon';
import type { VerificationReport as VerificationReportData } from '../types';
import { Button } from './ui/Button';

function stepIcon(status: string): string {
  if (status === 'passed') return 'check_circle';
  if (status === 'skipped') return 'check_box_outline_blank';
  return 'error';
}

function stepClass(status: string): string {
  if (status === 'passed') return 'is-skipped';
  if (status === 'skipped') return 'is-skipped';
  return 'is-danger';
}

export function VerificationReportCardView({
  report,
  t,
  onOpenChangedFile,
}: {
  report: VerificationReportData;
  t: (key: string) => string;
  onOpenChangedFile?: (path: string) => void;
}) {
  const passed = report.conclusion === 'passed';
  const statusLabel = passed ? t('Report says passed') : t('Report says failed');
  const changed = report.changedFiles ?? [];

  return (
    <section
      className="yunbao-evidence-card"
      data-testid="verification-report-card"
      data-conclusion={report.conclusion}
      data-evidence-source={report.source ?? 'unknown'}
    >
      <header className="yunbao-evidence-head">
        <YunbaoIcon
          name={passed ? 'description' : 'error'}
          role="control"
          className={`g2-evidence-head-icon ${passed ? 'is-muted' : 'is-danger'}`}
        />
        <span className="yunbao-evidence-title">{report.title}</span>
        <span className={`yunbao-evidence-status ${passed ? 'is-muted' : 'is-danger'}`}>
          {statusLabel}
        </span>
      </header>
      <p className="g2-evidence-summary">
        {report.source === 'model_report'
          ? t('Model-submitted report; compare with actual tool results.')
          : t('Report origin unverified; compare with actual tool results.')}
      </p>
      {report.summary ? (
        <p className="g2-evidence-summary">{report.summary}</p>
      ) : null}
      <ul className="g2-verification-steps">
        {report.steps.map((step) => (
          <li key={step.id} className="g2-verification-step">
            <YunbaoIcon
              name={resolveYunbaoIconName(stepIcon(step.status))}
              className={`g2-verification-step-icon ${stepClass(step.status)}`}
            />
            <span className="g2-verification-step-content">
              <span className="g2-verification-step-name">{step.name}</span>
              {step.detail ? (
                <span className="g2-verification-step-detail">
                  {step.detail}
                </span>
              ) : null}
            </span>
          </li>
        ))}
      </ul>
      {!passed && report.nextActions && report.nextActions.length > 0 ? (
        <div className="g2-verification-next">
          <p className="g2-verification-next-title">
            {t('Next actions')}
          </p>
          <ul className="g2-verification-next-list">
            {report.nextActions.map((action) => (
              <li
                key={action.slice(0, 48)}
                className="g2-verification-next-item"
              >
                <span className="g2-verification-next-bullet">•</span>
                <span className="g2-verification-next-copy">{action}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {changed.length > 0 && onOpenChangedFile ? (
        <div className="g2-verification-actions">
          <Button
            variant="secondary"
            size="sm"
            data-testid="verification-view-changes"
            className="g2-verification-file-action"
            onClick={() => onOpenChangedFile(changed[0])}
          >
            {t('View changes')}
          </Button>
          {changed.slice(0, 4).map((path) => (
            <Button
              key={path}
              variant="secondary"
              size="sm"
              className="g2-verification-file-action"
              title={path}
              onClick={() => onOpenChangedFile(path)}
            >
              {path.split('/').pop() || path}
            </Button>
          ))}
        </div>
      ) : null}
    </section>
  );
}
