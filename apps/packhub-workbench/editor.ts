// 工作台编辑器入口：CodeMirror 6（开源成熟编辑器），只做主题与集成。
import { EditorView, lineNumbers, highlightActiveLine, highlightActiveLineGutter, drawSelection, keymap } from '@codemirror/view';
import { EditorState, Compartment } from '@codemirror/state';
import { history, defaultKeymap, historyKeymap, indentWithTab } from '@codemirror/commands';
import { searchKeymap } from '@codemirror/search';
import { markdown } from '@codemirror/lang-markdown';
import { json } from '@codemirror/lang-json';
import { yaml } from '@codemirror/lang-yaml';
import { javascript } from '@codemirror/lang-javascript';
import { unifiedMergeView } from '@codemirror/merge';

function language(name: string) {
  if (name === 'Markdown') return markdown();
  if (name === 'JSON') return json();
  if (name === 'YAML') return yaml();
  if (name === 'JavaScript') return javascript();
  return [];
}

function diffExtension(original: string | null) {
  if (original == null) return [];
  return unifiedMergeView({ original, mergeControls: false, gutter: false, allowInlineDiffs: true });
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
  const diff = new Compartment();
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc: options.doc,
      extensions: [
        lineNumbers(),
        highlightActiveLine(),
        highlightActiveLineGutter(),
        drawSelection(),
        history(),
        keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap, indentWithTab, { key: 'Mod-s', run: () => { options.onSave?.(); return true; } }]),
        EditorView.lineWrapping,
        language(options.language),
        diff.of(diffExtension(options.original ?? null)),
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
    focus: () => view.focus(),
    setDiff: (original: string | null) => view.dispatch({ effects: diff.reconfigure(diffExtension(original)) }),
  };
}
