import React from 'react';
import { useLanguage } from './LanguageContext';
import { Banner } from './ui/Banner';
import { Textarea } from './ui/Textarea';

interface WorkflowJsonPanelProps {
  value: string;
  onChange: (value: string) => void;
  readOnly: boolean;
  error: string | null;
  hint: string | null;
}

/** Raw compiler JSON editor (D9 advanced mode). */
export const WorkflowJsonPanel: React.FC<WorkflowJsonPanelProps> = ({
  value,
  onChange,
  readOnly,
  error,
  hint,
}) => {
  const { t } = useLanguage();
  return (
    <div className="g2-workflow-json-panel">
      <div className="g2-workflow-json-header">
        <div className="g2-workflow-json-copy">
          <p className="g2-workflow-json-title">
            {t("Execution JSON Format")}
          </p>
          <p className="g2-workflow-json-description">
            {t("Edit complex flows (checks, approvals, branches, loops) here; schema will be verified by Sidecar before saving.")}
          </p>
        </div>
        {hint && (
          <Banner variant="warning" className="g2-workflow-json-hint">
            {hint}
          </Banner>
        )}
      </div>
      <Textarea
        value={value}
        onChange={(e) => onChange(e.target.value)}
        readOnly={readOnly}
        spellCheck={false}
        className={`g2-workflow-json-editor ${readOnly ? 'is-readonly' : ''}`}
      />
      {error && (
        <Banner variant="danger" className="g2-workflow-json-error">
          {error}
        </Banner>
      )}
    </div>
  );
};
