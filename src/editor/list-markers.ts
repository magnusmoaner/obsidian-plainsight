import { Range, RangeSet } from "@codemirror/state";
import { Decoration, DecorationSet, EditorView, ViewPlugin, ViewUpdate, WidgetType } from "@codemirror/view";
import { bulletMark, listTextStart, tasksIn, toggleTaskAt } from "./tasks";

/*
 * A task's checkbox is always drawn here, as Obsidian's checkbox markup (so
 * themes style it), whatever is selected. It is inserted before the `[`, not
 * over it: Live Preview's own checkbox replaces that text, and two widgets
 * over one range leave Obsidian's behind in the page. CSS hides what Obsidian
 * shows there instead (its checkbox, or `- [ ]` as markdown while selected).
 * A bullet is left to Live Preview, which shows its `- ` as markdown wherever
 * a selection covers it; on those lines the bullet gets back the
 * `list-bullet` class, which Obsidian's CSS draws as the dot.
 */

const bulletDot = Decoration.mark({ class: "list-bullet" });
const taskLine = Decoration.line({ class: "cm-wys-task-line" });

class CheckboxWidget extends WidgetType {
  constructor(readonly status: string) {
    super();
  }

  eq(other: CheckboxWidget): boolean {
    return other.status === this.status;
  }

  toDOM(view: EditorView): HTMLElement {
    const label = document.createElement("label");
    label.className = "task-list-label cm-wys-checkbox";
    const box = label.appendChild(document.createElement("input"));
    box.type = "checkbox";
    box.className = "task-list-item-checkbox";
    box.dataset.task = this.status;
    box.checked = this.status !== " ";
    box.tabIndex = -1;
    label.addEventListener("mousedown", (evt) => evt.preventDefault());
    label.addEventListener("click", (evt) => {
      // Not on to the Tasks plugin's own click handler, which would tick it a second time.
      evt.preventDefault();
      evt.stopPropagation();
      toggleTaskAt(view, view.posAtDOM(label));
    });
    return label;
  }
}


function build(view: EditorView): DecorationSet {
  const { state } = view;
  const out: Range<Decoration>[] = [];
  for (const vis of view.visibleRanges) {
    for (const task of tasksIn(state, vis.from, vis.to)) {
      out.push(taskLine.range(state.doc.lineAt(task.from).from));
      out.push(Decoration.widget({ widget: new CheckboxWidget(task.status), side: -1 }).range(task.statusAt - 1));
    }
  }
  // Obsidian only shows a bullet's markdown in a focused editor.
  if (!view.hasFocus) return RangeSet.of(out, true);
  let done = -1; // last line number looked at
  for (const vis of view.visibleRanges) {
    for (const sel of state.selection.ranges) {
      if (sel.empty || sel.to < vis.from || sel.from > vis.to) continue;
      const first = state.doc.lineAt(Math.max(sel.from, vis.from)).number;
      const last = state.doc.lineAt(Math.min(sel.to, vis.to)).number;
      for (let n = Math.max(first, done + 1); n <= last; n++) {
        done = n;
        const line = state.doc.line(n);
        const start = listTextStart(state, line);
        if (start === null || sel.from > start || sel.to < line.from) continue;
        const mark = bulletMark(state, line);
        if (mark && !tasksIn(state, line.from, line.to).length) out.push(bulletDot.range(mark.from, mark.to));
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
