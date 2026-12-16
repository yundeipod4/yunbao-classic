import { useRef, useState } from 'react';
import { PlainPathText } from '../chatContentRender';

import type { NotificationItem, NotificationStatus } from '../../types';
import { G2IconGlyph, type G2IconName } from '../ui/G2IconGlyph';

type NotificationCardProps = {
  items: readonly NotificationItem[];
  t: (key: string) => string;
};

const STATUS_ICONS: Record<NotificationStatus, G2IconName> = {
  completed: 'check',
  failed: 'warning',
  timed_out: 'clock',
  killed: 'stop',
  lost: 'warning',
  info: 'info',
};

export function resolveNotificationStatus(item: NotificationItem): NotificationStatus {
  if (item.status) return item.status;
  for (const status of ['completed', 'failed', 'timed_out', 'killed', 'lost'] as const) {
    if (item.type.endsWith(`.${status}`)) return status;
  }
  return 'info';
}

function severityClass(item: NotificationItem): 'ok' | 'error' | 'warn' | 'info' {
  const status = resolveNotificationStatus(item);
  if (status === 'completed') return 'ok';
  if (status === 'failed' || status === 'timed_out' || status === 'lost') return 'error';
  if (status === 'killed') return 'warn';
  if (item.severity === 'error') return 'error';
  if (item.severity === 'warning') return 'warn';
  return 'info';
}

function statusIcon(item: NotificationItem): G2IconName {
  const status = resolveNotificationStatus(item);
  if (status === 'info' && item.sourceKind === 'subagent') return 'robot';
  return STATUS_ICONS[status];
}

function sourceKindLabel(item: NotificationItem, t: NotificationCardProps['t']): string {
  return t(item.sourceKind === 'subagent' ? 'Subagent' : 'Background task');
}

function notificationTitle(item: NotificationItem, t: NotificationCardProps['t']): string {
  const status = resolveNotificationStatus(item);
  const template = {
    completed: '{kind} completed',
    failed: '{kind} failed',
    timed_out: '{kind} timed out',
    killed: '{kind} killed',
    lost: '{kind} lost',
    info: '{kind} notification',
  }[status];
  return t(template).replace('{kind}', sourceKindLabel(item, t));
}

function notificationStatusLabel(
  item: NotificationItem,
  t: NotificationCardProps['t'],
): string {
  return t(resolveNotificationStatus(item).replace('_', ' '));
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function fullTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function compactTime(value: string, yesterdayLabel: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const day = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const time = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  if (day === today) return time;
  if (day === today - 86_400_000) return `${yesterdayLabel} ${time}`;
  if (date.getFullYear() === now.getFullYear()) {
    return `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${time}`;
  }
  return fullTime(value);
}

function NotificationTime({ time, t }: { time: string; t: NotificationCardProps['t'] }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <button
      type="button"
      className="g2-notification-time"
      onClick={(event) => {
        event.stopPropagation();
        setExpanded((current) => !current);
      }}
    >
      {expanded ? fullTime(time) : compactTime(time, t('Yesterday'))}
    </button>
  );
}

function NotificationDetail({
  item,
  itemKey,
  open,
  copied,
  onCopyPath,
  t,
}: {
  item: NotificationItem;
  itemKey: string;
  open: boolean;
  copied: boolean;
  onCopyPath: (path: string, key: string) => void;
  t: NotificationCardProps['t'];
}) {
  return (
    <div className="g2-notification-detail" hidden={!open}>
      <div className="g2-notification-fields">
        <span className="g2-notification-field-key">{t('Type')}</span>
        <span className="g2-notification-field-value">{item.type}</span>
        <span className="g2-notification-field-key">{t('Source')}</span>
        <span className="g2-notification-field-value">
          {item.sourceKind} · {item.sourceId}
        </span>
        <span className="g2-notification-field-key">{t('Severity')}</span>
        <span className="g2-notification-field-value">{item.severity || '—'}</span>
      </div>

      {item.body ? <div className="g2-notification-body"><PlainPathText text={item.body} /></div> : null}

      {item.outputFile ? (
        <div className="g2-notification-output">
          <G2IconGlyph className="g2-notification-output-icon" name="file-text" size={16} />
          <span className="g2-notification-output-path" title={item.outputFile.path}>
            <PlainPathText text={item.outputFile.path} />
          </span>
          <button
            className="g2-notification-copy"
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              onCopyPath(item.outputFile!.path, itemKey);
            }}
          >
            {copied ? t('Copied') : t('Copy path')}
          </button>
        </div>
      ) : null}

      <details className="g2-notification-raw">
        <summary>
          <G2IconGlyph className="g2-notification-raw-chevron" name="chevron-right" size={16} />
          <span>{t('Raw payload')}</span>
        </summary>
        <pre>{item.raw}</pre>
      </details>
    </div>
  );
}

