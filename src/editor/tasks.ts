import { Annotation, EditorSelection, EditorState, Facet, Line, Prec, StateField, Transaction, TransactionSpec } from "@codemirror/state";
import { EditorView, WidgetType, keymap } from "@codemirror/view";
import type { TaskDetails } from "../sidebar/core/task-details";
import { Span, taskFields } from "../sidebar/core/task-fields";
import { blockEnd } from "../sidebar/core/task-move";
import { toggleTaskLine } from "../sidebar/core/tasks";
import { treeOf } from "./parser";

/*
 * A task's Tasks-plugin fields in a note: hidden, shown as badges under its
 * text, and changed only through the badges. The caret never sits after the
 * fields, and Backspace/Delete never reach into them.
 */

/** A task's first line: its text runs from `from` (after "[ ] ") to `to`; its status character sits at `statusAt`. */
export interface TaskLine {
  from: number;
  to: number;
  status: string;
  statusAt: number;
}

/**
 * The tasks whose list marker starts in from..to. Found from the list marker,
 * not GFM's TaskMarker, which knows only [ ] and [x]: Tasks also uses [/], [-]
 * and other status characters.
 */
export function tasksIn(state: EditorState, from: number, to: number): TaskLine[] {
  const out: TaskLine[] = [];
  treeOf(state).iterate({
    from,
    to,
    enter(node) {
      if (node.name !== "ListMark" || node.from < from || node.from > to) return;
      const line = state.doc.lineAt(node.from);
      const m = /^ \[(.)\]( ?)/u.exec(state.doc.sliceString(node.to, line.to));
      if (!m) return;
      const statusAt = node.to + 2;
      out.push({ from: node.to + 4 + m[2].length, to: line.to, status: m[1], statusAt });
    },
  });
  return out;
}

/** Where the user just typed: a field or tag ending there is still being written. */
export const typingAt = StateField.define<number | null>({
  create: () => null,
  update(value, tr) {
    const sel = tr.newSelection.main;
    if (tr.docChanged && tr.isUserEvent("input.type") && sel.empty) return sel.head;
    if (tr.docChanged || tr.selection) return null;
    return value;
  },
});

/** The hidden field spans of `task`, in document positions. */
export function hiddenFields(state: EditorState, task: TaskLine, typing = state.field(typingAt, false) ?? null): Span[] {
  const text = state.doc.sliceString(task.from, task.to);
  const cursor = typing !== null && typing >= task.from && typing <= task.to ? typing - task.from : -1;
  return taskFields(text, cursor).hidden.map((s) => ({ from: task.from + s.from, to: task.from + s.to }));
}

/** The hidden field spans on `pos`'s line, if it's a task. */
function hiddenOnLine(state: EditorState, pos: number): Span[] {
  const line = state.doc.lineAt(pos);
  const task = tasksIn(state, line.from, line.to)[0];
  return task ? hiddenFields(state, task) : [];
}

/** The fields hidden at the end of the task on `pos`'s line, if any. */
function hiddenTail(state: EditorState, pos: number): Span | null {
  const last = hiddenOnLine(state, pos).pop();
  return last && last.to === state.doc.lineAt(pos).to ? last : null;
}

/** Lets Enter step past the fields to the end of the line. */
const pastFields = Annotation.define<boolean>();

/**
 * The user's own edits keep out of hidden fields: what they delete or
 * replace there is left alone, unless the whole line goes.
 */
