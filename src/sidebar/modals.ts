import {
  AbstractInputSuggest,
  App,
  FuzzySuggestModal,
  Menu,
  Modal,
  normalizePath,
  Notice,
  setIcon,
  Setting,
  TAbstractFile,
  TFile,
} from "obsidian";
import { isBoardFrontmatter } from "../boards/board";
import { openDatePicker } from "./date-picker";
import { folderNameError, normalizeTag } from "./core/edits";
import { dueDateLabel } from "./core/format";
import {
  buildTaskLine,
  duePresets,
  NewTask,
  Priority,
  PRIORITIES,
  RECURRENCES,
  TaskLineOptions,
} from "./core/task-line";

/*
 * Dialogs behind the sidebar's "+" buttons, built from Obsidian's own Modal
 * and suggest classes so they look and behave like native dialogs. New tasks
 * use QuickTaskModal, which covers the Tasks fields people use day to day.
 */

/** Type-ahead over a fixed list of strings, attached to a text input. */
class ListSuggest extends AbstractInputSuggest<string> {
  constructor(app: App, private input: HTMLInputElement, private items: () => string[]) {
    super(app, input);
  }

  getSuggestions(query: string): string[] {
    const q = query.toLowerCase().replace(/^#/, "");
    return this.items()
      .filter((item) => item.toLowerCase().includes(q))
      .slice(0, 50);
  }

  renderSuggestion(item: string, el: HTMLElement): void {
    el.setText(item);
  }

  selectSuggestion(item: string): void {
    this.input.value = item;
    this.input.trigger("input");
    this.close();
  }
}

/**
 * A note that can take appended task lines: Markdown and not a Kanban board
 * (a board's tasks are its cards; a line appended after its settings block
 * would land in the wrong place and be hidden from the Tasks page).
 */
export function canHoldTasks(app: App, file: TFile): boolean {
  if (file.extension !== "md") return false;
  return !isBoardFrontmatter(app.metadataCache.getFileCache(file)?.frontmatter);
}

/** Type-ahead over the vault's notes, for settings that name one. `accept`: which notes are offered. */
export class NoteSuggest extends AbstractInputSuggest<TFile> {
  constructor(
    app: App,
    private input: HTMLInputElement,
    private onPick: (file: TFile) => void,
    private accept: (file: TFile) => boolean = (file) => canHoldTasks(app, file)
  ) {
    super(app, input);
  }

  getSuggestions(query: string): TFile[] {
    const q = query.toLowerCase();
    return this.app.vault
      .getMarkdownFiles()
      .filter((f) => this.accept(f) && f.path.toLowerCase().includes(q))
      .slice(0, 50);
  }

  renderSuggestion(file: TFile, el: HTMLElement): void {
    el.setText(file.path);
  }

  selectSuggestion(file: TFile): void {
    this.input.value = file.path;
    this.onPick(file);
    this.close();
  }
}

/** The key hints under a picker, as in Obsidian's own Move dialog. */
const PICKER_KEYS = [
  { command: "↑↓", purpose: "to navigate" },
  { command: "↵", purpose: "to choose" },
  { command: "esc", purpose: "to dismiss" },
];

/** Fuzzy picker over notes, used once to choose where new tasks go. */
export class NotePickerModal extends FuzzySuggestModal<TFile> {
  constructor(app: App, placeholder: string, private onPick: (file: TFile) => void) {
    super(app);
    this.setPlaceholder(placeholder);
    this.setInstructions(PICKER_KEYS);
  }

  getItems(): TFile[] {
    return this.app.vault.getMarkdownFiles().filter((f) => canHoldTasks(this.app, f));
  }

  getItemText(file: TFile): string {
    return file.path;
  }

