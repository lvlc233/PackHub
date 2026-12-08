// 工作台编辑器入口：CodeMirror 6（开源成熟编辑器），只做主题与集成。
import { EditorView, lineNumbers, highlightActiveLine, highlightActiveLineGutter, drawSelection, keymap } from '@codemirror/view';
import { EditorState } from '@codemirror/state';
import { history, defaultKeymap, historyKeymap, indentWithTab } from '@codemirror/commands';
import { searchKeymap } from '@codemirror/search';
import { markdown } from '@codemirror/lang-markdown';
import { json } from '@codemirror/lang-json';
import { yaml } from '@codemirror/lang-yaml';
import { javascript } from '@codemirror/lang-javascript';
import { MergeView } from '@codemirror/merge';

function language(name: string) {
  if (name === 'Markdown') return markdown();
  if (name === 'JSON') return json();
  if (name === 'YAML') return yaml();
  if (name === 'JavaScript') return javascript();
  return [];
}

function editableExtensions(options: MountOptions) {
  return [
    lineNumbers(),
    highlightActiveLine(),
    highlightActiveLineGutter(),
    drawSelection(),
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
  ];
}

export interface MountOptions {
  doc: string;
  language: string;
  original?: string | null;
  onChange: (value: string) => void;
  onCursor?: (line: number, column: number) => void;
  onSave?: () => void;
}

export function mount(parent: HTMLElement, options: MountOptions) {
  if (options.original != null) return mountDiff(parent, options);
  const view = new EditorView({
    parent,
    state: EditorState.create({ doc: options.doc, extensions: editableExtensions(options) }),
  });
  return {
    dom: view.dom,
    destroy: () => view.destroy(),
    value: () => view.state.doc.toString(),
    focus: () => view.focus(),
  };
}

// 对照模式：左边原件（只读），右边当前版本（可编辑）。行级对照，不做内联删除块，
// 避免「删掉一行后同一内容在下面又出现一次」看起来像重复。
function mountDiff(parent: HTMLElement, options: MountOptions) {
  const readOnly = [lineNumbers(), EditorState.readOnly.of(true), EditorView.editable.of(false), language(options.language)];
  const view = new MergeView({
    parent,
    a: { doc: options.doc, extensions: editableExtensions(options) },
    b: { doc: options.original ?? '', extensions: readOnly },
    highlightChanges: true,
    gutter: true,
    collapseUnchanged: { margin: 2, minSize: 3 },
  });
  return {
    dom: view.dom,
    destroy: () => view.destroy(),
    value: () => view.a.state.doc.toString(),
    focus: () => view.a.focus(),
  };
}