const guardFields = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || !(tr.isUserEvent("delete") || tr.isUserEvent("input") || tr.isUserEvent("move"))) return tr;
  if (tr.startState.selection.ranges.length > 1) return tr;
  const start = tr.startState;
  const specs: { from: number; to?: number; insert?: string }[] = [];
  let changed = false;
  let caret: number | null = null;
  tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
    const insert = inserted.toString();
    const spans: Span[] = [];
    if (toA > fromA) {
      for (const task of tasksIn(start, start.doc.lineAt(fromA).from, toA)) {
        const line = start.doc.lineAt(task.from);
        if (fromA <= line.from && toA >= line.to) continue; // the whole line goes
        for (const s of hiddenFields(start, task)) if (s.from < toA && s.to > fromA) spans.push(s);
      }
    }
    if (!spans.length) return void specs.push({ from: fromA, to: toA, insert });
    changed = true;
    let at = fromA;
    let pending: string | null = insert;
    for (const s of spans) {
      if (s.from > at) {
        specs.push({ from: at, to: s.from, insert: pending ?? "" });
        if (pending) caret = at;
        pending = null;
      }
      at = Math.max(at, s.to);
    }
    if (at < toA) {
      specs.push({ from: at, to: toA, insert: pending ?? "" });
      if (pending) caret = at;
      pending = null;
    }
    if (pending) {
      specs.push({ from: fromA, insert: pending });
      caret = fromA;
    }
  });
  if (!changed) return tr;
  const changes = start.changes(specs);
  const head = caret !== null ? changes.mapPos(caret, 1) : changes.mapPos(start.selection.main.head, -1);
  return {
    changes,
    selection: EditorSelection.cursor(head),
    userEvent: tr.annotation(Transaction.userEvent),
    scrollIntoView: tr.scrollIntoView,
  } as TransactionSpec;
});

/**
 * The caret never rests inside a task's hidden fields, or after them at the
 * end of the line, where typing would land among them. It goes to just
 * before them. (Space typed while the Tasks suggest box was open can end up
 * hidden around the caret once the box inserts a field.)
 */
const caretBeforeFields = EditorState.transactionFilter.of((tr) => {
  if (!(tr.docChanged || tr.selection) || tr.annotation(pastFields)) return tr;
  const sel = tr.newSelection;
  if (sel.ranges.length > 1 || !sel.main.empty) return tr;
  const state = tr.state;
  const head = sel.main.head;
  const lineEnd = state.doc.lineAt(head).to;
  const span = hiddenOnLine(state, head).find((s) => (head > s.from && head < s.to) || (head === s.to && s.to === lineEnd));
  if (!span || span.from === head) return tr;
  // Right from the end of the text goes on to the next line, as if the fields weren't there.
  const line = state.doc.lineAt(head);
  const rightOut = !tr.docChanged && !tr.isUserEvent("select.pointer") && tr.startState.selection.main.head === span.from && line.number < state.doc.lines;
  const next = rightOut ? state.doc.line(line.number + 1) : null;
  return [tr, { selection: EditorSelection.cursor(next ? (listTextStart(state, next) ?? next.from) : span.from), sequential: true }];
});

/** Where a bullet or task line's text starts, past its `- ` or `- [ ] `; null on other lines. */
export function listTextStart(state: EditorState, line: Line): number | null {
  const task = tasksIn(state, line.from, line.to)[0];
  if (task) return task.from;
  const mark = bulletMark(state, line);
  return mark ? Math.min(mark.to + 1, line.to) : null;
}

/** The line's bullet mark (`-`, `*` or `+`), if it has one. */
export function bulletMark(state: EditorState, line: Line): Span | null {
  let mark: Span | null = null;
  treeOf(state).iterate({
    from: line.from,
    to: line.to,
    enter(node) {
      if (node.name === "ListMark" && node.from >= line.from && /^[-*+]$/.test(state.doc.sliceString(node.from, node.to))) {
        mark = { from: node.from, to: node.to };
      }
    },
  });
  return mark;
}

/**
 * The caret never rests in a bullet's `- ` or a task's `- [ ] `, where
 * Obsidian would show its markdown. Left from the text goes on to the line
 * above; any other move into it lands at the start of the text.
 */
const caretAfterMarker = EditorState.transactionFilter.of((tr) => {
  if (tr.docChanged || !tr.selection) return tr;
  const sel = tr.newSelection;
  if (sel.ranges.length > 1 || !sel.main.empty) return tr;
  const head = sel.main.head;
  const line = tr.state.doc.lineAt(head);
  const start = listTextStart(tr.state, line);
  if (start === null || head >= start) return tr;
  const leftOut = tr.startState.selection.main.head === start && line.number > 1;
  return [tr, { selection: EditorSelection.cursor(leftOut ? line.from - 1 : start), sequential: true }];
});

