import React, { useEffect, useState } from 'react';
import { buildMcpBindingSummary } from '../services/agentMcpSummary';
import { fetchMcpStatus } from '../services/mcpApi';
import { useLanguage } from './LanguageContext';
import { YunbaoIcon } from './ui/YunbaoIcon';
import { Button } from './ui/Button';
import { G2Menu, G2MenuItem } from './ui/G2Menu';
import { G2IconGlyph } from './ui/G2IconGlyph';

interface McpBindingBadgeProps {
  mcpServerIds?: string[];
  visible?: boolean;
  onOpenBind?: () => void;
  variant?: 'inline' | 'menu';
}

export const McpBindingBadge: React.FC<McpBindingBadgeProps> = ({
  mcpServerIds,
  visible = true,
  onOpenBind,
  variant = 'inline',
}) => {
  const { t, language } = useLanguage();
  const [open, setOpen] = useState(false);
  const [summary, setSummary] = useState(() => (
    buildMcpBindingSummary(mcpServerIds, [])
  ));

  useEffect(() => {
    if (!visible) return undefined;
    let cancelled = false;
    void fetchMcpStatus()
      .then((status) => {
        if (!cancelled) {
          setSummary(buildMcpBindingSummary(mcpServerIds, status.servers));
        }
      })
      .catch(() => {
        if (!cancelled) setSummary(buildMcpBindingSummary(mcpServerIds, []));
      });
    return () => {
      cancelled = true;
    };
  }, [mcpServerIds, visible]);

  if (!visible) return null;

  if (variant === 'menu') {
    const description = summary.unbound
      ? language === 'zh' ? '配置云宝 MCP 服务' : 'Configure Yunbao MCP services'
      : language === 'zh'
        ? `${summary.serverCount} 个服务${summary.approxTools > 0 ? ` · 约 ${summary.approxTools} 个工具` : ''}`
        : `${summary.serverCount} service${summary.serverCount === 1 ? '' : 's'}${summary.approxTools > 0 ? ` · ~${summary.approxTools} tools` : ''}`;
    return (
      <G2MenuItem
        data-testid={summary.unbound ? 'chat-mcp-bind-cta' : 'chat-mcp-badge'}
        className="g2-composer-add-menu-row"
        onClick={onOpenBind}
        title={description}
        aria-label={`${language === 'zh' ? 'MCP 服务' : 'MCP services'}：${description}`}
      >
        <span className="g2-composer-add-menu-row-icon" aria-hidden>
          <G2IconGlyph name="plug" size={14} />
        </span>
        <span className="g2-composer-add-menu-row-name">
          {language === 'zh' ? 'MCP 服务' : 'MCP services'}
        </span>
        <span className="g2-composer-add-menu-row-description">{description}</span>
      </G2MenuItem>
    );
  }

  if (summary.unbound) {
    return (
      <Button
        variant="ghost"
        size="sm"
        data-testid="chat-mcp-bind-cta"
        onClick={onOpenBind}
        title={t('Bind MCP')}
        aria-label={t('Bind MCP')}
        className="g2-mcp-binding-trigger is-inline"
      >
        MCP
      </Button>
    );
  }

  return (
    <div className="g2-mcp-binding">
      <Button
        variant="ghost"
        size="sm"
        data-testid="chat-mcp-badge"
        onClick={() => setOpen((value) => !value)}
        className="g2-mcp-binding-trigger is-inline"
        title={summary.names.join(', ')}
        aria-haspopup="menu"
        aria-expanded={open}
      >
        {summary.serverCount} MCP
        {summary.approxTools > 0 ? ` · ~${summary.approxTools}` : ''}
      </Button>
      {open ? (
        <G2Menu
          data-testid="chat-mcp-badge-popover"
          className="g2-mcp-binding-popover is-inline"
          aria-label={t('Bound MCP')}
        >
          <div className="g2-mcp-binding-popover__summary">
            <p className="g2-mcp-binding-popover__label">
              {t('Bound MCP')}
            </p>
            <ul className="g2-mcp-binding-popover__list">
              {summary.names.map((name) => (
                <li key={name} className="g2-mcp-binding-popover__name">
                  {name}
                </li>
              ))}
            </ul>
          </div>
          {onOpenBind ? (
            <G2MenuItem
              onClick={() => {
                setOpen(false);
                onOpenBind();
              }}
            >
              <YunbaoIcon name="settings" role="metadata" />
              {t('Manage bindings')}
            </G2MenuItem>
          ) : null}
        </G2Menu>
      ) : null}
    </div>
  );
};