  onChooseItem(file: TFile): void {
    this.onPick(file);
  }
}

/*
 * Shared dialog layout: a full-width input, optional chips beneath it, an
 * error line, and Obsidian's standard button bar (Cancel, then the main
 * button on the right). No settings-style rows or dividers.
 */
interface Dialog {
  body: HTMLElement;
  error: HTMLElement;
  cta: HTMLButtonElement;
}

function dialog(modal: Modal, title: string, ctaLabel: string, submit: () => void): Dialog {
  modal.modalEl.addClass("ps-dialog");
  modal.titleEl.setText(title);
  const body = modal.contentEl.createDiv({ cls: "ps-dialog-body" });
  const error = modal.contentEl.createDiv({ cls: "ps-modal-error" });
  const footer = modal.contentEl.createDiv({ cls: "modal-button-container" });
  footer.createEl("button", { text: "Cancel" }).addEventListener("click", () => modal.close());
  const cta = footer.createEl("button", { cls: "mod-cta", text: ctaLabel });
  cta.addEventListener("click", submit);
  return { body, error, cta };
}

/** A full-width text input; Enter submits, and it's focused on open. */
function dialogInput(
  d: Dialog,
  opts: { placeholder: string; value?: string; select?: boolean },
  onInput: (value: string) => void,
  submit: () => void
): HTMLInputElement {
  const input = d.body.createEl("input", {
    type: "text",
    cls: "ps-dialog-input",
    attr: { placeholder: opts.placeholder, spellcheck: "false" },
  });
  input.value = opts.value ?? "";
  input.addEventListener("input", () => {
    d.error.setText("");
    onInput(input.value);
  });
  input.addEventListener("keydown", (evt) => {
    // Leave Enter to an open suggestion list (it picks the suggestion).
    if (evt.key === "Enter" && !evt.isComposing && !evt.defaultPrevented) {
      evt.preventDefault();
      submit();
    }
  });
  window.setTimeout(() => {
    input.focus();
    if (opts.select) input.select();
  }, 0);
  return input;
}

/** A small rounded button under the input: an icon and the current value. */
function dialogChip(row: HTMLElement, icon: string, onClick: (evt: MouseEvent) => void) {
  const button = row.createEl("button", { cls: "ps-dialog-chip" });
  setIcon(button.createSpan({ cls: "ps-dialog-chip-icon" }), icon);
  const label = button.createSpan({ cls: "ps-dialog-chip-label" });
  button.addEventListener("click", onClick);
  return {
    el: button,
    set(text: string, active: boolean) {
      label.setText(text);
      button.toggleClass("is-set", active);
    },
  };
}

/** Ask for a name: a title, the name to start from, and what it's a name for, as labelled lines. */
export class NameModal extends Modal {
  constructor(
    app: App,
    private options: { title: string; cta: string; value: string; about: Array<[string, string]> },
    private onSubmit: (name: string) => void
  ) {
    super(app);
  }