/** Enter right after the text starts the next line after the fields, so they stay with their task. */
const enterPastFields = Prec.highest(
  keymap.of([
    {
      key: "Enter",
      run: (view) => {
        const sel = view.state.selection;
        if (sel.ranges.length > 1 || !sel.main.empty) return false;
        const tail = hiddenTail(view.state, sel.main.head);
        if (!tail || sel.main.head !== tail.from) return false;
        view.dispatch({ selection: EditorSelection.cursor(tail.to), annotations: pastFields.of(true) });
        return false; // Obsidian's own Enter carries on from there
      },
    },
  ])
);

/** How a note's badge row changes its task. */
export interface TaskBadgeEdits {
  change(edit: (text: string) => string): void;
  status: string;
  setStatus(status: string): void;
  inTasks?: () => void;
}

/** Draws a task's badges (main.ts supplies the sidebar's), and Tasks' Edit dialog if there is one. */
export interface TaskBadgeServices {
  render(parent: HTMLElement, details: TaskDetails, closed: boolean, edits: TaskBadgeEdits): void;
  editLine: (() => ((line: string) => Promise<string>) | null) | null;
  /** A task line ticked or unticked through the Tasks plugin (several lines for a repeating task); null without it. */
  toggleLine?(view: EditorView, line: string): string | null;
  /** The ⋯ menu after a task's text. */
  menu?(anchor: HTMLElement, actions: TaskMenuActions): void;
  /** Draws one of Obsidian's icons in `el`. */
  icon?(el: HTMLElement, name: string): void;
}

/** What a task's ⋯ menu can do. */
export interface TaskMenuActions {
  status: string;
  setStatus(status: string): void;
  inTasks?: () => void;
  remove(): void;
}

/** Tick or untick the task on `pos`'s line, through the Tasks plugin when it's there. */
export function toggleTaskAt(view: EditorView, pos: number): void {
  const line = view.state.doc.lineAt(pos);
  const next = lineToggle(view)(line.text);
  if (next !== null && next !== line.text) view.dispatch({ changes: { from: line.from, to: line.to, insert: next }, userEvent: "input.toggle" });
}

const lineToggle = (view: EditorView) => (line: string) =>
  view.state.facet(taskBadgeServices)?.toggleLine?.(view, line) ?? toggleTaskLine(line);

/**
 * The change that gives the task on `pos`'s line the status `next`, in one
 * step. Done, and open again from done, go through `toggle` (the Tasks
 * plugin's: done date, a repeating task's next round); the rest only change
 * the status character.
 */
export function statusChange(
  state: EditorState,
  pos: number,
  next: string,
  toggle: (line: string) => string | null
): { from: number; to: number; insert: string } | null {
  const line = state.doc.lineAt(pos);
  const status = /^\s*(?:[-*+]|\d+[.)]) \[(.)\]/.exec(line.text)?.[1];
  if (status === undefined || status === next) return null;
  const withStatus = (t: string, c: string) => t.replace(/^(\s*(?:[-*+]|\d+[.)]) \[).(\])/, `$1${c}$2`);
  let text = line.text;
  // Tasks ticks only an open task done (a cancelled one it opens), so make it open first.
  if (next === "x" && status !== " ") text = withStatus(text, " ");
  if (next === "x" || /[xX]/.test(status)) text = toggle(text) ?? text;
  // After ticking done, a repeating task's line may now be its next round: leave it to Tasks.
  if (next !== "x") text = withStatus(text, next);
  return text === line.text ? null : { from: line.from, to: line.to, insert: text };
}
export const taskBadgeServices = Facet.define<TaskBadgeServices, TaskBadgeServices | null>({
  combine: (values) => values[0] ?? null,
});

/** Opens Tasks' Edit dialog on the task line `el` sits on; undefined without Tasks. */
function inTasks(view: EditorView, el: HTMLElement): (() => void) | undefined {
  const editLine = view.state.facet(taskBadgeServices)?.editLine?.();
  if (!editLine) return undefined;
  return () => {
    const line = view.state.doc.lineAt(view.posAtDOM(el));
    const before = line.text;
    void editLine(before).then((after) => {
      // Only if the line is still what Tasks was given.
      if (after === before || view.state.doc.sliceString(line.from, line.to) !== before) return;
      view.dispatch({ changes: { from: line.from, to: line.to, insert: after }, userEvent: "plainsight.badge" });
    });
  };
}

