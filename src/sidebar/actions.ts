import { App, getAllTags, moment, Notice, normalizePath, PaneType, parseFrontMatterTags, TFile, WorkspaceLeaf } from "obsidian";
import { applyTemplate } from "./core/format";
import { addTag, appendLine, markAsBoard } from "./core/edits";
import { setPinned } from "./core/pin";
import { movedTag, retag } from "./core/tag-edits";
import { sinkDoneTask } from "./core/task-move";
import { matchTaskLine, taskTextColumn, toggleTaskLine } from "./core/tasks";
import { TaskItem } from "./core/types";
import { NEW_BOARD } from "../boards/board";
import { openBoardPage, ownsBoard } from "../boards/page";
import { templateOptions, tasksToggle } from "./internals";

// Obsidian types its moment export as the namespace, which isn't callable
// under this tsconfig; the runtime value is the moment() function.
const now = moment as unknown as () => { format(pattern: string): string };

/*
 * Every write the sidebar makes. Each changes exactly what it names — one
 * task line, one frontmatter line, or a new file — and nothing else, so
 * Tasks-plugin metadata (📅 🔁 ⏫ 🆔 …) passes through untouched.
 */

/**
 * Toggle the task on `lineNo`, but only if that line is still exactly the
 * task we rendered (same status, same text). If the note changed underneath
 * us, write nothing rather than tick — or let the Tasks plugin rewrite — the
 * wrong line. Returns whether the file was changed, so the caller can reset
 * its checkbox when it wasn't.
 */
export async function toggleTask(app: App, path: string, task: TaskItem, sink = false): Promise<boolean> {
  const file = app.vault.getAbstractFileByPath(path);
  if (!(file instanceof TFile)) return false;
  let written = false;
  let stale = false;
  await app.vault.process(file, (data) => {
    const lines = data.split("\n");
    const line = lines[task.line];
    const current = line === undefined ? null : matchTaskLine(line);
    if (!current || current.status !== task.status || current.text !== task.text) {
      stale = true;
      return data;
    }
    const cr = line.endsWith("\r") ? "\r" : "";
    const viaTasks = tasksToggle(app, line.replace(/\r$/, ""), path);
    const next =
      viaTasks !== null
        ? viaTasks
            .split("\n")
            .map((l) => l + cr)
            .join("\n")
        : toggleTaskLine(line);
    if (next === null || next === line) return data;
    lines[task.line] = next;
    written = true;
    // Ticked done (a repeating task's done round may be its second line): to the bottom of its list.
    const done = next.split("\n").findIndex((l) => /^[xX]$/.test(matchTaskLine(l)?.status ?? ""));
    const ticked = !/^[xX]$/.test(task.status) && done >= 0;
    return sink && ticked ? sinkDoneTask(lines.join("\n"), task.line + done) : lines.join("\n");
  });
  if (stale) new Notice("That task moved or changed in its note, so nothing was ticked.");
  return written;
}

/**
 * Rewrite the task on `task.line` with `edit` (the line in, its replacement
 * out), only if that line is still the task we rendered, both before `edit`
 * (which may wait on a dialog) and when writing. Returns whether it wrote.
 */
export async function editTaskLine(
  app: App,
  path: string,
  task: Pick<TaskItem, "line" | "status" | "text">,
  edit: (line: string) => string | Promise<string>
): Promise<boolean> {
  const file = app.vault.getAbstractFileByPath(path);
  if (!(file instanceof TFile)) return false;
  const stale = () => new Notice("That task moved or changed in its note, so nothing was changed.");
  const line = (await app.vault.read(file)).split("\n")[task.line];
  const current = line === undefined ? null : matchTaskLine(line);
  if (!current || current.status !== task.status || current.text !== task.text) return void stale(), false;
  const cr = line.endsWith("\r") ? "\r" : "";
  const next = (await edit(line.slice(0, line.length - cr.length)))
    .split("\n")
    .map((l) => l + cr)
    .join("\n");
  if (next === line) return false;
  let written = false;
  await app.vault.process(file, (data) => {
    const lines = data.split("\n");
    if (lines[task.line] !== line) return data;
    lines[task.line] = next;
    written = true;
    return lines.join("\n");
  });
  if (!written) stale();
  return written;
}

