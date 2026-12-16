import React from 'react';
import { resolveYunbaoIconName, YunbaoIcon } from './YunbaoIcon';

export type SettingsPageHeaderProps = {
  icon: string;
  title: string;
  description: string;
  descriptionSecondary?: string;
  actions?: React.ReactNode;
  className?: string;
  isModalStyle?: boolean;
};

export const SettingsPageHeader: React.FC<SettingsPageHeaderProps> = ({
  icon,
  title,
  description,
  descriptionSecondary,
  actions,
  className = '',
  isModalStyle = false,
}) => (
  <div
    className={`g2-settings-page-header ${isModalStyle ? 'is-modal' : ''} ${className}`.trim()}
  >
    <div className="g2-settings-page-header__copy">
      <h2 className="g2-settings-page-header__title">
        <YunbaoIcon name={resolveYunbaoIconName(icon)} role="navigation" />
        <span>{title}</span>
      </h2>
      <p className="g2-settings-page-header__description">{description}</p>
      {descriptionSecondary ? (
        <p className="g2-settings-page-header__description is-secondary">{descriptionSecondary}</p>
      ) : null}
    </div>
    {actions ? <div className="g2-settings-page-header__actions">{actions}</div> : null}
  </div>
);

export const SettingsPageShell: React.FC<{
  children: React.ReactNode;
  className?: string;
  wide?: boolean;
}> = ({ children, className = '', wide = false }) => (
  <div className={`g2-settings-page-shell ${className}`.trim()}>
    <div className={`g2-settings-page-shell__content ${wide ? 'is-wide' : ''}`}>
      {children}
    </div>
  </div>
);
