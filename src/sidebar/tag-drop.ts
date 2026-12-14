import { Extension, Prec, StateEffect, StateField } from "@codemirror/state";
import { Decoration, DecorationSet, EditorView, ViewPlugin, WidgetType } from "@codemirror/view";
import { App, Notice } from "obsidian";
import { putTag, TagSpot, tagSpot } from "./core/tag-edits";
import { dragAction, draggedTag } from "./internals";
import { applyText } from "./task-drop";

/*
 * A tag dragged out of the sidebar into a note that's open: it's written
 * where it's dropped, between two words, and a line there shows where. On a
 * task it goes with the task's other tags, and in the properties into the
 * tags there. This is in every Markdown editor, as task drops are.
 */

const setSpot = StateEffect.define<TagSpot | null>();

class Caret extends WidgetType {
  eq(): boolean {
    return true;
  }
  toDOM(): HTMLElement {
    return createSpan("ps-tag-drop-caret");
  }
}
const caret = Decoration.widget({ widget: new Caret(), side: 1 });
const onTask = Decoration.line({ class: "ps-tag-drop-task" });

/** Where the dragged tag would go; null while none is over the note. */
const dropSpot = StateField.define<TagSpot | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(setSpot)) return effect.value;
    return tr.docChanged ? null : value;
  },
  provide: (field) =>
    EditorView.decorations.from(field, (spot): DecorationSet => {
      if (spot?.kind === "text") return Decoration.set(caret.range(spot.at));
      return spot?.kind === "task" ? Decoration.set(onTask.range(spot.from)) : Decoration.none;
    }),
});

export function tagDrop(app: App): Extension {
  const show = (view: EditorView, spot: TagSpot | null) => {
    if (JSON.stringify(view.state.field(dropSpot, false) ?? null) !== JSON.stringify(spot)) view.dispatch({ effects: setSpot.of(spot) });
  };
  /** Whether the pointer is on something drawn as a block: a board, a table, a callout. */
  const onBlock = (view: EditorView, evt: DragEvent): boolean => {
    const el = evt.target instanceof Element ? evt.target : evt.target instanceof Node ? evt.target.parentElement : null;
    const block = el?.closest(".cm-embed-block, .psb-board");
    return !!block && (view.contentDOM.contains(block) || block.hasClass("psb-board"));
  };
  /** Where the dragged tag would go. Null over what's drawn as a block, and in code. */
  const target = (view: EditorView, evt: DragEvent): TagSpot | null => {
    if (view.state.readOnly || onBlock(view, evt)) return null;
    return tagSpot(view.state.doc.toString(), view.posAtCoords({ x: evt.clientX, y: evt.clientY }, false));
  };

  return [
    dropSpot,
    // The editor isn't told of a drag over its blocks or one that ended elsewhere: the mark is taken away from here.
    ViewPlugin.define((view) => {
      const doc = view.dom.ownerDocument;
      const clear = (evt: DragEvent) => {
        if (!view.state.field(dropSpot, false)) return;
        const over = evt.type === "dragover" && evt.target instanceof Node && view.contentDOM.contains(evt.target);
        if (!over || onBlock(view, evt)) show(view, null);
      };
      const types = ["dragover", "dragend", "drop"] as const;
      for (const type of types) doc.addEventListener(type, clear, true);
      return { destroy: () => types.forEach((type) => doc.removeEventListener(type, clear, true)) };
    }),
    Prec.highest(
      EditorView.domEventHandlers({
        dragover(evt, view) {
          const tag = draggedTag(app);
          if (!tag) return false;
          const spot = target(view, evt);
          show(view, spot);
          dragAction(app, !spot ? "" : spot.kind === "text" ? `Write #${tag} here` : spot.kind === "task" ? `Add #${tag} to the task` : `Add #${tag} to the properties`);
          if (evt.dataTransfer) evt.dataTransfer.dropEffect = spot ? "copy" : "none";
          evt.preventDefault();
          return true;
        },
        drop(evt, view) {
          const tag = draggedTag(app);
          if (!tag) return false;
          evt.preventDefault();
          const spot = target(view, evt);
          if (!spot) return true;
          const next = putTag(view.state.doc.toString(), spot, tag);
          if (next === null) new Notice("This note has a tags property Plainsight won't edit automatically. Add the tag in the note's Properties instead.");
          else applyText(view, next);
          return true;
        },
      })
    ),
  ];
}