/** A task line with its status character set to `status`. */
export function withTaskStatus(line: string, status: string): string {
  return line.replace(/^(\s*(?:[-*+]|\d+[.)])\s+\[).(\])/, `$1${status}$2`);
}

/** A task line with its text (what follows "- [ ] ") rewritten by `edit`. */
export function withTaskText(line: string, edit: (text: string) => string): string {
  const at = taskTextColumn(line);
  return at ? line.slice(0, at) + edit(line.slice(at)) : line;
}

/** Flip `pinned: true` by editing that one frontmatter line (see setPinned). */
export async function togglePin(app: App, file: TFile): Promise<void> {
  const pinned = app.metadataCache.getFileCache(file)?.frontmatter?.pinned;
  const isPinned = pinned === true || pinned === "true";
  await app.vault.process(file, (data) => setPinned(data, !isPinned));
}

/** Append a finished task line (e.g. from the Tasks dialog) to `file`. */
export async function addTaskLine(app: App, file: TFile, line: string): Promise<void> {
  await app.vault.process(file, (data) => appendLine(data, line.trim()));
}

/**
 * Add a tag to the note's tags property, editing only that property.
 * Returns false — and writes nothing — when the property is in a shape
 * addTag won't edit safely (comments, multi-line lists, …).
 */
export async function addTagToNote(app: App, file: TFile, tag: string): Promise<boolean> {
  let refused = false;
  await app.vault.process(file, (data) => {
    const next = addTag(data, tag);
    if (next === null) {
      refused = true;
      return data;
    }
    return next;
  });
  return !refused;
}

/** Every note in the vault with `tag` or a tag under it. */
export function notesTagged(app: App, tag: string): TFile[] {
  return app.vault.getMarkdownFiles().filter((file) => {
    const cache = app.metadataCache.getFileCache(file);
    return !!cache && !!getAllTags(cache)?.some((t) => movedTag(t.slice(1), tag, "") !== null);
  });
}

/**
 * Rename a tag in every note, or delete it (`to` null), with the tags under
 * it: in the text where Obsidian says the tags are, and in the tags
 * property. A note it can't change safely is left as it was. Returns how
 * many notes changed, and the ones that didn't.
 */
