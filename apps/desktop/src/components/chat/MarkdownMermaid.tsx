import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react';
import { renderMermaid } from '../../services/markdownMermaid';
import { exportDiagramSvg } from '../../services/sessionExport';
import { shikiThemeSnapshot, subscribeShikiTheme } from '../../services/shikiHighlighter';
import { useOptionalLanguage } from '../LanguageContext';
import { SegmentedControl } from '../ui/SegmentedControl';
import { Dialog } from '../ui/Dialog';
import { IconButton } from '../ui/IconButton';
import { YunbaoIcon } from '../ui/YunbaoIcon';

export function MarkdownMermaid({ code, closed, children }: {
  code: string; closed: boolean;
  children: (parts: {preview?: ReactNode; notice?: ReactNode; headerControls: ReactNode; headerActions: ReactNode}) => ReactNode;
}) {
  const id = `mermaid-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const theme = useSyncExternalStore(subscribeShikiTheme, shikiThemeSnapshot, () => 'github-light');
  const language = useOptionalLanguage();
  const zh = language?.language === 'zh';
  const [view, setView] = useState<'source' | 'preview'>('preview');
  const [result, setResult] = useState<{code: string; theme: string; svg?: string; error?: string} | null>(null);
  const [expandedCode, setExpandedCode] = useState<string | null>(null);
  const [viewport, setViewport] = useState({ code, scale: 100, x: 0, y: 0 });
  const position = viewport.code === code ? viewport : { code, scale: 100, x: 0, y: 0 };
  const drag = useRef<{ id: number; x: number; y: number; target: HTMLDivElement } | null>(null);
  const stopDrag = useCallback(function stopDrag() {
    const active = drag.current;
    drag.current = null;
    window.removeEventListener('blur', stopDrag);
    if (active?.target.hasPointerCapture(active.id)) active.target.releasePointerCapture(active.id);
  }, []);
  const exportVisit = useRef<{ code: string } | null>({ code });
  if (exportVisit.current?.code !== code) exportVisit.current = { code };
  const [exportState, setExportState] = useState<{ visit: object; busy?: boolean; message?: string } | null>(null);
  useEffect(() => {
    const visit = exportVisit.current ?? { code };
    exportVisit.current = visit;
    return () => { if (exportVisit.current === visit) exportVisit.current = null; };
  }, [code]);
  useEffect(() => { setExpandedCode(null); }, [code]);
  useEffect(() => {
    if (!closed) return;
    const controller = new AbortController();
    void renderMermaid(id, code, theme === 'github-dark', controller.signal).then(svg => {
      if (!controller.signal.aborted) setResult({ code, theme, svg });
    }).catch(error => {
      if (!controller.signal.aborted) setResult({ code, theme, error: error instanceof Error ? error.message : String(error) });
    });
    return () => controller.abort();
  }, [id, code, theme, closed]);
  const current = result?.code === code && result.theme === theme ? result : null;
  const preview = view === 'preview' && closed && current?.svg;
  const expanded = expandedCode === code && closed && Boolean(current?.svg);
  useEffect(() => stopDrag, [code, view, expanded, closed, theme, stopDrag]);
  const touchPanEnabled = expanded || position.scale > 100;
  const activeExport = exportState?.visit === exportVisit.current ? exportState : null;
  const zoomControls = <div className="g2-mermaid-zoom">
    <IconButton size="sm" label={zh ? '放大' : 'Zoom in'} disabled={position.scale >= 300}
      onClick={() => setViewport({ ...position, scale: Math.min(300, position.scale + 10) })}><YunbaoIcon name="zoom_in" role="control" /></IconButton>
    <IconButton size="sm" label={zh ? '缩小' : 'Zoom out'} disabled={position.scale <= 50}
      onClick={() => setViewport({ ...position, scale: Math.max(50, position.scale - 10) })}><YunbaoIcon name="zoom_out" role="control" /></IconButton>
    <IconButton size="sm" className="g2-mermaid-zoom-reset" label={`${position.scale}% · ${zh ? '重置缩放' : 'Reset zoom'}`}
      onClick={() => setViewport({ code, scale: 100, x: 0, y: 0 })}>{position.scale}%</IconButton>
  </div>;
  const canvas = (svg: string) => <div className="g2-mermaid-preview" role="img" aria-label="Mermaid" data-touch-pan={touchPanEnabled || undefined}
    onPointerDown={event => {
      if (event.button !== 0 || drag.current || (event.pointerType === 'touch' && !touchPanEnabled)) return;
      event.preventDefault();
      drag.current = { id: event.pointerId, x: event.clientX - position.x, y: event.clientY - position.y, target: event.currentTarget };
      event.currentTarget.setPointerCapture(event.pointerId);
      window.addEventListener('blur', stopDrag);
    }}
    onPointerMove={event => {
      if (drag.current?.id !== event.pointerId) return;
      if (event.buttons === 0) { stopDrag(); return; }
      setViewport({ ...position,
        x: event.clientX - drag.current.x, y: event.clientY - drag.current.y });
    }}
    onPointerUp={event => { if (drag.current?.id === event.pointerId) stopDrag(); }}
    onPointerCancel={event => { if (drag.current?.id === event.pointerId) stopDrag(); }}
    onLostPointerCapture={event => { if (drag.current?.id === event.pointerId) stopDrag(); }}>
    <div className="g2-mermaid-canvas" style={{ '--mermaid-pan-x': `${position.x}px`,
      '--mermaid-pan-y': `${position.y}px`, '--mermaid-scale': position.scale / 100 } as CSSProperties}
      dangerouslySetInnerHTML={{ __html: svg }} />
  </div>;
  return <div data-diagram="mermaid" className="g2-mermaid">
    {children({
      preview: preview ? <div className="g2-mermaid-viewport">
        {!expanded ? <><div className="g2-mermaid-inline-zoom">{zoomControls}</div>{canvas(current.svg!)}</>
          : <div className="g2-mermaid-preview" aria-hidden="true" />}
      </div> : undefined,
      notice: <>{current?.error ? <div role="status" className="g2-markdown-render-error">{current.error}</div> : null}
        {activeExport?.message ? <div role="status" className="g2-mermaid-export-status">{activeExport.message}</div> : null}</>,
      headerActions: <>
        <IconButton size="sm" className="g2-markdown-code-action" label={zh ? '导出' : 'Export'}
          disabled={!closed || !current?.svg || activeExport?.busy} onClick={async () => {
            const visit = exportVisit.current!;
            setExportState({ visit, busy: true });
            try {
              const message = await exportDiagramSvg(`mermaid-diagram-${Date.now()}.svg`, current!.svg!);
              if (visit === exportVisit.current) setExportState({ visit, message });
            } catch (error) {
              if (visit === exportVisit.current) setExportState({ visit, message: String(error) });
            }
          }}><YunbaoIcon name="download" role="control" /></IconButton>
        <IconButton size="sm" className="g2-markdown-code-action" label={zh ? '打开' : 'Open'}
          disabled={!closed || !current?.svg} aria-haspopup="dialog" aria-expanded={expanded}
          onClick={event => { stopDrag(); event.currentTarget.focus(); setExpandedCode(code); }}><YunbaoIcon name="fullscreen" role="control" /></IconButton>
      </>,
      headerControls: <div className="g2-markdown-mode-toggle"><SegmentedControl<'source' | 'preview'> value={view} onChange={value => { stopDrag(); setView(value); }}
        ariaLabel={zh ? '图表视图' : 'Diagram view'} options={[
          { id: 'preview', label: zh ? '预览' : 'Preview' },
          { id: 'source', label: zh ? '代码' : 'Code' },
        ]} /></div>,
    })}
    {expanded ? <Dialog ariaLabel="Mermaid" header={zoomControls} closeLabel={zh ? '关闭' : 'Close'}
      padded={false} panelClassName="g2-mermaid-dialog" purpose="mermaid" onClose={() => { stopDrag(); setExpandedCode(null); }}>
      {canvas(current!.svg!)}
    </Dialog> : null}
  </div>;
}
