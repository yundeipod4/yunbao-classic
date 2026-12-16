import { forwardRef, useLayoutEffect, useImperativeHandle, useRef } from 'react';
import { Compartment, EditorState, Text, type Extension } from '@codemirror/state';
import { EditorView, keymap, placeholder as cmPlaceholder } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, isolateHistory } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { syntaxHighlighting, HighlightStyle } from '@codemirror/language';
import { tags } from '@lezer/highlight';
import { search, searchKeymap, openSearchPanel } from '@codemirror/search';
import { noteImageWidgets } from './noteImageWidgets';
import { isNoteImageFile, type NoteImageInput, type NoteImageImportResult } from '../services/noteImages';

const viewportMeasureKey = {};

export function resolveNoteViewportOffset(
  measuredOffset: number,
  navigationAnchor: number | null,
): number {
  return navigationAnchor ?? measuredOffset;
}

export function noteViewportTopOffset(
  view: Pick<EditorView, 'documentTop' | 'lineBlockAtHeight' | 'scrollDOM'>,
): number {
  const scrollerTop = view.scrollDOM.getBoundingClientRect().top;
  const visibleHeight = Math.max(0, scrollerTop - view.documentTop);
  return view.lineBlockAtHeight(visibleHeight).from;
}

/**
 * 云宝定制（#56 批次B·CM6）：笔记编辑器——CodeMirror 6 替换 textarea。
 * Markdown 原文保持唯一正文，CodeMirror 管理图片 widget、选区、撤销和查找。
 * 皮肤贴工作台：无边框、继承字色、选区使用低饱和浅蓝。
 */

// 标题阶梯 + 强调 + 行内代码（Live Preview 步1：结构一眼可辨）
const mdHighlight = HighlightStyle.define([
  { tag: tags.heading1, fontSize: 'var(--yunbao-markdown-heading-1)', fontWeight: 'var(--yunbao-g2-weight-heading)' },
  { tag: tags.heading2, fontSize: 'var(--yunbao-markdown-heading-2)', fontWeight: 'var(--yunbao-g2-weight-heading)' },
  { tag: tags.heading3, fontSize: 'var(--yunbao-markdown-heading-3)', fontWeight: 'var(--yunbao-g2-weight-heading)' },
  { tag: tags.heading4, color: 'var(--yunbao-g2-text-muted)', fontSize: 'var(--yunbao-markdown-heading-3)', fontWeight: 'var(--yunbao-g2-weight-heading)' },
  { tag: [tags.heading5, tags.heading6], fontSize: 'var(--yunbao-markdown-heading-3)', fontWeight: 'var(--yunbao-g2-weight-heading)' },
  { tag: tags.strong, color: 'color-mix(in srgb, var(--yunbao-g2-text) 86%, var(--yunbao-g2-text-muted))', fontWeight: 'var(--yunbao-g2-weight-strong)' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strikethrough, textDecoration: 'line-through' },
  { tag: tags.monospace, fontFamily: 'var(--yunbao-font-mono)', fontSize: 'var(--yunbao-product-text-code)' },
  { tag: tags.link, color: 'var(--yunbao-g2-accent-hover)', textDecoration: 'underline' },
  { tag: tags.quote, color: 'var(--color-on-surface-variant)', fontStyle: 'italic' },
  // 标记符（# * ` > 等）淡显——内容为主、语法退后（Live Preview 心法）
  { tag: tags.processingInstruction, color: 'var(--yunbao-g2-text-faint)' },
  { tag: tags.meta, color: 'var(--yunbao-g2-text-faint)' },
]);

const editorTheme = EditorView.theme({
  '&': {
    height: '100%',
    fontFamily: 'var(--yunbao-font-reading)',
    fontSize: 'var(--yunbao-product-text-control)',
    backgroundColor: 'transparent',
  },
  '.cm-scroller': {
    fontFamily: 'inherit',
    lineHeight: 'var(--yunbao-chat-leading-body)',
    padding: '16px 24px',
    overflow: 'auto',
  },
  '.cm-content': { caretColor: 'var(--color-primary)', maxWidth: '100%' },
  '&.cm-focused': { outline: 'none' },
  '.cm-selectionBackground, &.cm-focused .cm-selectionBackground': {
    backgroundColor: 'color-mix(in srgb, var(--color-primary) 12%, transparent) !important',
  },
  '.cm-cursor': { borderLeftColor: 'var(--color-primary)' },
  '.cm-line': { padding: '0' },
});

