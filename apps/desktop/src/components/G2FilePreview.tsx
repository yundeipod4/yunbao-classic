import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';

import { parseChatTextForDisplay } from '../services/chatMediaContent';
import { renderChatMarkdown } from './chatContentRender';
import { IconButton } from './ui/IconButton';
import { G2IconGlyph } from './ui/G2IconGlyph';
import { G2Menu, G2MenuItem, positionG2AnchoredMenu } from './ui/G2Menu';
import { PanelHeader } from './ui/PanelHeader';
import { SegmentedControl } from './ui/SegmentedControl';
import { YunbaoIcon } from './ui/YunbaoIcon';
import { Button } from './ui/Button';
import { formatPreviewJson, parsePreviewCsv } from './filePreviewData';
export { extractPreviewFrontmatter } from '../services/markdownBlocks';

export type G2FilePreviewFile = {
  name: string;
  content: string;
  line?: number;
  mediaSrc?: string;
  mediaRevision?: number;
  plain?: boolean;
  isBinary?: boolean;
  binaryHint?: string;
  loading?: boolean;
  refreshing?: boolean;
  error?: string;
  skillSource?: { target: import('@yunbao/workstation-shared-types').YunbaoSkillSourceTarget; key?: string; revision?: number };
  savedResult?: Extract<import('../services/workspacePathLinks').MessagePathResolution, {kind: 'saved-result' | 'skill-result'}>;
};

type PreviewMode = 'preview' | 'source';
type ImageFit = 'fit' | 'actual';

function resolveRelativePath(path: string, base: string): string {
  const result = base ? base.split('/').filter(Boolean) : [];
  for (const part of path.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..' && result.length && result.at(-1) !== '..') result.pop();
    else result.push(part);
  }
  return `${base.startsWith('/') ? '/' : ''}${result.join('/')}`;
}

export function resolvePreviewLinkedPath(path: string, previewPath: string): string {
  if (/^(?:https?:|mailto:|tel:|data:|blob:|[a-z]:[\\/]|~[\\/])/iu.test(path) || path.startsWith('/')) {
    return path;
  }
  const normalizedPreviewPath = previewPath.replaceAll('\\', '/');
  const slash = normalizedPreviewPath.lastIndexOf('/');
  const base = slash >= 0 ? normalizedPreviewPath.slice(0, slash) || '/' : '';
  // Shared Markdown has already separated suffixes and decoded the local
  // target. A # or ? that remains here is a literal part of its filename.
  return resolveRelativePath(path, base);
}