function NotificationRow({
  item,
  itemKey,
  compact,
  open,
  copied,
  onToggle,
  onCopyPath,
  t,
}: {
  item: NotificationItem;
  itemKey: string;
  compact?: boolean;
  open: boolean;
  copied: boolean;
  onToggle: () => void;
  onCopyPath: (path: string, key: string) => void;
  t: NotificationCardProps['t'];
}) {
  const severity = severityClass(item);
  return (
    <div
      className={`${compact ? 'g2-notification-group-item' : 'g2-notification-card'} is-${severity}${open ? ' is-open' : ''}`}
      {...(!compact ? {
        'data-surface-owner': 'g2-notification-card',
        'data-testid': 'activity-notice',
      } : {})}
    >
      <button
        className="g2-notification-head"
        type="button"
        aria-expanded={open}
        onClick={onToggle}
      >
        <span className="g2-notification-chip">
          <G2IconGlyph name={statusIcon(item)} size={16} />
        </span>
        <span className="g2-notification-main">
          <span className="g2-notification-title">{notificationTitle(item, t)}</span>
          <span className="g2-notification-subtitle">{item.title}</span>
        </span>
        <span className="g2-notification-side">
          <span className="g2-notification-status">{notificationStatusLabel(item, t)}</span>
          {item.createdAt ? <NotificationTime time={item.createdAt} t={t} /> : null}
          <G2IconGlyph className="g2-notification-chevron" name="chevron-right" size={16} />
        </span>
      </button>
      <NotificationDetail
        item={item}
        itemKey={itemKey}
        open={open}
        copied={copied}
        onCopyPath={onCopyPath}
        t={t}
      />
    </div>
  );
}

export function NotificationCard({ items, t }: NotificationCardProps) {
  const [groupOpen, setGroupOpen] = useState(false);
  const [openItems, setOpenItems] = useState<ReadonlySet<string>>(new Set());
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  if (!items.length) return null;

  const itemKey = (item: NotificationItem, index: number) => (
    item.id ? `${item.id}#${index}` : `notification-${index}`
  );
  const toggleItem = (key: string) => {
    setOpenItems((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };
  const copyPath = (path: string, key: string) => {
    if (typeof navigator === 'undefined' || !navigator.clipboard) return;
    void navigator.clipboard.writeText(path).then(() => {
      setCopiedKey(key);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopiedKey(null);
      }, 1_200);
    }).catch(() => undefined);
  };

  if (items.length === 1 && items[0]) {
    const key = itemKey(items[0], 0);
    return (
      <NotificationRow
        item={items[0]}
        itemKey={key}
        open={openItems.has(key)}
        copied={copiedKey === key}
        onToggle={() => toggleItem(key)}
        onCopyPath={copyPath}
        t={t}
      />
    );
  }

  const summary = items.map((item) => item.title).filter(Boolean).join(' · ');
  return (
    <div
      className={`g2-notification-group${groupOpen ? ' is-open' : ''}`}
      data-surface-owner="g2-notification-group"
      data-testid="activity-notice"
    >
      <button
        className="g2-notification-head"
        type="button"
        aria-expanded={groupOpen}
        onClick={() => setGroupOpen((current) => !current)}
      >
        <span className="g2-notification-chip">
          <G2IconGlyph name="terminal" size={16} />
        </span>
        <span className="g2-notification-main">
          <span className="g2-notification-title">
            {t('{n} notifications').replace('{n}', String(items.length))}
          </span>
          <span className="g2-notification-subtitle">{summary}</span>
        </span>
        <span className="g2-notification-side">
          <span className="g2-notification-dots">
            {items.map((item, index) => (
              <span
                key={itemKey(item, index)}
                className={`g2-notification-dot is-${severityClass(item) === 'ok'
                  ? 'done'
                  : severityClass(item)}`}
              />
            ))}
          </span>
          <G2IconGlyph className="g2-notification-chevron" name="chevron-right" size={16} />
        </span>
      </button>

      <div className="g2-notification-group-list" hidden={!groupOpen}>
        {items.map((item, index) => {
          const key = itemKey(item, index);
          return (
            <NotificationRow
              key={key}
              item={item}
              itemKey={key}
              compact
              open={openItems.has(key)}
              copied={copiedKey === key}
              onToggle={() => toggleItem(key)}
              onCopyPath={copyPath}
              t={t}
            />
          );
        })}
      </div>
    </div>
  );
}