/** 格式工具栏命令句柄（#56 批次B：B/I/标题/列表/高亮插 md 语法）。 */
export interface NoteSelectionSnapshot {
  documentKey: string;
  historyKey: string | number;
  revision: number;
  content: string;
  from: number;
  to: number;
  text: string;
  before: string;
  after: string;
}

export interface NotesEditorHandle {
  openSearch: () => void;
  insertImages: (files: NoteImageInput[], point?: { x: number; y: number }) => Promise<void>;
  hasPendingImages: () => boolean;
  captureSelection: () => NoteSelectionSnapshot | null;
  isSnapshotCurrent: (snapshot: NoteSelectionSnapshot) => boolean;
  applyProposal: (snapshot: NoteSelectionSnapshot, replacement: string) => boolean;
  /** 选区两侧包裹（无选区=插入占位后光标落中间），如 **粗体**、==高亮==。 */
  wrapSelection: (prefix: string, suffix?: string) => void;
  /** 行首插前缀（标题/列表/引用），已有相同前缀则移除（toggle）。 */
  toggleLinePrefix: (prefix: string) => void;
  /** 评论需要稳定关联原文位置；无选区时 text 为空且范围为当前光标。 */
  getSelection: () => { text: string; from: number; to: number };
  /** 从评论列表回到原文时恢复选区并滚动到视口。 */
  selectRange: (from: number, to: number) => void;
  /** 从文档地图跳到正文位置，不改变用户当前选区。 */
  scrollToOffset: (offset: number) => void;
}