export function G2FilePreview({
  file,
  language = 'zh',
  onOpenPath,
  onOpenExternal,
  onReveal,
  onRefresh,
  workspaceRunId,
  onResolveWorkspaceMedia,
}: {
  file: G2FilePreviewFile;
  language?: 'zh' | 'en';
  onOpenPath?: (path: string, line?: number) => void;
  onOpenExternal?: () => void;
  onReveal?: () => void;
  onRefresh?: () => void;
  workspaceRunId?: string;
  onResolveWorkspaceMedia?: (path: string, runId: string) => Promise<string>;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const menuTriggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [mode, setMode] = useState<PreviewMode>(file.line ? 'source' : 'preview');
  const [imageFit, setImageFit] = useState<ImageFit>('fit');
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPosition, setMenuPosition] = useState({
    top: 0,
    left: 0,
  });
  const [copied, setCopied] = useState<'path' | 'content' | null>(null);
  const [copyError, setCopyError] = useState<string | null>(null);
  const [failedImageSrc, setFailedImageSrc] = useState<string | null>(null);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copyAttempt = useRef(0);

  const structuredType = !file.plain && !file.isBinary && !file.mediaSrc
    ? /\.(json|csv)$/iu.exec(file.name)?.[1].toLowerCase() : undefined;
  const sourceText = useMemo(() => file.plain || /\.(json|csv)$/iu.test(file.name)
    ? file.content : parseChatTextForDisplay(file.content).text, [file.plain, file.name, file.content]);
  const json = useMemo(() => structuredType === 'json' ? formatPreviewJson(sourceText) : undefined, [structuredType, sourceText]);
  const csv = useMemo(() => structuredType === 'csv' ? parsePreviewCsv(sourceText) : undefined, [structuredType, sourceText]);
  const displayText = mode === 'preview' && json ? json.text : sourceText;
  const lines = useMemo(() => displayText.split('\n'), [displayText]);
  const formatError = mode === 'preview' ? json?.error || csv?.error : undefined;
  const isMarkdown = /\.(?:md|mdx)$/iu.test(file.name) && !file.plain && !file.isBinary;
  const canCopyContent = !file.mediaSrc && !file.isBinary;
  const hasMoreActions = Boolean(onOpenExternal || canCopyContent);
  const displayName = file.name.replaceAll('\\', '/').split('/').filter(Boolean).at(-1) || file.name;
  const resolveImageSrc = useCallback(async (src: string) => {
    if (!onResolveWorkspaceMedia || !workspaceRunId) throw new Error('File workspace is unavailable');
    const path = resolvePreviewLinkedPath(src, file.name);
    const url = await onResolveWorkspaceMedia(path, workspaceRunId);
    return file.mediaRevision === undefined
      ? url
      : `${url}${url.includes('?') ? '&' : '?'}preview=${file.mediaRevision}`;
  }, [file.name, file.mediaRevision, workspaceRunId, onResolveWorkspaceMedia]);

  useLayoutEffect(() => {
    setMode(file.line ? 'source' : 'preview');
    setImageFit('fit');
    setMenuOpen(false);
    setCopied(null);
    setCopyError(null);
    return () => {
      copyAttempt.current += 1;
      if (copyTimer.current) clearTimeout(copyTimer.current);
    };
  }, [file.name, file.line, workspaceRunId]);

  useEffect(() => {
    const line = file.line;
    if (!line) return;
    const frame = window.requestAnimationFrame(() => {
      const target = rootRef.current?.querySelector<HTMLElement>(`[data-preview-line="${line}"]`);
      const body = target?.closest<HTMLElement>('.g2-file-preview-body');
      if (target && body) {
        const bodyRect = body.getBoundingClientRect();
        const targetRect = target.getBoundingClientRect();
        body.scrollTop += targetRect.top - bodyRect.top - body.clientHeight / 2 + targetRect.height / 2;
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [file.line, file.name, file.loading, mode, workspaceRunId]);

  const copy = async (kind: 'path' | 'content', value: string) => {
    const attempt = ++copyAttempt.current;
    setCopyError(null);
    try {
      await navigator.clipboard.writeText(value);
      if (attempt !== copyAttempt.current) return;
      setCopied(kind);
      if (copyTimer.current) clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopied(null), 1400);
    } catch (error) {
      if (attempt !== copyAttempt.current) return;
      setCopyError(error instanceof Error ? error.message : String(error));
    }
  };

  const closeMenu = useCallback(() => setMenuOpen(false), []);
  const measureMenu = useCallback(() => {
    const trigger = menuTriggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const menuWidth = menuRef.current?.offsetWidth ?? 0;
    const menuHeight = menuRef.current?.offsetHeight ?? 0;
    setMenuPosition(positionG2AnchoredMenu(
      { top:rect.top, bottom:rect.bottom, right:rect.right, left:rect.right - menuWidth },
      { width:menuWidth, height:menuHeight }, { width:window.innerWidth, height:window.innerHeight },
    ));
  }, []);

  useLayoutEffect(() => {
    if (!menuOpen) return undefined;
    measureMenu();
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (menuTriggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      closeMenu();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeMenu();
    };
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', closeMenu);
    window.addEventListener('scroll', measureMenu, true);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', closeMenu);
      window.removeEventListener('scroll', measureMenu, true);
    };
  }, [closeMenu, measureMenu, menuOpen]);

  return (
    <div
      ref={rootRef}
      data-file-preview-owner="g2-file-preview"
      className={`g2-file-preview${file.refreshing ? ' is-refreshing' : ''}`}
      aria-busy={Boolean(file.loading || file.refreshing)}
    >
      {!file.loading ? <PanelHeader
        data-file-preview-header="panel-header"
        title={displayName}
        titleTooltip={file.name}
        subtitle={file.skillSource ? `${file.skillSource.key ?? 'Skill'} · 修订 ${file.skillSource.revision ?? '—'}`
          : file.savedResult ? `${file.savedResult.kind === 'skill-result' ? file.savedResult.target.key + ' · ' : ''}已保存的工具返回${file.savedResult.target.truncated ? '（仅保留部分）' : ''}` : undefined}
        closable={false}
      >
        <div className="g2-file-preview-actions">
          {onRefresh ? <Button variant="secondary" size="sm" disabled={file.loading || file.refreshing} onClick={onRefresh}>
            {language === 'zh' ? '刷新' : 'Refresh'}
          </Button> : null}
          {isMarkdown || structuredType ? (
            <SegmentedControl<PreviewMode>
              value={mode}
              size="xs"
              ariaLabel={language === 'zh' ? '预览模式' : 'Preview mode'}
              options={[
                { id: 'preview', label: language === 'zh' ? '预览' : 'Preview' },
                { id: 'source', label: language === 'zh' ? '源码' : 'Source' },
              ]}
              onChange={setMode}
            />
          ) : null}
          {file.mediaSrc ? (
            <SegmentedControl<ImageFit>
              value={imageFit}
              size="xs"
              ariaLabel={language === 'zh' ? '图片尺寸' : 'Image size'}
              options={[
                { id: 'fit', label: language === 'zh' ? '适应' : 'Fit' },
                { id: 'actual', label: language === 'zh' ? '原始' : 'Actual' },
              ]}
              onChange={setImageFit}
            />
          ) : null}
          <IconButton
            size="sm"
            className={copied === 'path' ? 'is-copied' : ''}
            label={copied === 'path'
              ? (language === 'zh' ? '已复制' : 'Copied')
              : (language === 'zh' ? '复制路径' : 'Copy path')}
            onClick={() => copy('path', file.name)}
          >
            <G2IconGlyph name={copied === 'path' ? 'check' : 'link'} size={16} />
          </IconButton>
          {onReveal ? (
            <IconButton
              size="sm"
              label={language === 'zh' ? '显示' : 'Reveal'}
              onClick={onReveal}
            >
              <G2IconGlyph name="folder" size={16} />
            </IconButton>
          ) : null}
          {hasMoreActions ? (
            <IconButton
              ref={menuTriggerRef}
              size="sm"
              label={language === 'zh' ? '更多操作' : 'More actions'}
              aria-expanded={menuOpen}
              aria-haspopup="menu"
              onClick={() => setMenuOpen((current) => !current)}
            >
              <G2IconGlyph name="dots-horizontal" size={16} />
            </IconButton>
          ) : null}
          {menuOpen ? createPortal(
            <G2Menu
              ref={menuRef}
              className="g2-file-preview-menu"
              style={{
                '--g2-file-preview-menu-top': `${menuPosition.top}px`,
                '--g2-file-preview-menu-left': `${menuPosition.left}px`,
              } as React.CSSProperties}
              onClick={(event) => event.stopPropagation()}
            >
              {onOpenExternal ? (
                <G2MenuItem onClick={() => {
                  closeMenu();
                  onOpenExternal();
                }}>
                  <G2IconGlyph name="external-link" size={14} />
                  {language === 'zh' ? '打开' : 'Open'}
                </G2MenuItem>
              ) : null}
              {canCopyContent ? (
                <G2MenuItem onClick={() => {
                  closeMenu();
                  copy('content', sourceText);
                }}>
                  <G2IconGlyph name="copy" size={14} />
                  {language === 'zh' ? '复制' : 'Copy'}
                </G2MenuItem>
              ) : null}
            </G2Menu>, document.body
          ) : null}
        </div>
      </PanelHeader> : null}

      {copyError ? <div role="alert" className="g2-file-preview-notice">{copyError}</div> : null}
      {!file.loading && formatError ? <div role="alert" className="g2-file-preview-notice">
        {language === 'zh' ? '格式无法预览，显示原文：' : 'Cannot format; showing source: '}{formatError}
      </div> : null}
      {!file.loading && mode === 'preview' && csv?.truncated && !csv.error ? <div role="status" className="g2-file-preview-limit">
        {language === 'zh' ? '仅预览前 200 条记录、每条前 100 列；切换源码或系统打开查看其余内容。' : 'Preview limited to 200 records and 100 columns. Use Source or open externally for the rest.'}
      </div> : null}
      {file.error ? <div role="alert" className="g2-file-preview-notice">{file.error}</div> : null}
      {file.mediaSrc && failedImageSrc === file.mediaSrc ? (
        <div role="alert" className="g2-file-preview-notice">
          {language === 'zh' ? '图片加载失败，请刷新或使用系统打开。' : 'Image failed to load. Refresh or open it externally.'}
        </div>
      ) : null}
      {file.loading ? (
        <div className="g2-file-preview-loading" role="status">
          <span className="g2-file-preview-spinner" aria-hidden="true" />
          {language === 'zh' ? '正在加载…' : 'Loading…'}
        </div>
      ) : file.error && !file.content && !file.mediaSrc ? null : file.mediaSrc ? (
        <div className="g2-file-preview-body g2-file-preview-image-wrap">
          <img
            src={file.mediaSrc}
            alt={file.name}
            className={`g2-file-preview-image${imageFit === 'actual' ? ' is-actual' : ''}`}
            onError={(event) => setFailedImageSrc(event.currentTarget.src)}
            onLoad={() => setFailedImageSrc(null)}
          />
        </div>
      ) : file.isBinary ? (
        <div className="g2-file-preview-body g2-file-preview-binary-wrap">
          <div className="g2-file-preview-binary-card">
            <YunbaoIcon name="description" role="control" />
            <span>{file.binaryHint || (language === 'zh' ? '无法直接预览该文件' : 'This file cannot be previewed')}</span>
          </div>
        </div>
      ) : csv && !csv.error && mode === 'preview' ? (
        <div className="g2-file-preview-body g2-file-preview-table-wrap" tabIndex={0} role="region" aria-label={language === 'zh' ? 'CSV 表格预览' : 'CSV table preview'}>
          <table className="g2-file-preview-table" aria-label={displayName}>
            <tbody>{csv.rows.map((row, rowIndex) => <tr key={rowIndex}>
              <th scope="row">{rowIndex + 1}</th>
              {row.map((cell, column) => <td key={column}>{cell}</td>)}
            </tr>)}</tbody>
          </table>
        </div>
      ) : isMarkdown && mode === 'preview' ? (
        <div className="g2-file-preview-body g2-file-preview-markdown">
          {renderChatMarkdown(sourceText, {
            resolveImageSrc,
            imageScope: JSON.stringify([workspaceRunId, file.name]),
            onOpenPath: onOpenPath
              ? (path, line) => onOpenPath(resolvePreviewLinkedPath(path, file.name), line)
              : undefined,
          })}
        </div>
      ) : (
        <div className="g2-file-preview-body g2-file-preview-code">
          <div className="g2-file-preview-line-table">
            {lines.map((line, index) => {
              const lineNumber = index + 1;
              const target = file.line === lineNumber && (!structuredType || mode === 'source');
              return (
                <div
                  key={lineNumber}
                  data-preview-line={lineNumber}
                  data-line={lineNumber}
                  className={`g2-file-preview-line${target ? ' is-target' : ''}`}
                >
                  <span className="g2-file-preview-gutter">{lineNumber}</span>
                  <span className="g2-file-preview-line-text">
                    {line || ' '}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
