// 工作台编辑器入口：CodeMirror 6（开源成熟编辑器），只做主题与集成。
import { EditorView, Decoration, ViewPlugin, WidgetType, lineNumbers, highlightActiveLine, highlightActiveLineGutter, drawSelection, keymap } from '@codemirror/view';
import { EditorState } from '@codemirror/state';
import type { Range } from '@codemirror/state';
import { history, defaultKeymap, historyKeymap, indentWithTab } from '@codemirror/commands';
import { searchKeymap } from '@codemirror/search';
import { markdown } from '@codemirror/lang-markdown';
import { json } from '@codemirror/lang-json';
import { yaml } from '@codemirror/lang-yaml';
import { javascript } from '@codemirror/lang-javascript';

function language(name: string) {
  if (name === 'Markdown') return markdown();
  if (name === 'JSON') return json();
  if (name === 'YAML') return yaml();
  if (name === 'JavaScript') return javascript();
  return [];
}

// 只标「哪几行是新的、哪里删了几行」，不把删掉的原样再贴一遍，
// 避免「删一行后同一句话上下出现两次」。
function lineDiff(a: string[], b: string[]) {
  const n = a.length;
  const m = b.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }
  const dels = new Map<number, string[]>();
  const adds = new Set<number>();
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { i += 1; j += 1; }
    else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) { const list = dels.get(j) ?? []; list.push(a[i]!); dels.set(j, list); i += 1; }
    else { adds.add(j); j += 1; }
  }
  while (i < n) { const list = dels.get(m) ?? []; list.push(a[i]!); dels.set(m, list); i += 1; }
  while (j < m) { adds.add(j); j += 1; }
  return { dels, adds };
}

class DeletedMark extends WidgetType {
  constructor(readonly count: number) { super(); }
  eq(other: DeletedMark) { return other.count === this.count; }
  toDOM() {
    const el = document.createElement('span');
    el.className = 'cm-diff-delmark';
    el.textContent = `− ${this.count} 行`;
    el.title = '这里删掉了原文的行';
    return el;
  }
}

function buildDecorations(view: EditorView, original: string) {
  const originalLines = original.split('\n');
  const currentLines = view.state.doc.toString().split('\n');
  const { dels, adds } = lineDiff(originalLines, currentLines);
  const decos: Range<Decoration>[] = [];
  for (const [lineIndex, removed] of dels) {
    const meaningful = removed.filter((line) => line.trim() !== '');
    if (meaningful.length === 0) continue; // 只删了空行，不打扰
    const pos = lineIndex < currentLines.length ? view.state.doc.line(lineIndex + 1).from : view.state.doc.length;
    decos.push(Decoration.widget({ widget: new DeletedMark(meaningful.length), side: -1 }).range(pos));
  }
  for (const index of adds) {
    if (index < currentLines.length) {
      decos.push(Decoration.line({ class: 'cm-diff-add' }).range(view.state.doc.line(index + 1).from));
    }
  }
  decos.sort((x, y) => x.from - y.from || x.to - y.to);
  return Decoration.set(decos, true);
}

function diffExtension(original: string) {
  return ViewPlugin.fromClass(class {
    decorations;
    constructor(view: EditorView) { this.decorations = buildDecorations(view, original); }
    update(update: { view: EditorView; docChanged: boolean }) {
      if (update.docChanged) this.decorations = buildDecorations(update.view, original);
    }
  }, { decorations: (value) => value.decorations });
}

export interface MountOptions {
  doc: string;
  language: string;
  diff?: { original: string } | null;
  onChange: (value: string) => void;
  onCursor?: (line: number, column: number) => void;
  onSave?: () => void;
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
        history(),
        keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap, indentWithTab, { key: 'Mod-s', run: () => { options.onSave?.(); return true; } }]),
        EditorView.lineWrapping,
        language(options.language),
        ...(options.diff ? [diffExtension(options.diff.original)] : []),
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
  };
}