/** Deleting the task on `pos`'s line: the line, the lines indented under it, and one line break. */
export function deleteTaskChange(state: EditorState, pos: number): { from: number; to: number } {
  const doc = state.doc;
  const first = doc.lineAt(pos);
  const lines = doc.sliceString(first.from).split("\n");
  const last = doc.line(first.number + blockEnd(lines, 0) - 1);
  if (last.number < doc.lines) return { from: first.from, to: last.to + 1 };
  return { from: Math.max(0, first.from - 1), to: last.to };
}

/** A task's ⋯ button, in the margin right of its text while the line is hovered. */
export class TaskMenuWidget extends WidgetType {
  eq(): boolean {
    return true;
  }

  toDOM(view: EditorView): HTMLElement {
    // Like a board card's: Obsidian's icon button with its ⋯ icon.
    const el = document.createElement("button");
    el.className = "cm-wys-task-menu clickable-icon";
    el.setAttribute("aria-label", "Task actions");
    const icon = view.state.facet(taskBadgeServices)?.icon;
    if (icon) icon(el, "more-horizontal");
    else el.textContent = "⋯";
    // Kept from the editor and the page, or the menu would close on the click that opened it.
    el.addEventListener("mousedown", (evt) => {
      evt.preventDefault();
      evt.stopPropagation();
    });
    el.addEventListener("click", (evt) => {
      evt.preventDefault();
      evt.stopPropagation();
      const line = view.state.doc.lineAt(view.posAtDOM(el));
      const status = tasksIn(view.state, line.from, line.to)[0]?.status ?? " ";
      view.state.facet(taskBadgeServices)?.menu?.(el, {
        status,
        setStatus: (next) => {
          const change = statusChange(view.state, view.posAtDOM(el), next, lineToggle(view));
          if (change) view.dispatch({ changes: change, userEvent: "plainsight.badge" });
        },
        inTasks: inTasks(view, el),
        remove: () => view.dispatch({ changes: deleteTaskChange(view.state, view.posAtDOM(el)), userEvent: "plainsight.delete" }),
      });
    });
    return el;
  }
}

/** The badge row under a task's text: a widget at the end of its line, on a row of its own by CSS. */
export class TaskBadgesWidget extends WidgetType {
  // shortcut: keyed on the line, so "Today"/"Tomorrow" labels go stale past midnight until the line changes or the note reopens.
  constructor(readonly key: string, readonly details: TaskDetails, readonly status: string) {
    super();
  }

  eq(other: TaskBadgesWidget): boolean {
    return other.key === this.key;
  }

  toDOM(view: EditorView): HTMLElement {
    const el = document.createElement("span");
    el.className = "cm-wys-task-badges";
    const services = view.state.facet(taskBadgeServices);
    if (!services) return el;
    const task = () => {
      const line = view.state.doc.lineAt(view.posAtDOM(el));
      return { line, task: tasksIn(view.state, line.from, line.to)[0] };
    };
    services.render(el, this.details, /[xX-]/.test(this.status), {
      status: this.status,
      setStatus: (status) => {
        const { task: t } = task();
        if (t && t.status !== status) view.dispatch({ changes: { from: t.statusAt, to: t.statusAt + 1, insert: status }, userEvent: "plainsight.badge" });
      },
      change: (edit) => {
        const { task: t } = task();
        if (!t) return;
        const text = view.state.doc.sliceString(t.from, t.to);
        const next = edit(text);
        if (next !== text) view.dispatch({ changes: { from: t.from, to: t.to, insert: next }, userEvent: "plainsight.badge" });
      },
      inTasks: inTasks(view, el),
    });
    if (!el.childElementCount) el.classList.add("is-empty");
    if (/[xX-]/.test(this.status)) el.classList.add("is-closed");
    return el;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

export function taskFieldExtensions() {
  return [typingAt, guardFields, caretBeforeFields, caretAfterMarker, enterPastFields];
}