export const NotesEditor = forwardRef<NotesEditorHandle, {
  value: string;
  onChange: (next: string) => void;
  placeholder?: string;
  documentKey?: string;
  /** Loaded document visit; renaming the same note must not reset its history. */
  historyKey?: string | number;
  readOnly?: boolean;
  importImages?: (documentKey: string, files: NoteImageInput[]) => Promise<NoteImageImportResult>;
  resolveImage?: (src: string) => Promise<string>;
  onOpenImage?: (url: string, alt: string) => void;
  onImageStatus?: (message: string) => void;
  onImagesSettled?: () => void;
  onViewportOffsetChange?: (offset: number, documentKey: string) => void;
}>(function NotesEditor({
  value,
  onChange,
  placeholder,
  documentKey = '',
  historyKey = documentKey,
  readOnly = false,
  importImages,
  resolveImage,
  onOpenImage,
  onImageStatus,
  onImagesSettled,
  onViewportOffsetChange,
}, handleRef) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const documentKeyRef = useRef(documentKey);
  const historyKeyRef = useRef(historyKey);
  const revisionRef = useRef(0);
  const extensionsRef = useRef<Extension[]>([]);
  const readOnlyCompartment = useRef(new Compartment());
  const lineSeparatorCompartment = useRef(new Compartment());
  const imageCompartment = useRef(new Compartment());
  const onChangeRef = useRef(onChange);
  const onViewportOffsetChangeRef = useRef(onViewportOffsetChange);
  const imageProps = useRef({ importImages, resolveImage, onOpenImage, onImageStatus, onImagesSettled });
  imageProps.current = { importImages, resolveImage, onOpenImage, onImageStatus, onImagesSettled };
  const imageExtensions = (scope: string) => noteImageWidgets({
    scope,
    resolve: src => imageProps.current.resolveImage?.(src) ?? Promise.reject(new Error('未配置图片来源')),
    open: (url, alt) => imageProps.current.onOpenImage?.(url, alt),
  });
  const pendingImages = useRef(new Set<{ position: number }>());
  const previousImageImport = useRef(Promise.resolve());
  // A document-map click scrolls its source line to the comfortable reading
  // centre. The coloured map node must keep representing that clicked line,
  // rather than immediately switching to the earlier line at the viewport top.
  // Real user interaction with the editor releases this temporary anchor.
  const navigationAnchorRef = useRef<number | null>(null);
  // CodeMirror 的受控同步也会产生 docChanged。若不区分来源，切换笔记时的
  // setContent 会被误判成用户输入，继而触发自动保存并改写 mtime/列表顺序。
  const applyingExternalValueRef = useRef(false);
  onChangeRef.current = onChange;
  onViewportOffsetChangeRef.current = onViewportOffsetChange;

  const requestViewportOffsetReport = (view: EditorView) => {
    const measuredDocumentKey = documentKeyRef.current;
    view.requestMeasure({
      key: viewportMeasureKey,
      read: noteViewportTopOffset,
      write: (measuredOffset) => {
        onViewportOffsetChangeRef.current?.(
          resolveNoteViewportOffset(measuredOffset, navigationAnchorRef.current),
          measuredDocumentKey,
        );
      },
    });
  };

  const releaseNavigationAnchor = (view: EditorView) => {
    if (navigationAnchorRef.current === null) return;
    navigationAnchorRef.current = null;
    requestViewportOffsetReport(view);
  };

  const insertImages = async (files: NoteImageInput[], point?: { x: number; y: number }) => {
    const view = viewRef.current;
    if (!files.length || !view || view.state.readOnly || !imageProps.current.importImages) return;
    const visit = historyKeyRef.current;
    const anchor = { position: point ? view.posAtCoords(point) ?? view.state.selection.main.head : view.state.selection.main.head };
    pendingImages.current.add(anchor);
    const previous = previousImageImport.current;
    let release!: () => void;
    previousImageImport.current = new Promise<void>(resolve => { release = resolve; });
    imageProps.current.onImageStatus?.('正在插入图片…');
    // Same-visit renaming retains the original document/undo history. Only a
    // new visit or editor disposal invalidates this insertion.
    const current = () => viewRef.current === view && historyKeyRef.current === visit && !view.state.readOnly;
    try {
      await previous;
      if (!current()) return;
      if (files.length > 20) throw new Error('一次最多插入 20 张图片');
      const { images, failures } = await imageProps.current.importImages(documentKeyRef.current, files);
      if (!current()) return;
      if (images.length) {
        const position = anchor.position;
        const insert = `${position && view.state.sliceDoc(position - 1, position) !== '\n' ? '\n' : ''}${images.join('\n\n')}\n`;
        view.dispatch({ changes: { from: position, insert },
          selection: { anchor: position + insert.length }, annotations: isolateHistory.of('full'), scrollIntoView: true });
      }
      imageProps.current.onImageStatus?.(failures.length
        ? `已插入 ${images.length} 张图片；${failures.length} 张失败：${failures.join('；')}`
        : `已插入 ${images.length} 张图片`);
    } catch (error) {
      if (current()) imageProps.current.onImageStatus?.(`图片未插入：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      pendingImages.current.delete(anchor);
      release();
      if (current() && !pendingImages.current.size) imageProps.current.onImagesSettled?.();
    }
  };

  useImperativeHandle(handleRef, () => ({
    insertImages,
    hasPendingImages: () => pendingImages.current.size > 0,
    openSearch: () => {
      if (viewRef.current) openSearchPanel(viewRef.current);
    },
    captureSelection: () => {
      const view = viewRef.current;
      if (!view || view.state.readOnly) return null;
      const { from, to } = view.state.selection.main;
      return { documentKey: documentKeyRef.current, historyKey: historyKeyRef.current,
        revision: revisionRef.current, content: view.state.doc.toString(), from, to,
        text: view.state.sliceDoc(from, to), before: view.state.sliceDoc(0, from),
        after: view.state.sliceDoc(to) };
    },
    isSnapshotCurrent: (snapshot) => Boolean(viewRef.current && !viewRef.current.state.readOnly
      && snapshot.documentKey === documentKeyRef.current && snapshot.historyKey === historyKeyRef.current
      && snapshot.revision === revisionRef.current && snapshot.content === viewRef.current.state.doc.toString()),
    applyProposal: (snapshot, replacement) => {
      const view = viewRef.current;
      if (!view || view.state.readOnly || snapshot.documentKey !== documentKeyRef.current
        || snapshot.historyKey !== historyKeyRef.current || snapshot.revision !== revisionRef.current
        || snapshot.content !== view.state.doc.toString()) return false;
      view.dispatch({
        changes: { from: snapshot.from, to: snapshot.to, insert: Text.of(replacement.split(/\r\n?|\n/)) },
        selection: { anchor: snapshot.from + replacement.replace(/\r\n?/g, '\n').length },
        annotations: isolateHistory.of('full'),
        scrollIntoView: true,
      });
      view.focus();
      return true;
    },
    wrapSelection: (prefix: string, suffix = prefix) => {
      const view = viewRef.current;
      if (!view || view.state.readOnly) return;
      const { from, to } = view.state.selection.main;
      const selected = view.state.sliceDoc(from, to);
      const inserted = Text.of(`${prefix}${selected}${suffix}`.split(/\r\n?|\n/));
      view.dispatch({
        changes: { from, to, insert: inserted },
        selection: selected
          ? { anchor: from, head: from + inserted.length }
          : { anchor: from + prefix.length },
      });
      view.focus();
    },
    toggleLinePrefix: (prefix: string) => {
      const view = viewRef.current;
      if (!view || view.state.readOnly) return;
      const { from } = view.state.selection.main;
      const line = view.state.doc.lineAt(from);
      if (line.text.startsWith(prefix)) {
        view.dispatch({ changes: { from: line.from, to: line.from + prefix.length, insert: '' } });
      } else {
        // 换标题级别时先剥旧的 # 前缀
        const stripped = /^#{1,6} /.test(prefix) ? line.text.replace(/^#{1,6} /, '') : line.text;
        view.dispatch({
          changes: { from: line.from, to: line.to, insert: `${prefix}${stripped}` },
        });
      }
      view.focus();
    },
    getSelection: () => {
      const view = viewRef.current;
      if (!view) return { text: '', from: 0, to: 0 };
      const { from, to } = view.state.selection.main;
      return { text: view.state.sliceDoc(from, to), from, to };
    },
    selectRange: (from: number, to: number) => {
      const view = viewRef.current;
      if (!view) return;
      const length = view.state.doc.length;
      const anchor = Math.max(0, Math.min(from, length));
      const head = Math.max(anchor, Math.min(to, length));
      view.dispatch({
        selection: { anchor, head },
        effects: EditorView.scrollIntoView(anchor, { y: 'center' }),
      });
      view.focus();
    },
    scrollToOffset: (offset: number) => {
      const view = viewRef.current;
      if (!view) return;
      const anchor = Math.max(0, Math.min(offset, view.state.doc.length));
      navigationAnchorRef.current = anchor;
      onViewportOffsetChangeRef.current?.(anchor, documentKeyRef.current);
      view.dispatch({ effects: EditorView.scrollIntoView(anchor, { y: 'center' }) });
      requestViewportOffsetReport(view);
      view.focus();
    },
  }));

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    extensionsRef.current = [
        readOnlyCompartment.current.of(EditorState.readOnly.of(readOnly)),
        lineSeparatorCompartment.current.of(EditorState.lineSeparator.of(value.includes('\r\n') ? '\r\n' : '\n')),
        history(),
        search({ top: true }),
        EditorState.phrases.of({
          'Find': '查找', 'Replace': '替换为', 'next': '下一个', 'previous': '上一个',
          'all': '全选匹配', 'match case': '区分大小写', 'regexp': '正则表达式',
          'by word': '全字匹配', 'replace': '替换', 'replace all': '全部替换',
          'close': '关闭', 'Go to line': '跳转到行', 'go': '跳转',
        }),
        keymap.of([...searchKeymap, ...defaultKeymap, ...historyKeymap]),
        markdown({ base: markdownLanguage }),
        imageCompartment.current.of(imageExtensions(documentKey)),
        EditorView.domEventHandlers({
          paste(event) {
            const files = Array.from(event.clipboardData?.files ?? []).filter(isNoteImageFile);
            if (!files.length || !imageProps.current.importImages) return false;
            event.preventDefault();
            void insertImages(files);
            return true;
          },
        }),
        syntaxHighlighting(mdHighlight),
        editorTheme,
        EditorView.lineWrapping,
        cmPlaceholder(placeholder ?? ''),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            for (const anchor of pendingImages.current) anchor.position = update.changes.mapPos(anchor.position, 1);
          }
          if (update.docChanged) revisionRef.current += 1;
          if (update.docChanged && !applyingExternalValueRef.current) {
            onChangeRef.current(update.state.sliceDoc());
          }
          if (update.viewportChanged || update.selectionSet || update.docChanged) {
            requestViewportOffsetReport(update.view);
          }
        }),
      ];
    const state = EditorState.create({ doc: Text.of(value.split(/\r\n?|\n/)), extensions: extensionsRef.current });
    const view = new EditorView({ state, parent: host });
    viewRef.current = view;
    const releaseFromPointer = () => releaseNavigationAnchor(view);
    const releaseFromKeyboard = () => releaseNavigationAnchor(view);
    view.scrollDOM.addEventListener('wheel', releaseFromPointer, { passive: true });
    view.scrollDOM.addEventListener('touchstart', releaseFromPointer, { passive: true });
    view.scrollDOM.addEventListener('pointerdown', releaseFromPointer);
    view.dom.addEventListener('keydown', releaseFromKeyboard);
    requestViewportOffsetReport(view);
    return () => {
      view.scrollDOM.removeEventListener('wheel', releaseFromPointer);
      view.scrollDOM.removeEventListener('touchstart', releaseFromPointer);
      view.scrollDOM.removeEventListener('pointerdown', releaseFromPointer);
      view.dom.removeEventListener('keydown', releaseFromKeyboard);
      view.destroy();
      viewRef.current = null;
    };
    // 只在挂载时建实例；外部 value 变化走下方受控同步 effect
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 受控同步：外部 value（切笔记/AI 应用/版本回滚）与编辑器内容不一致时整体替换
  useLayoutEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const changedDocument = historyKeyRef.current !== historyKey;
    const changedPath = documentKeyRef.current !== documentKey;
    documentKeyRef.current = documentKey;
    if (changedDocument) {
      revisionRef.current += 1;
      historyKeyRef.current = historyKey;
      navigationAnchorRef.current = null;
      // Replacing EditorState clears history, not the editor DOM. A delayed
      // load changes identity and content together, never seeding B with A.
      view.setState(EditorState.create({ doc: Text.of(value.split(/\r\n?|\n/)), extensions: extensionsRef.current }));
      view.scrollDOM.scrollTop = 0;
      onViewportOffsetChangeRef.current?.(0, documentKey);
      requestViewportOffsetReport(view);
    }
    if (changedDocument || changedPath) {
      view.dispatch({ effects: imageCompartment.current.reconfigure(imageExtensions(documentKey)) });
    }
    const lineBreak = value.includes('\r\n') ? '\r\n' : '\n';
    if (view.state.lineBreak !== lineBreak) {
      view.dispatch({ effects: lineSeparatorCompartment.current.reconfigure(EditorState.lineSeparator.of(lineBreak)) });
    }
    if (!changedDocument && view.state.sliceDoc() !== value) {
      navigationAnchorRef.current = null;
      applyingExternalValueRef.current = true;
      try {
        view.dispatch({
          changes: { from: 0, to: view.state.doc.length, insert: Text.of(value.split(/\r\n?|\n/)) },
          annotations: isolateHistory.of('full'),
        });
      } finally {
        applyingExternalValueRef.current = false;
      }
    }
    if (view.state.readOnly !== readOnly) {
      view.dispatch({ effects: readOnlyCompartment.current.reconfigure(EditorState.readOnly.of(readOnly)) });
    }
  }, [value, historyKey, documentKey, readOnly]);

  return <div ref={hostRef} className="g2-notes-editor-host" />;
});
