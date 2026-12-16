import React, { useEffect } from 'react';
import { YunbaoIcon } from './ui/YunbaoIcon';
import { useLanguage } from './LanguageContext';
import { Button } from './ui/Button';
import { G2Toast } from './ui/G2Toast';

export type CliScanNoticeState = {
  tone: 'info' | 'success' | 'error';
  message: string;
} | null;

type CliScanNoticeProps = {
  notice: CliScanNoticeState;
  onDismiss: () => void;
};

export function useCliScanNotice(autoDismissMs = 5000) {
  const [notice, setNotice] = React.useState<CliScanNoticeState>(null);

  useEffect(() => {
    if (!notice || notice.tone === 'error') return undefined;
    const timer = window.setTimeout(() => setNotice(null), autoDismissMs);
    return () => window.clearTimeout(timer);
  }, [autoDismissMs, notice]);

  return { notice, setNotice, dismissNotice: () => setNotice(null) };
}

export const CliScanNotice: React.FC<CliScanNoticeProps> = ({ notice, onDismiss }) => {
  const { t } = useLanguage();
  if (!notice) return null;

  return (
    <G2Toast
      variant={notice.tone === 'error' ? 'danger' : notice.tone}
      title={notice.message}
      dismissLabel={t('Dismiss')}
      onDismiss={onDismiss}
      className="g2-cli-scan-notice"
    />
  );
};

export const CliScanRescanButton: React.FC<{
  loading: boolean;
  label?: string;
  onClick: () => void;
}> = ({ loading, label, onClick }) => {
  const { t } = useLanguage();
  return (
    <Button
      variant="secondary"
      size="sm"
      onClick={onClick}
      loading={loading}
    >
      {!loading ? <YunbaoIcon name="sync" role="control" /> : null}
      {loading ? t('Scanning…') : (label ?? t('Rescan'))}
    </Button>
  );
};
