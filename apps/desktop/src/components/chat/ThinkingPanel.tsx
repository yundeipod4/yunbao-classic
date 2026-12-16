import { useEffect, useRef } from 'react';

import { useLanguage } from '../LanguageContext';
import { PanelHeader } from '../ui/PanelHeader';

export type ThinkingPanelProps = {
  text: string;
  subtitle?: string;
};

/** Fixed G2 full-thinking viewer mounted by the shared right-side detail host. */
export function ThinkingPanel({
  text,
  subtitle,
}: ThinkingPanelProps) {
  const { t } = useLanguage();
  const bodyRef = useRef<HTMLPreElement | null>(null);

  useEffect(() => {
    const element = bodyRef.current;
    if (!element) return;
    const atBottom = element.scrollHeight - element.scrollTop - element.clientHeight < 24;
    if (atBottom) element.scrollTop = element.scrollHeight;
  }, [text]);

  return (
    <div className="tp" data-surface-contract="thinking-detail">
      <PanelHeader
        title={t('Preview')}
        subtitle={subtitle ?? t('Thinking')}
        closable={false}
      />
      <pre ref={bodyRef} className="tp-body">{text}</pre>
    </div>
  );
}
