import { Range, RangeSet } from "@codemirror/state";
import { Decoration, DecorationSet, EditorView, ViewPlugin, ViewUpdate, WidgetType } from "@codemirror/view";
import { bulletMark, listTextStart, tasksIn } from "./tasks";

/*
 * Live Preview shows a bullet's `- ` and a task's `- [ ]` as markdown
 * wherever a selection covers them. On those lines this draws them as
 * Obsidian does when they're not selected: the `list-bullet` class on the
 * bullet (Obsidian's CSS makes the dot) and Obsidian's checkbox markup.
 */

const bulletDot = Decoration.mark({ class: "list-bullet" });

class CheckboxWidget extends WidgetType {
  constructor(readonly status: string) {
    super();
  }

  eq(other: CheckboxWidget): boolean {
    return other.status === this.status;
  }

  toDOM(): HTMLElement {
    const label = document.createElement("label");
    label.className = "task-list-label cm-wys-marker-cover";
    const box = label.appendChild(document.createElement("input"));
    box.type = "checkbox";
    box.className = "task-list-item-checkbox";
    box.dataset.task = this.status;
    box.checked = this.status !== " ";
    box.tabIndex = -1;
    return label;
  }
}

function build(view: EditorView): DecorationSet {
  if (!view.hasFocus) return Decoration.none; // Obsidian only shows the markdown in a focused editor
  const { state } = view;
  const out: Range<Decoration>[] = [];
  let done = -1; // last line number covered
  for (const vis of view.visibleRanges) {
    for (const sel of state.selection.ranges) {
      if (sel.empty || sel.to < vis.from || sel.from > vis.to) continue;
      const first = state.doc.lineAt(Math.max(sel.from, vis.from)).number;
      const last = state.doc.lineAt(Math.min(sel.to, vis.to)).number;
      for (let n = Math.max(first, done + 1); n <= last; n++) {
        const line = state.doc.line(n);
        const start = listTextStart(state, line);
        if (start === null || sel.from > start || sel.to < line.from) continue;
        done = n;
        const mark = bulletMark(state, line);
        const task = tasksIn(state, line.from, line.to)[0];
        if (task) {
          const from = mark ? mark.from : task.statusAt - 1;
          out.push(Decoration.replace({ widget: new CheckboxWidget(task.status) }).range(from, task.statusAt + 2));
        } else if (mark) {
          out.push(bulletDot.range(mark.from, mark.to));
        }
      }
    }
  }
  return RangeSet.of(out, true);
}

export const listMarkerCover = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = build(view);
    }
    update(u: ViewUpdate): void {
      if (u.selectionSet || u.docChanged || u.viewportChanged || u.focusChanged) this.decorations = build(u.view);
    }
  },
  { decorations: (v) => v.decorations }
);
