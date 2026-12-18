// 工作台编辑器入口：CodeMirror 6（开源成熟编辑器），只做主题与集成。
import { EditorView, lineNumbers, highlightActiveLine, highlightActiveLineGutter, drawSelection, keymap } from '@codemirror/view';
import { EditorState } from '@codemirror/state';
import { history, defaultKeymap, historyKeymap, indentWithTab } from '@codemirror/commands';
import { searchKeymap } from '@codemirror/search';
import { markdown } from '@codemirror/lang-markdown';
import { syntaxHighlighting, defaultHighlightStyle } from '@codemirror/language';
import { json } from '@codemirror/lang-json';
import { yaml } from '@codemirror/lang-yaml';
import { javascript } from '@codemirror/lang-javascript';

// 浏览器只编入纯任务模型与阅读组件，预演与 CLI 采用同一套可做条件。
export * as BookReader from '../../packages/launcher/src/book-reader.ts';
export { bookView, parseBook } from '../../packages/kernel/src/book.ts';

function language(name: string) {
  if (name === 'Markdown') return markdown();
  if (name === 'JSON') return json();
  if (name === 'YAML') return yaml();
  if (name === 'JavaScript') return javascript();
  return [];
}

export interface MountOptions {
  doc: string;
  language: string;
  onChange: (value: string) => void;
  onCursor?: (line: number, column: number) => void;
  onSave?: () => void;
}

export function mountPreview(parent: HTMLElement, options: { doc: string; language: string }) {
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc: options.doc,
      extensions: [EditorState.readOnly.of(true), EditorView.editable.of(false), lineNumbers(), EditorView.lineWrapping, language(options.language), syntaxHighlighting(defaultHighlightStyle, { fallback: true })],
    }),
  });
  return { destroy: () => view.destroy() };
}

export function mount(parent: HTMLElement, options: MountOptions) {
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc: options.doc,
      extensions: [
        lineNumbers(),
        highlightActiveLine(),
        highlightActiveLineGutter(),
        drawSelection(),
        syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
        history(),
        keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap, indentWithTab, { key: 'Mod-s', run: () => { options.onSave?.(); return true; } }]),
        EditorView.lineWrapping,
        language(options.language),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) options.onChange(update.state.doc.toString());
          if (update.selectionSet || update.docChanged) {
            const head = update.state.selection.main.head;
            const line = update.state.doc.lineAt(head);
            options.onCursor?.(line.number, head - line.from + 1);
          }
        }),
      ],
    }),
  });
  return {
    dom: view.dom,
    destroy: () => view.destroy(),
    value: () => view.state.doc.toString(),
    setValue: (doc: string) => {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: doc } });
    },
    scrollToTop: () => {
      view.scrollDOM.scrollTop = 0;
    },
    focus: () => view.focus(),
    remeasure: () => view.requestMeasure(),
  };
}
