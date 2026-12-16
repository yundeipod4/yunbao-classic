import { YunbaoIcon } from '../ui/YunbaoIcon';
import {
  ToolChipLabel,
  ToolGlyphIcon,
  type ToolShellProps,
  ToolStatusIcon,
} from './ToolRendererPrimitives';

/** Latest G2 ToolDisclosure line; tool-specific content is supplied through semantic slots. */
export function ToolLine({
  step,
  metadata,
  t,
  summary,
  trailing,
  open,
  expandable,
  onToggle,
  children,
  sourceBlockId,
}: ToolShellProps) {
  const inlineCount = metadata.chip?.kind === 'lines' || metadata.chip?.kind === 'results';
  const showStatus = step.status !== 'completed' || metadata.family === 'todo';
  return (
    <div
      data-ordered-block={sourceBlockId}
      data-tool-id={step.id}
      data-testid="agent-tool-step"
      data-tool-shell={metadata.shell}
      data-tool-renderer={metadata.route}
      data-tool-family={metadata.family}
      data-tool-glyph={metadata.glyph}
      data-status={step.status}
      className={`tool-line${open ? ' open' : ''}${expandable ? ' expandable' : ''}${step.status === 'failed' ? ' err' : ''}`}
    >
      <div
        data-testid="tool-disclosure"
        onClick={() => {
          if (expandable) onToggle();
        }}
        className={`tl-head${expandable ? ' clickable' : ''}`}
      >
        <span className="tl-ic" aria-hidden>
          <ToolGlyphIcon glyph={metadata.glyph} />
        </span>
        <span className="tl-main">
          <span className="tl-lead">
          <span className="tl-name">{t(metadata.labelKey)}</span>
          {summary ? (
            (metadata.family === 'read' || metadata.family === 'grep') && typeof summary !== 'string'
              ? summary
              : (
                <span className={metadata.family === 'bash' ? 'tl-mono' : 'tl-dim'} title={typeof summary === 'string' ? summary : undefined}>
                  {summary}
                </span>
              )
          ) : null}
          {inlineCount ? <ToolChipLabel chip={metadata.chip} t={t} /> : null}
          {expandable ? (
            <button
              type="button"
              className="tl-car"
              aria-expanded={open}
              aria-label={open ? t('Hide details') : t('Show details')}
              onClick={(event) => {
                event.stopPropagation();
                onToggle();
              }}
            >
              <YunbaoIcon name="chevron_right" role="metadata" className="tl-car-ic" />
            </button>
          ) : null}
          </span>
        </span>
        <span className="tl-tail">
          {trailing ?? (metadata.family === 'todo'
            ? !open && metadata.chip?.kind === 'progress'
              ? <span className="g2-tool-chip">{metadata.chip.done} / {metadata.chip.total}</span> : null
            : inlineCount ? null : <ToolChipLabel chip={metadata.chip} t={t} />)}
          {showStatus ? <span
            className={`tl-status${step.status === 'completed' ? ' ok' : step.status === 'failed' ? ' error' : ''}`}
            role="status"
            aria-label={step.status === 'awaiting' ? t('Awaiting approval') : step.status}
          >
            <ToolStatusIcon status={step.status} />
          </span> : null}
        </span>
      </div>
      {expandable ? (
        <div className={`tl-body${open ? ' open' : ''}`} inert={!open}>
          <div className="tl-body-inner"><div className="tl-body-content">{children}</div></div>
        </div>
      ) : null}
    </div>
  );
}