export async function retagNotes(app: App, from: string, to: string | null): Promise<{ changed: number; left: TFile[] }> {
  let changed = 0;
  const left: TFile[] = [];
  for (const file of notesTagged(app, from)) {
    let done = false;
    try {
      await app.vault.process(file, (data) => {
        const cache = app.metadataCache.getFileCache(file);
        const spans = (cache?.tags ?? []).map(({ tag, position }) => ({ tag, start: position.start.offset, end: position.end.offset }));
        const inProperty = !!parseFrontMatterTags(cache?.frontmatter)?.some((t) => movedTag(t.replace(/^#/, ""), from, "") !== null);
        const next = retag(data, spans, inProperty, from, to);
        done = next !== null;
        return next ?? data;
      });
    } catch {
      done = false;
    }
    if (done) changed++;
    else left.push(file);
  }
  return { changed, left };
}

function availablePath(app: App, folder: string, base: string, ext = "md"): string {
  for (let n = 0; ; n++) {
    const name = n ? `${base} ${n}` : base;
    const path = normalizePath(folder ? `${folder}/${name}.${ext}` : `${name}.${ext}`);
    if (!app.vault.getAbstractFileByPath(path)) return path;
  }
}

/** Create an empty canvas in `folder` (null = Obsidian's default location) and open it. */
export async function createCanvas(app: App, folder: string | null): Promise<void> {
  const parent = folder ?? app.fileManager.getNewFileParent("").path;
  const path = availablePath(app, parent === "/" ? "" : parent, "Untitled", "canvas");
  const file = await app.vault.create(path, JSON.stringify({ nodes: [], edges: [] }));
  await openFile(app, file, false);
}

/**
 * Create a Plainsight board in `folder` (null = Obsidian's default
 * location): lists and cards as the Kanban plugin writes them, under
 * Plainsight's own mark. It starts as a copy of the note at `template`
 * (a path; "" = the default lists).
 */
export async function createBoard(app: App, folder: string | null, template: string, name = "Untitled board"): Promise<TFile> {
  const parent = folder ?? app.fileManager.getNewFileParent("").path;
  const path = availablePath(app, parent === "/" ? "" : parent, name);
  let text = NEW_BOARD;
  if (template) {
    const file = app.vault.getAbstractFileByPath(template);
    if (file instanceof TFile) text = markAsBoard(await fromTemplate(app, file, titleOf(path)));
    else new Notice(`The board template “${template}” isn't there any more, so the new board has the default lists.`, 8000);
  }
  return app.vault.create(path, text);
}

const titleOf = (path: string) => path.split("/").pop()!.replace(/\.md$/, "");

/** A template's text for a note called `title`, with {{title}}, {{date}} and {{time}} filled in as the Templates plugin does. */
async function fromTemplate(app: App, template: TFile, title: string): Promise<string> {
  const opts = templateOptions(app);
  return applyTemplate(await app.vault.cachedRead(template), title, (pattern) => now().format(pattern), opts.dateFormat, opts.timeFormat);
}

/**
 * Create a Task List Kanban board in `folder` (null = Obsidian's default
 * location) and open it, as that plugin's own "New kanban" folder action
 * does: a note holding only an empty kanban_plugin property. The plugin
 * shows such a note as a board when it becomes the active tab, so wait
 * (briefly) until Obsidian has read the property, then open it active.
 */
export async function createTaskListBoard(app: App, folder: string | null): Promise<void> {
  const parent = folder ?? app.fileManager.getNewFileParent("").path;
  const path = availablePath(app, parent === "/" ? "" : parent, "Untitled Task List Kanban");
  const file = await app.vault.create(path, "---\nkanban_plugin: {}\n---\n");
  await new Promise<void>((resolve) => {
    if (app.metadataCache.getFileCache(file)?.frontmatter) return resolve();
    const done = () => {
      app.metadataCache.offref(ref);
      window.clearTimeout(timer);
      resolve();
    };
    const ref = app.metadataCache.on("changed", (changed) => {
      if (changed.path === file.path) done();
    });
    const timer = window.setTimeout(done, 1500);
  });
  await app.workspace.getLeaf(false).openFile(file, { active: true });
}

/** Create a note in `folder` (null = Obsidian's default location) and open it. */
export async function createNote(app: App, folder: string | null, template?: TFile): Promise<void> {
  const parent = folder ?? app.fileManager.getNewFileParent("").path;
  const path = availablePath(app, parent === "/" ? "" : parent, "Untitled");
  const file = await app.vault.create(path, template ? await fromTemplate(app, template, titleOf(path)) : "");
  await openFile(app, file, false);
}

/** `mode` is Keymap.isModEvent(evt) for clicks: false = current tab, true/"tab" = new tab. */
export async function openFile(
  app: App,
  file: TFile,
  mode: PaneType | boolean,
  line?: number
): Promise<WorkspaceLeaf> {
  const leaf = app.workspace.getLeaf(mode);
  // A Plainsight board, or a Kanban one with no Kanban plugin to show it:
  // Plainsight's own board page. (A task on a board still opens its line in
  // the Markdown.)
  if (line === undefined && ownsBoard(app, app.metadataCache.getFileCache(file)?.frontmatter)) await openBoardPage(leaf, file);
  else await leaf.openFile(file, line === undefined ? undefined : { eState: { line } });
  return leaf;
}
