import { StateField } from '@codemirror/state';
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view';
import { syntaxTree } from '@codemirror/language';

type ImageOptions = {
  scope: string;
  resolve: (src: string) => Promise<string>;
  open: (url: string, alt: string) => void;
};

class NoteImageWidget extends WidgetType {
  constructor(readonly src: string, readonly alt: string, readonly options: ImageOptions) { super(); }
  eq(other: NoteImageWidget) {
    return this.src === other.src && this.alt === other.alt && this.options.scope === other.options.scope;
  }
  toDOM(view: EditorView) {
    const container = document.createElement('div');
    container.className = 'notes-inline-image';
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('aria-label', `查看图片：${this.alt || '图片'}`);
    const img = document.createElement('img');
    img.alt = this.alt;
    img.loading = 'lazy';
    const status = document.createElement('span');
    status.textContent = '图片加载中…';
    status.setAttribute('role', 'status');
    button.append(img);
    container.append(button, status);
    let active = true;
    this.disposals.set(container, () => { active = false; });
    const failed = () => {
      if (!active) return;
      status.textContent = '图片无法加载，请检查图片文件或链接';
      img.hidden = true;
      button.disabled = true;
      view.requestMeasure();
    };
    img.onload = () => { if (active) { status.hidden = true; view.requestMeasure(); } };
    img.onerror = failed;
    button.onclick = () => { if (img.currentSrc) this.options.open(img.currentSrc, this.alt); };
    this.options.resolve(this.src).then(url => { if (active) img.src = url; }, failed);
    return container;
  }
  private disposals = new WeakMap<HTMLElement, () => void>();
  destroy(dom: HTMLElement) { this.disposals.get(dom)?.(); }
  ignoreEvent() { return true; }
}

/** CodeMirror owns positions, incremental Markdown parsing and widget lifecycle.
 * Reveal image syntax on its active line; otherwise show the image itself.
 */
export function noteImageWidgets(options: ImageOptions) {
  return StateField.define<DecorationSet>({
    create: state => build(state),
    update: (value, transaction) => transaction.docChanged || transaction.selection || syntaxTree(transaction.state) !== syntaxTree(transaction.startState)
      ? build(transaction.state) : value,
    provide: field => EditorView.decorations.from(field),
  });
  function build(state: import('@codemirror/state').EditorState): DecorationSet {
    const decorations: import('@codemirror/state').Range<Decoration>[] = [];
    syntaxTree(state).iterate({ enter(node) {
      if (node.name !== 'Image') return;
      const url = node.node.getChild('URL');
      if (!url) return;
      const src = state.sliceDoc(url.from, url.to).replace(/^<|>$/gu, '');
      const raw = state.sliceDoc(node.from, node.to);
      const alt = /^!\[([^\]]*)\]/u.exec(raw)?.[1] ?? '';
      const line = state.doc.lineAt(node.from);
      if (!state.selection.ranges.some(range => range.from <= line.to && range.to >= line.from)) {
        decorations.push(Decoration.replace({}).range(node.from, node.to));
      }
      decorations.push(Decoration.widget({
        widget: new NoteImageWidget(src, alt, options), block: true, side: 1,
      }).range(state.doc.lineAt(node.to).to));
    } });
    return Decoration.set(decorations, true);
  }
}