  onOpen(): void {
    let name = this.options.value;
    const submit = () => {
      if (!name.trim()) return void d.error.setText("Enter a name.");
      this.close();
      this.onSubmit(name.trim());
    };
    const d = dialog(this, this.options.title, this.options.cta, submit);
    dialogInput(d, { placeholder: "Name", value: name, select: true }, (v) => {
      name = v;
      d.cta.disabled = !v.trim();
    }, submit);
    const about = d.body.createEl("dl", { cls: "ps-dialog-about" });
    for (const [label, value] of this.options.about) {
      about.createEl("dt", { text: label });
      about.createEl("dd", { text: value });
    }
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

export class NotebookModal extends Modal {
  private name = "";
  private parent: string;

  constructor(
    app: App,
    private folders: string[],
    defaultParent: string,
    private onCreate: (path: string) => void
  ) {
    super(app);
    this.parent = defaultParent;
  }

  onOpen(): void {
    const submit = () => {
      const problem = folderNameError(this.name);
      if (problem) return void d.error.setText(problem);
      const path = normalizePath(this.parent ? `${this.parent}/${this.name.trim()}` : this.name.trim());
      if (this.app.vault.getAbstractFileByPath(path)) return void d.error.setText("That folder already exists.");
      this.close();
      this.onCreate(path);
    };
    const d = dialog(this, "New folder", "Create", submit);
    const input = dialogInput(d, { placeholder: "Folder name" }, (v) => {
      this.name = v;
      d.cta.disabled = !v.trim();
    }, submit);
    d.cta.disabled = true;
    const row = d.body.createDiv({ cls: "ps-dialog-chips is-end" });
    row.createSpan({ cls: "ps-dialog-chips-label", text: "in" });
    const chip = dialogChip(row, "folder", () => {
      new PickerModal(
        this.app,
        "Put the new folder in…",
        ["", ...this.folders],
        (f) => f || "(top level)",
        (f) => {
          this.parent = f;
          chip.set(f || "(top level)", true);
          input.focus();
        }
      ).open();
    });
    chip.set(this.parent || "(top level)", true);
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

export class TagModal extends Modal {
  private value = "";

  constructor(
    app: App,
    private noteTitle: string,
    private existing: string[],
    private onSubmit: (tag: string) => void
  ) {
    super(app);
  }

  onOpen(): void {
    const submit = () => {
      const tag = normalizeTag(this.value);
      if (!tag) return void d.error.setText("Use letters, digits, - _ or / (no spaces), not only digits.");
      this.close();
      this.onSubmit(tag);
    };
    const d = dialog(this, "Add tag", "Add", submit);
    d.body.createDiv({ cls: "ps-dialog-subtitle", text: `To “${this.noteTitle}”` });
    const input = dialogInput(d, { placeholder: "Tag, e.g. work/client" }, (v) => {
      this.value = v;
      d.cta.disabled = !v.trim();
    }, submit);
    d.cta.disabled = true;
    new ListSuggest(this.app, input, () => this.existing);
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

/** Rename a tag, or put it under another: its whole path is edited, so either can be done. */
export class RenameTagModal extends Modal {
  constructor(
    app: App,
    private options: {
      tag: string;
      /** The name to start from: the tag's own, or where it's about to be moved. */
      value: string;
      cta: string;
      /** What is changed: "In 12 notes, with the 2 tags under it." */
      scope: string;
      /** Whether a tag called this exists and isn't part of the one being renamed. */
      taken: (tag: string) => boolean;
    },
    private onSubmit: (tag: string) => void
  ) {
    super(app);
  }

  onOpen(): void {
    const { tag, scope, taken, cta } = this.options;
    let value = this.options.value;
    const submit = () => {
      const next = normalizeTag(value);
      if (!next) return void d.error.setText("Use letters, digits, - _ or / (no spaces), not only digits.");
      this.close();
      if (next !== tag) this.onSubmit(next);
    };
    const d = dialog(this, `${cta} #${tag}`, cta, submit);
    d.body.createDiv({ cls: "ps-dialog-subtitle", text: scope });
    const note = createDiv({ cls: "ps-dialog-subtitle" });
    const check = () => {
      const next = normalizeTag(value);
      d.cta.disabled = !value.trim();
      note.setText(
        next && taken(next)
          ? `#${next} exists already. The two become one, and that can't be undone.`
          : "Use / to put it under another tag, like home/garden."
      );
    };
    dialogInput(d, { placeholder: "Tag", value, select: true }, (v) => {
      value = v;
      check();
    }, submit);
    d.body.appendChild(note);
    check();
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

export interface QuickTask {
  line: string;
  target: TFile;
}

// "More details" stays open once opened, for the rest of the session.
let detailsOpen = false;

/**
 * New task: one line of text, then labelled Due, Priority, Repeat and Note
 * fields, and Scheduled and Start under "More details", which expands in place. Writes
 * one line in the Tasks plugin's format, so it works with or without Tasks.
 */
export class QuickTaskModal extends Modal {
  private task: NewTask = { text: "" };

  constructor(
    app: App,
    private target: TFile,
    private today: string,
    tasks: TaskLineOptions,
    private onSubmit: (task: QuickTask) => void
  ) {
    super(app);
    this.task = { text: "", ...tasks };
  }

  onOpen(): void {
    const t = this.task;
    const today = this.today;
    const submit = () => {
      if (!t.text.trim()) return void d.error.setText("Describe the task.");
      if (t.recurrence && !t.due && !t.scheduled && !t.start) {
        return void d.error.setText("A repeating task needs a due, scheduled or start date.");
      }
      const line = buildTaskLine(t);
      if (!line) return void d.error.setText("Couldn't write that task.");
      this.close();
      this.onSubmit({ line, target: this.target });
    };
    const d = dialog(this, "New task", "Add task", submit);
    const input = dialogInput(d, { placeholder: "What needs doing?" }, (v) => {
      t.text = v;
      d.cta.disabled = !v.trim();
    }, submit);
    d.cta.disabled = true;
    const refocus = () => {
      d.error.setText("");
      input.focus();
    };

    /** One labelled row: the label, then a dropdown-styled button. */
    const field = (container: HTMLElement, label: string, onClick: (evt: MouseEvent) => void) => {
      const row = container.createDiv({ cls: "ps-dialog-field" });
      row.createDiv({ cls: "ps-dialog-field-label", text: label });
      const button = row.createEl("button", { cls: "dropdown ps-dialog-field-value" });
      button.addEventListener("click", onClick);
      return {
        row,
        set(text: string, active: boolean) {
          button.setText(text);
          button.toggleClass("is-empty", !active);
        },
      };
    };

    /** A date field: quick presets, a date picker, and Clear. */
    const dateField = (container: HTMLElement, label: string, key: "due" | "scheduled" | "start") => {
      const set = (date: string) => {
        t[key] = date || undefined;
        f.set(date ? dateValue(date, today) : "None", !!date);
        summarize();
        refocus();
      };
      const f = field(container, label, (evt) => {
        const at = (evt.currentTarget as HTMLElement).getBoundingClientRect();
        const menu = new Menu();
        for (const p of duePresets(today)) {
          menu.addItem((i) => i.setTitle(p.label).setChecked(t[key] === p.date).onClick(() => set(p.date)));
        }
        menu.addItem((i) => i.setTitle("Pick a date…").onClick(() => openDatePicker(this.app, at, t[key] ?? null, today, set, refocus)));
        if (t[key]) menu.addItem((i) => i.setTitle("None").onClick(() => set("")));
        showUnder(menu, evt);
      });
      f.set("None", false);
    };

    const fields = d.body.createDiv({ cls: "ps-dialog-fields" });
    dateField(fields, "Due", "due");

    const priority = field(fields, "Priority", (evt) => {
      const menu = new Menu();
      for (const p of PRIORITIES) {
        menu.addItem((i) =>
          i.setTitle(`${p.emoji} ${p.label}`).setChecked(t.priority === p.value).onClick(() => setPriority(p.value))
        );
      }
      if (t.priority) menu.addItem((i) => i.setTitle("None").onClick(() => setPriority(undefined)));
      showUnder(menu, evt);
    });
    const setPriority = (value: Priority | undefined) => {
      t.priority = value;
      const p = PRIORITIES.find((x) => x.value === value);
      priority.set(p ? `${p.emoji} ${p.label}` : "None", !!p);
      refocus();
    };
    setPriority(undefined);

    const repeat = field(fields, "Repeat", (evt) => {
      const menu = new Menu();
      for (const r of RECURRENCES) {
        menu.addItem((i) => i.setTitle(capitalize(r)).setChecked(t.recurrence === r).onClick(() => setRepeat(r)));
      }
      if (t.recurrence) {
        menu.addSeparator();
        menu.addItem((i) =>
          i
            .setTitle("Count from when it's done")
            .setChecked(!!t.whenDone)
            .onClick(() => {
              t.whenDone = !t.whenDone;
              setRepeat(t.recurrence);
            })
        );
        menu.addItem((i) => i.setTitle("Never").onClick(() => setRepeat(undefined)));
      }
      showUnder(menu, evt);
    });
    const setRepeat = (value: string | undefined) => {
      t.recurrence = value;
      if (!value) t.whenDone = false;
      repeat.set(value ? `${capitalize(value)}${t.whenDone ? ", from when done" : ""}` : "Never", !!value);
      refocus();
    };
    setRepeat(undefined);

    // Where this one task goes (the default note stays as it is).
    const note = field(fields, "Note", () => {
      new NotePickerModal(this.app, "Add this task to…", (file) => {
        this.target = file;
        note.set(file.basename, true);
        refocus();
      }).open();
    });
    note.set(this.target.basename, true);

    // More details: expands in place (a CSS grid-row transition).
    const toggle = d.body.createEl("button", { cls: "ps-dialog-disclosure" });
    setIcon(toggle.createSpan({ cls: "ps-dialog-disclosure-icon" }), "chevron-right");
    toggle.createSpan({ text: "More details" });
    // Collapsed with a date set: say so, so nothing is written unseen.
    const summary = toggle.createSpan({ cls: "ps-dialog-disclosure-summary" });
    function summarize() {
      const set = [
        t.scheduled ? dateLabel("Scheduled", dueDateLabel(t.scheduled, today)) : "",
        t.start ? dateLabel("Start", dueDateLabel(t.start, today)) : "",
      ].filter(Boolean);
      summary.setText(!detailsOpen && set.length ? `· ${set.join(", ")}` : "");
    }
    const details = d.body.createDiv({ cls: "ps-dialog-details" });
    const extra = details.createDiv({ cls: "ps-dialog-details-inner" }).createDiv({ cls: "ps-dialog-fields" });
    dateField(extra, "Scheduled", "scheduled");
    dateField(extra, "Start", "start");
    const show = (open: boolean) => {
      detailsOpen = open;
      toggle.toggleClass("is-open", open);
      details.toggleClass("is-open", open);
      // Collapsed fields leave the Tab order too.
      details.inert = !open;
      summarize();
    };
    toggle.addEventListener("click", () => {
      show(!detailsOpen);
      input.focus();
    });
    show(detailsOpen);
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

/** Open a chip's menu under the chip, also when it's activated by keyboard. */
function showUnder(menu: Menu, evt: MouseEvent): void {
  const el = evt.currentTarget instanceof HTMLElement ? evt.currentTarget : null;
  if (!el) return void menu.showAtMouseEvent(evt);
  const r = el.getBoundingClientRect();
  menu.showAtPosition({ x: r.left, y: r.bottom + 4 });
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Tomorrow · Mon, Oct 12": the relative label plus the actual date. */
function dateValue(iso: string, today: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  const date = new Date(y, m - 1, d);
  const relative = dueDateLabel(iso, today);
  const absolute = `${WEEKDAYS[date.getDay()]}, ${MONTHS[m - 1]} ${d}${y !== Number(today.slice(0, 4)) ? `, ${y}` : ""}`;
  return /\d/.test(relative) && !/days?/.test(relative) ? absolute : `${capitalize(relative)} · ${absolute}`;
}

/** "Due tomorrow", "Due in 3 days", "Due Oct 20": lowercase only the relative words. */
function dateLabel(name: string, label: string): string {
  return `${name} ${/^(Today|Tomorrow|Yesterday)$/.test(label) ? label.toLowerCase() : label}`;
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Generic type-ahead picker over any list (e.g. "notes with tasks"). */
export class PickerModal<T> extends FuzzySuggestModal<T> {
  constructor(
    app: App,
    placeholder: string,
    private items: T[],
    private text: (item: T) => string,
    private onPick: (item: T) => void
  ) {
    super(app);
    this.setPlaceholder(placeholder);
    this.setInstructions(PICKER_KEYS);
  }

  getItems(): T[] {
    return this.items;
  }

  getItemText(item: T): string {
    return this.text(item);
  }

  onChooseItem(item: T): void {
    this.onPick(item);
  }
}

/**
 * Rename a note, canvas, attachment or folder. Obsidian has no public rename
 * dialog, so this is a small one around the public fileManager.renameFile,
 * which also updates links to the file. The extension is kept.
 */
export class RenameModal extends Modal {
  private name: string;

  constructor(app: App, private file: TAbstractFile) {
    super(app);
    this.name = file instanceof TFile ? file.basename : file.name;
  }

  onOpen(): void {
    const submit = () => {
      const name = this.name.trim();
      const problem = folderNameError(name);
      if (problem) return void d.error.setText(problem);
      const parent = this.file.parent && !this.file.parent.isRoot() ? `${this.file.parent.path}/` : "";
      // An extensionless file (LICENSE) must not gain a trailing dot.
      const ext = this.file instanceof TFile && this.file.extension ? `.${this.file.extension}` : "";
      const path = normalizePath(`${parent}${name}${ext}`);
      if (path === this.file.path) return void this.close();
      if (this.app.vault.getAbstractFileByPath(path)) return void d.error.setText("Something with that name already exists here.");
      this.close();
      this.app.fileManager
        .renameFile(this.file, path)
        .catch((err: Error) => new Notice(`Couldn't rename: ${err.message}`));
    };
    const d = dialog(this, this.file instanceof TFile ? "Rename" : "Rename folder", "Rename", submit);
    dialogInput(d, { placeholder: "Name", value: this.name, select: true }, (v) => {
      this.name = v;
      d.cta.disabled = !v.trim();
    }, submit);
  }

  onClose(): void {
    this.contentEl.empty();
  }
}


/** Text to read, copy or change by hand: an embed block, a board's markdown. */
export class CodeModal extends Modal {
  constructor(
    app: App,
    private title: string,
    private text: string,
    private onSave: (text: string) => Promise<void>
  ) {
    super(app);
  }

  onOpen(): void {
    const d = dialog(this, this.title, "Save", () => {
      this.onSave(input.value).then(
        () => this.close(),
        (err: Error) => d.error.setText(`Couldn't save: ${err.message}`)
      );
    });
    this.modalEl.addClass("ps-code-dialog");
    const input = d.body.createEl("textarea", { cls: "ps-code-input", attr: { spellcheck: "false" } });
    input.value = this.text;
    const copy = createEl("button", { text: "Copy" });
    copy.addEventListener("click", () => {
      navigator.clipboard.writeText(input.value).then(
        () => new Notice("Copied"),
        () => new Notice("Couldn't copy")
      );
    });
    d.cta.parentElement!.prepend(copy);
    window.setTimeout(() => input.focus(), 0);
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

/**
 * Edit a link in the note: where it points and the text it shows. For a
 * wikilink, "Link to" suggests notes as you type.
 */
export class LinkModal extends Modal {
  constructor(
    app: App,
    private link: { wiki: boolean; target: string; text: string; sourcePath: string },
    private onSubmit: (target: string, text: string) => void
  ) {
    super(app);
  }

  onOpen(): void {
    let { target, text } = this.link;
    const submit = () => {
      if (!target.trim()) return void d.error.setText("Enter where the link goes.");
      this.close();
      this.onSubmit(target.trim(), text.trim());
    };
    const d = dialog(this, "Edit link", "Save", submit);
    d.body.createDiv({ cls: "ps-dialog-label", text: "Link to" });
    const to = dialogInput(d, { placeholder: this.link.wiki ? "Note" : "URL", value: target, select: true }, (v) => (target = v), submit);
    if (this.link.wiki) {
      new NoteSuggest(this.app, to, (file) => {
        target = this.app.metadataCache.fileToLinktext(file, this.link.sourcePath);
        to.value = target;
      }, () => true);
    }
    d.body.createDiv({ cls: "ps-dialog-label", text: "Text" });
    dialogInput(d, { placeholder: "Text", value: text }, (v) => (text = v), submit);
    // Both inputs take focus on open; "Link to" is the one that should keep it.
    window.setTimeout(() => to.select(), 0);
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

/** A question before something that can't be undone; its button says Delete. */
export class ConfirmModal extends Modal {
  constructor(app: App, private question: string, private onYes: () => void) {
    super(app);
  }

  onOpen(): void {
    this.contentEl.createEl("p", { text: this.question });
    new Setting(this.contentEl)
      .addButton((b) => b.setButtonText("Cancel").onClick(() => this.close()))
      .addButton((b) =>
        b
          .setButtonText("Delete")
          .setWarning()
          .onClick(() => {
            this.close();
            this.onYes();
          })
      );
  }
}
