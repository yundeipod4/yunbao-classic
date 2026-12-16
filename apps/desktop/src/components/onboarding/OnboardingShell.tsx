import type { ReactNode } from 'react';

import { Dialog } from '../ui/Dialog';

interface OnboardingShellProps {
  testId?: string;
  header: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  footerNote?: ReactNode;
}

/** Fixed G2 onboarding dialog with scrollable step content. */
export function OnboardingShell({ testId, header, children, footer, footerNote }: OnboardingShellProps) {
  return (
    <Dialog
      ariaLabel="云宝工作台入门"
      onClose={() => undefined}
      closeOnOverlay={false}
      closeOnEsc={false}
      size="md"
      padded={false}
      panelClassName="g2-onboarding-dialog"
      bodyClassName="g2-onboarding-dialog__body"
      purpose="onboarding"
    >
      <div data-testid={testId} className="g2-onboarding-shell">
        <header className="g2-onboarding-header">{header}</header>
        <div className="g2-onboarding-body">{children}</div>
        {footerNote ? <div className="g2-onboarding-note">{footerNote}</div> : null}
        {footer ? <footer className="g2-onboarding-footer">{footer}</footer> : null}
      </div>
    </Dialog>
  );
}
