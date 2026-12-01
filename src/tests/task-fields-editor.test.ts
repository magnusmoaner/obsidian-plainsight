import { describe, expect, test } from "vitest";
import { EditorSelection, EditorState } from "@codemirror/state";
import { wysiwyg } from "../editor/extension";
import { deleteTaskChange, hiddenFields, statusChange, tasksIn } from "../editor/tasks";

const doc = "- [ ] Buy milk ⏫ 📅 2026-11-20\n- [ ] Next";
const make = (text = doc) => EditorState.create({ doc: text, extensions: [wysiwyg()] });
const afterText = doc.indexOf(" ⏫");
const lineEnd = doc.indexOf("\n");

describe("task fields in the editor", () => {
  test("finds the task's text and hides its fields", () => {
    const s = make();
    const [task] = tasksIn(s, 0, lineEnd);
    expect(s.doc.sliceString(task.from, task.to)).toBe("Buy milk ⏫ 📅 2026-11-20");
    expect(hiddenFields(s, task)).toEqual([{ from: afterText, to: lineEnd }]);
  });

  test("tasks with Tasks' other statuses are found too", () => {
    const s = make("- [/] Paint ⏫\n- [-] Sand 📅 2026-11-20\n> - [ ] Quote 🔽");
    expect(tasksIn(s, 0, s.doc.length).map((t) => [t.status, s.doc.sliceString(t.from, t.to)])).toEqual([
      ["/", "Paint ⏫"],
      ["-", "Sand 📅 2026-11-20"],
      [" ", "Quote 🔽"],
    ]);
  });

  test("a task in a code block is left alone", () => {
    const s = make("```\n- [ ] Buy milk ⏫\n```");
    expect(tasksIn(s, 0, s.doc.length)).toEqual([]);
  });

  test("Delete after the text never removes the fields", () => {
    const s = make().update({ changes: { from: afterText, to: lineEnd }, userEvent: "delete.forward" }).state;
    expect(s.doc.toString()).toBe(doc);
  });

  test("deleting text and fields together keeps the fields", () => {
    const from = doc.indexOf("milk");
    const s = make().update({ changes: { from, to: lineEnd }, userEvent: "delete.selection" }).state;
    expect(s.doc.line(1).text).toBe("- [ ] Buy  ⏫ 📅 2026-11-20");
  });

  test("deleting the whole line takes the fields with it", () => {
    const s = make().update({ changes: { from: 0, to: lineEnd + 1 }, userEvent: "delete.selection" }).state;
    expect(s.doc.toString()).toBe("- [ ] Next");
  });

  test("the caret never rests after the fields", () => {
    const s = make().update({ selection: EditorSelection.cursor(lineEnd) }).state;
    expect(s.selection.main.head).toBe(afterText);
  });

  test("the caret never rests in the checkbox prefix", () => {
    const s = make("- [ ] Buy milk");
    expect(s.update({ selection: EditorSelection.cursor(0) }).state.selection.main.head).toBe(6);
    expect(s.update({ selection: EditorSelection.cursor(5) }).state.selection.main.head).toBe(6);
  });

  test("left from a task's text goes to the line above", () => {
    const next = doc.indexOf("Next");
    const s = make().update({ selection: EditorSelection.cursor(next) }).state;
    expect(s.update({ selection: EditorSelection.cursor(next - 1) }).state.selection.main.head).toBe(afterText);
  });

  test("right from the end of a task's text goes to the next line's text", () => {
    const s = make().update({ selection: EditorSelection.cursor(afterText) }).state;
    expect(s.update({ selection: EditorSelection.cursor(lineEnd), userEvent: "select" }).state.selection.main.head).toBe(doc.indexOf("Next"));
  });

  test("the caret never rests in a bullet's marker, and left goes to the line above", () => {
    const s = make("Intro\n  - Buy milk");
    const text = s.doc.toString().indexOf("Buy");
    expect(s.update({ selection: EditorSelection.cursor(6) }).state.selection.main.head).toBe(text);
    const at = s.update({ selection: EditorSelection.cursor(text) }).state;
    expect(at.update({ selection: EditorSelection.cursor(text - 1) }).state.selection.main.head).toBe(5);
  });

  test("a tag being typed stays text until the caret moves on", () => {
    let s = make("- [ ] Buy milk");
    const end = s.doc.length;
    s = s.update({ changes: { from: end, insert: " #shop" }, selection: EditorSelection.cursor(end + 6), userEvent: "input.type" }).state;
    const [task] = tasksIn(s, 0, s.doc.length);
    expect(hiddenFields(s, task)).toEqual([]);
    expect(s.selection.main.head).toBe(end + 6);
    s = s.update({ selection: EditorSelection.cursor(0) }).state;
    expect(hiddenFields(s, task)).toEqual([{ from: end, to: end + 6 }]);
  });

  test("a space typed after the text stays, with the caret after it", () => {
    let s = make();
    s = s.update({ changes: { from: afterText, insert: " " }, selection: EditorSelection.cursor(afterText + 1), userEvent: "input.type" }).state;
    const [task] = tasksIn(s, 0, s.doc.line(1).to);
    expect(hiddenFields(s, task)[0].from).toBe(afterText + 1);
    expect(s.selection.main.head).toBe(afterText + 1);
  });

  test("the caret never rests inside hidden fields", () => {
    const text = "- [ ] Buy milk    ⏫ 📅 2026-11-20";
    const end = text.indexOf("milk") + 4;
    const s = make(text).update({ selection: EditorSelection.cursor(end + 2) }).state;
    expect(s.selection.main.head).toBe(end);
  });

  test("a badge's own change goes through", () => {
    const s = make().update({ changes: { from: afterText, to: lineEnd, insert: " 🔽 📅 2026-11-20" }, userEvent: "plainsight.badge" }).state;
    expect(s.doc.line(1).text).toBe("- [ ] Buy milk 🔽 📅 2026-11-20");
  });

  test("deleting a task takes its indented lines and one line break", () => {
    const text = "Intro\n- [ ] Pack\n  - [ ] Socks\n\n  more\n- [ ] Next";
    const del = (t: string, line: number) => {
      const s = make(t);
      const { from, to } = deleteTaskChange(s, s.doc.line(line).from);
      return t.slice(0, from) + t.slice(to);
    };
    expect(del(text, 2)).toBe("Intro\n- [ ] Next");
    expect(del(text, 6)).toBe("Intro\n- [ ] Pack\n  - [ ] Socks\n\n  more");
    expect(del("- [ ] Only", 1)).toBe("");
  });

  test("a task's status changes in one step, done and back through the toggle", () => {
    const set = (line: string, next: string) => {
      const s = make(line);
      // Like the Tasks plugin's toggle: open → done with its date, done → open, cancelled → open.
      const tasksToggle = (l: string) => (/\[ \]/.test(l) ? l.replace("[ ] Pay", "[x] Pay ✅") : l.replace(/\[.\]/, "[ ]"));
      const c = statusChange(s, 0, next, tasksToggle);
      return c ? c.insert : line;
    };
    expect(set("- [ ] Pay", "/")).toBe("- [/] Pay");
    expect(set("- [/] Pay", " ")).toBe("- [ ] Pay");
    expect(set("- [-] Pay", " ")).toBe("- [ ] Pay");
    expect(set("- [ ] Pay", "x")).toBe("- [x] Pay ✅");
    expect(set("- [x] Pay", " ")).toBe("- [ ] Pay");
    expect(set("- [x] Pay", "-")).toBe("- [-] Pay");
    expect(set("- [-] Pay", "x")).toBe("- [x] Pay ✅");
    expect(set("- [/] Pay", "x")).toBe("- [x] Pay ✅");
    expect(set("  - [ ] Pay", "-")).toBe("  - [-] Pay");
  });
});
