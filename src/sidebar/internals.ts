import { App, HoverPopover, Menu, MenuItem, normalizePath, TAbstractFile, TFile, TFolder } from "obsidian";
import type { TaskFormat } from "./core/task-fields";
import type { TaskLineOptions } from "./core/task-line";

/**
 * Undocumented Obsidian and plugin APIs, isolated so they're easy to audit.
 * Every accessor degrades to null/defaults when the shape isn't what we
 * expect, so a changed internal hides a feature instead of throwing.
 */

export interface Bookmark {
  kind: "file" | "folder" | "search";
  title: string;
  /** Vault path for file/folder bookmarks, the query for search ones. */
  target: string;
  /** "#Heading" or "#^block" for bookmarks that point inside a note. */
  subpath: string;
  /** The plugin's own item object; removeBookmark needs this exact reference. */
  raw: unknown;
  /** The bookmark group(s) it sits in, e.g. "Work › Clients"; null at top level. */
  group: string | null;
}

type Loose = Record<string, unknown> | null | undefined;

function internalPlugin(app: App, id: string): Loose {
  const plugins = (app as unknown as { internalPlugins?: { getPluginById?(id: string): unknown } })
    .internalPlugins;
  const plugin = plugins?.getPluginById?.(id) as { enabled?: boolean; instance?: Loose } | null;
  return plugin?.enabled ? plugin.instance : null;
}

const lastSegment = (path: string) => path.split("/").pop()!.replace(/\.md$/, "");

/** Bookmarks (flattened out of groups), or null if the core plugin is off. */
export function readBookmarks(app: App): Bookmark[] | null {
  const items = internalPlugin(app, "bookmarks")?.items;
  if (!Array.isArray(items)) return null;
  const out: Bookmark[] = [];
  const walk = (list: unknown[], groups: string[]) => {
    const group = groups.length ? groups.join(" › ") : null;
    for (const raw of list) {
      const item = raw as Record<string, unknown>;
      const title = typeof item.title === "string" && item.title ? item.title : null;
      const subpath = typeof item.subpath === "string" ? item.subpath : "";
      if (item.type === "group" && Array.isArray(item.items)) walk(item.items, [...groups, title ?? "Group"]);
      else if (item.type === "file" && typeof item.path === "string")
        out.push({ kind: "file", target: item.path, subpath, title: title ?? lastSegment(item.path), raw, group });
      else if (item.type === "folder" && typeof item.path === "string")
        out.push({ kind: "folder", target: item.path, subpath: "", title: title ?? lastSegment(item.path), raw, group });
      else if (item.type === "search" && typeof item.query === "string")
        out.push({ kind: "search", target: item.query, subpath: "", title: title ?? item.query, raw, group });
    }
  };
  walk(items, []);
  return out;
}

/**
 * Remove a bookmark through the Bookmarks plugin, which finds its group,
 * saves, and fires "changed". This is the only way to delete a bookmark to a
 * deleted note: the core Bookmarks pane hides those. Returns false if the
 * API isn't there.
 */
export function removeBookmark(app: App, bookmark: Bookmark): boolean {
  const instance = internalPlugin(app, "bookmarks") as { removeItem?(item: unknown): void } | null;
  if (typeof instance?.removeItem !== "function") return false;
  instance.removeItem(bookmark.raw);
  return true;
}

/** The current Bookmarks plugin instance (identity changes on toggle), or null. */
export function bookmarksInstance(app: App): unknown {
  return internalPlugin(app, "bookmarks") ?? null;
}

/**
 * Call `callback` whenever bookmarks are added, removed, renamed or moved.
 * The Bookmarks instance is an Events object that triggers "changed" from
 * its _onItemsChanged. Returns an unsubscribe function, or null if the
 * plugin is off or the shape is unexpected.
 */
export function onBookmarksChanged(app: App, callback: () => void): (() => void) | null {
  const instance = internalPlugin(app, "bookmarks") as {
    on?(name: string, cb: () => void): unknown;
    offref?(ref: unknown): void;
  } | null;
  if (typeof instance?.on !== "function" || typeof instance.offref !== "function") return null;
  const ref = instance.on("changed", callback);
  return () => instance.offref?.(ref);
}

/** Whether a core plugin (by id, e.g. "daily-notes") is turned on. */
export function corePluginEnabled(app: App, id: string): boolean {
  return internalPlugin(app, id) !== null;
}

/** A folder setting as a vault path; null when unset or the vault root. */
function folderSetting(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const folder = normalizePath(value.trim());
  return folder && folder !== "/" ? folder : null;
}

/** The Daily notes core plugin's folder, or null when unset or the plugin is off. */
export function dailyNotesFolder(app: App): string | null {
  const options = internalPlugin(app, "daily-notes")?.options as Record<string, unknown> | undefined;
  return folderSetting(options?.folder);
}

export interface TemplateOptions {
  folder: string | null;
  dateFormat: string;
  timeFormat: string;
}

export function templateOptions(app: App): TemplateOptions {
  const options = internalPlugin(app, "templates")?.options as Record<string, unknown> | undefined;
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
  return {
    folder: folderSetting(options?.folder),
    dateFormat: str(options?.dateFormat) ?? "YYYY-MM-DD",
    timeFormat: str(options?.timeFormat) ?? "HH:mm",
  };
}

/**
 * Obsidian's "Default location for new attachments" (Files & links), as
 * stored: "/", "./", "./Sub" or "Folder". Read through the same
 * undocumented-but-stable vault.getConfig as the Live Preview takeover.
 */
export function attachmentFolderSetting(app: App): string {
  const vault = app.vault as unknown as { getConfig?(key: string): unknown };
  const value = vault.getConfig?.("attachmentFolderPath");
  return typeof value === "string" ? value : "/";
}

export function openGlobalSearch(app: App, query: string): boolean {
  const search = internalPlugin(app, "global-search") as { openGlobalSearch?(q: string): void } | null;
  if (typeof search?.openGlobalSearch !== "function") return false;
  search.openGlobalSearch(query);
  return true;
}

type Commands = {
  commands?: Record<string, unknown>;
  executeCommandById?(id: string): boolean;
};

/** Whether a command (core or plugin) is registered right now. */
export function hasCommand(app: App, id: string): boolean {
  const commands = (app as unknown as { commands?: Commands }).commands;
  return !!commands?.commands?.[id] && typeof commands.executeCommandById === "function";
}

/**
 * Run a command by id, as the command palette would. Returns false if it
 * isn't registered or declined to run (e.g. needs an open note).
 */
export function runCommand(app: App, id: string): boolean {
  const commands = (app as unknown as { commands?: Commands }).commands;
  if (!hasCommand(app, id)) return false;
  return commands!.executeCommandById!(id) !== false;
}

/** Settings on a tab; `onClosed` runs once, when the window closes. */
export function openSettingsTab(app: App, tabId: string, onClosed?: () => void): void {
  type Settings = { open(): void; openTabById(id: string): void; onClose?(): void };
  const setting = (app as unknown as { setting?: Settings }).setting;
  setting?.open();
  setting?.openTabById(tabId);
  if (!setting || !onClosed) return;
  const hadOwn = Object.prototype.hasOwnProperty.call(setting, "onClose");
  const original = setting.onClose;
  setting.onClose = function (this: Settings) {
    if (hadOwn) setting.onClose = original;
    else delete setting.onClose;
    original?.call(this);
    onClosed();
  };
}

/**
 * Settings → Hotkeys, with its search filled in. If the tab's search field
 * isn't where we expect, the tab still opens, unfiltered.
 */
export function openHotkeys(app: App, query: string): void {
  openSettingsTab(app, "hotkeys");
  const tab = (app as unknown as { setting?: { activeTab?: Loose } }).setting?.activeTab;
  const search = tab?.searchComponent as { setValue?(value: string): void } | undefined;
  const update = tab?.updateHotkeyVisibility;
  if (typeof search?.setValue !== "function" || typeof update !== "function") return;
  search.setValue(query);
  update.call(tab);
}

function tasksApi(app: App): Record<string, unknown> | undefined {
  const plugins = (app as unknown as { plugins?: { plugins?: Record<string, { apiV1?: unknown }> } })
    .plugins?.plugins;
  return plugins?.["obsidian-tasks-plugin"]?.apiV1 as Record<string, unknown> | undefined;
}

/**
 * What Tasks' own dialog adds to a new task: its global filter, today's date
 * when "set created date" is on, and the format it writes fields in. Read
 * from the plugin's saved settings. Without Tasks, only a format: Dataview's
 * when that plugin is on (its users write [due:: …] fields), else emoji.
 * Returns null when Tasks is installed but its settings can't be read, so the
 * caller can fall back to Tasks' own dialog.
 */
export async function tasksLineOptions(app: App, today: string): Promise<TaskLineOptions | null> {
  if (!tasksApi(app)) {
    const plugins = (app as unknown as { plugins?: { plugins?: Record<string, unknown> } }).plugins?.plugins;
    return { format: plugins?.["dataview"] ? "dataview" : "emoji" };
  }
  try {
    const raw = await app.vault.adapter.read(`${app.vault.configDir}/plugins/obsidian-tasks-plugin/data.json`);
    const data = JSON.parse(raw) as { globalFilter?: unknown; setCreatedDate?: unknown; taskFormat?: unknown };
    if (data.globalFilter !== undefined && typeof data.globalFilter !== "string") return null;
    return {
      globalFilter: (data.globalFilter as string | undefined) ?? "",
      created: data.setCreatedDate === true ? today : undefined,
      format: data.taskFormat === "dataview" ? "dataview" : "emoji",
    };
  } catch {
    return null;
  }
}

/** The format new task fields are written in (see tasksLineOptions); emoji if Tasks' settings can't be read. */
export async function tasksFormat(app: App): Promise<TaskFormat> {
  return (await tasksLineOptions(app, ""))?.format ?? "emoji";
}

/** Whether the Tasks plugin is enabled (its API is there). */
export function hasTasksPlugin(app: App): boolean {
  return !!tasksApi(app);
}

/**
 * Open the Tasks plugin's own "Create task" dialog (due, scheduled, priority,
 * recurrence…). Resolves to the finished task line, or "" if cancelled.
 * Returns null when the Tasks API isn't available.
 */
export function tasksCreateModal(app: App): Promise<string> | null {
  const api = tasksApi(app) as { createTaskLineModal?(): Promise<string> } | undefined;
  return typeof api?.createTaskLineModal === "function" ? api.createTaskLineModal() : null;
}

/**
 * Toggle through the Tasks plugin so done dates and recurrence follow its
 * rules. Returns the replacement text (several lines for a recurring task),
 * or null when the API is unavailable.
 */
export function tasksToggle(app: App, line: string, path: string): string | null {
  const api = tasksApi(app) as
    | { executeToggleTaskDoneCommand?(line: string, path: string): string }
    | undefined;
  if (typeof api?.executeToggleTaskDoneCommand !== "function") return null;
  return api.executeToggleTaskDoneCommand(line, path);
}

/**
 * Tasks' own Edit dialog for one task line, which resolves to the edited
 * line (unchanged if cancelled). Null when Tasks or that API is missing.
 */
export function tasksEditLine(app: App): ((line: string) => Promise<string>) | null {
  const api = tasksApi(app) as { editTaskLineModal?(line: string): Promise<string> } | undefined;
  if (typeof api?.editTaskLineModal !== "function") return null;
  return (line) => api.editTaskLineModal!(line);
}

/** Registered only while the Kanban plugin is enabled. */
export const KANBAN_NEW_BOARD = "obsidian-kanban:create-new-kanban-board";
/** Registered only while the Task List Kanban plugin is enabled. */
export const TASK_LIST_KANBAN_NEW_BOARD = "task-list-kanban:create-new-kanban-board";

/**
 * Create a Kanban plugin board in `folder` (null = Obsidian's default
 * location) and open it, through the plugin's own newKanban(folder), which
 * its folder menu uses. Without that method, run its command, which uses
 * the default location.
 */
export async function newKanbanBoard(app: App, folder: string | null): Promise<void> {
  const plugins = (app as unknown as { plugins?: { getPlugin?(id: string): unknown } }).plugins;
  const kanban = plugins?.getPlugin?.("obsidian-kanban") as { newKanban?(folder?: TFolder): Promise<void> } | null;
  const target = folder ? app.vault.getAbstractFileByPath(folder) : null;
  if (typeof kanban?.newKanban === "function") {
    await kanban.newKanban(target instanceof TFolder ? target : undefined);
  } else {
    runCommand(app, KANBAN_NEW_BOARD);
  }
}

/** One result from Omnisearch's public API. */
export interface OmnisearchResult {
  score: number;
  path: string;
  basename: string;
  foundWords: string[];
  excerpt: string;
}

/**
 * Omnisearch's public API (`window.omnisearch`, documented by that plugin),
 * when it's installed and enabled: ranked full-text results, including PDFs
 * and images if its Text Extractor companion is set up.
 */
export function omnisearch(): { search(query: string): Promise<OmnisearchResult[]> } | null {
  const api = (window as unknown as { omnisearch?: { search?: unknown } }).omnisearch;
  return api && typeof api.search === "function"
    ? (api as { search(query: string): Promise<OmnisearchResult[]> })
    : null;
}


/**
 * Hover popovers (Page Preview) place themselves with an internal
 * `position()`, run when shown and again as the preview loads and resizes.
 * Replace it on one popover with `place`, which gets the popover's element
 * and the element it belongs to; when `place` returns false (no room), or
 * Obsidian has changed shape, Obsidian's own placement is kept.
 */
export function placePopover(
  popover: HoverPopover,
  place: (hoverEl: HTMLElement, targetEl: HTMLElement) => boolean
): void {
  const internal = popover as unknown as { position?: unknown; targetEl?: unknown };
  const original = internal.position;
  if (typeof original !== "function") return;
  const position = () => {
    const target = internal.targetEl as HTMLElement | null | undefined;
    const attached = popover.hoverEl.parentElement !== null;
    if (attached && target?.nodeType === 1 && target.isConnected && place(popover.hoverEl, target)) return;
    original.call(popover);
  };
  internal.position = position;
  position();
}

/*
 * Dragging files and folders goes through Obsidian's own drag manager, the
 * one File explorer uses. A drag started here can then be dropped anywhere
 * Obsidian takes files (a note, a tab, File explorer), and files dragged
 * from there can be dropped here. It isn't in the public API: without it
 * nothing is draggable, and nothing else changes.
 */
interface Draggable {
  type?: string;
  title?: string;
  file?: TAbstractFile;
  files?: TAbstractFile[];
}
interface DragManager {
  onDragStart(evt: DragEvent, draggable: object): void;
  dragFile(evt: DragEvent, file: TAbstractFile): object;
  dragFolder(evt: DragEvent, folder: TFolder): object;
  handleDrop(el: HTMLElement, handler: (evt: DragEvent, draggable: Draggable | null, over: boolean) => object | null): void;
  actionEl?: HTMLElement | null;
  onDragEnd?(): void;
}

function dragManager(app: App): DragManager | null {
  const manager = (app as unknown as { dragManager?: Partial<DragManager> }).dragManager;
  const has = (name: keyof DragManager) => typeof manager?.[name] === "function";
  return manager && has("onDragStart") && has("dragFile") && has("dragFolder") && has("handleDrop") ? (manager as DragManager) : null;
}

/**
 * Start dragging `file`. `ghost` is what follows the pointer, held where it
 * was grabbed (`anchor`, from its top left); `action`, inside it, is where
 * Obsidian writes what a drop would do. False if dragging isn't available.
 */
export function startFileDrag(
  app: App,
  evt: DragEvent,
  file: TAbstractFile,
  ghost: { el: HTMLElement; anchor: { x: number; y: number }; action: HTMLElement }
): boolean {
  const manager = dragManager(app);
  if (!manager || !evt.dataTransfer) return false;
  const data = file instanceof TFolder ? manager.dragFolder(evt, file) : manager.dragFile(evt, file);
  manager.onDragStart(evt, { ...data, ghostEl: ghost.el, ghostAnchor: ghost.anchor });
  // With a ghost of our own, the manager makes no line for the action: it gets ours.
  manager.actionEl = ghost.action;
  return true;
}

/** The one file being dragged, out of the sidebar or File explorer; null for anything else. */
export function draggedFile(app: App): TFile | null {
  const dragged = (dragManager(app) as { draggable?: Draggable | null } | null)?.draggable;
  return dragged?.type === "file" && dragged.file instanceof TFile ? dragged.file : null;
}

/** What Obsidian's drag manager is told a dragged task is; nothing of its own takes one. */
const TASK_DRAG = "plainsight-task";

/** Start dragging something that isn't a file, told to the drag manager as `type`. */
function startOwnDrag(
  app: App,
  evt: DragEvent,
  type: string,
  title: string,
  ghost: { el: HTMLElement; anchor: { x: number; y: number }; action: HTMLElement }
): boolean {
  const manager = dragManager(app);
  if (!manager || !evt.dataTransfer) return false;
  manager.onDragStart(evt, { type, title, ghostEl: ghost.el, ghostAnchor: ghost.anchor });
  manager.actionEl = ghost.action;
  // The manager learns that a drag is over from a dragstart that reaches the
  // document. A board keeps its dragstart to itself, so it's told here too.
  evt.target?.addEventListener("dragend", () => manager.onDragEnd?.(), { once: true });
  return true;
}

type Ghost = Parameters<typeof startOwnDrag>[4];

/** Start dragging a task: like startFileDrag, for something that isn't a file. */
export const startTaskDrag = (app: App, evt: DragEvent, title: string, ghost: Ghost): boolean => startOwnDrag(app, evt, TASK_DRAG, title, ghost);

/** What Obsidian's drag manager is told a dragged tag is; its title is the tag, "#" included. */
const TAG_DRAG = "plainsight-tag";

/** Start dragging a tag (without "#"): like startTaskDrag. */
export const startTagDrag = (app: App, evt: DragEvent, tag: string, ghost: Ghost): boolean => startOwnDrag(app, evt, TAG_DRAG, `#${tag}`, ghost);

/** The tag being dragged, without "#"; null for anything else. */
export function draggedTag(app: App): string | null {
  const dragged = (dragManager(app) as { draggable?: Draggable | null } | null)?.draggable;
  return dragged?.type === TAG_DRAG && dragged.title ? dragged.title.slice(1) : null;
}

/** Let `el` take a dropped tag, unless it `has` it already (lower-cased tags, without "#"). */
export function onTagDropped(app: App, el: HTMLElement, has: () => string[], drop: (tag: string) => void): void {
  dragManager(app)?.handleDrop(el, (_evt, _draggable, over) => {
    const tag = draggedTag(app);
    if (!tag) return null;
    if (has().some((t) => t.toLowerCase() === tag.toLowerCase())) return { action: `Has #${tag} already`, dropEffect: "none" };
    if (!over) drop(tag);
    return { action: `Add #${tag}`, dropEffect: "copy", hoverEl: el, hoverClass: "is-drop-target" };
  });
}

/** Start dragging a board's card or list. Only its own board takes it. */
export const startBoardDrag = (app: App, evt: DragEvent, ghost: Ghost): boolean => startOwnDrag(app, evt, "plainsight-board-item", "", ghost);

/** Say beside the pointer what a drop here would do. For targets that handle the drop themselves. */
export function dragAction(app: App, action: string): void {
  (dragManager(app) as (DragManager & { setAction?(text: string): void }) | null)?.setAction?.(action);
}

/** Let `el` take a dropped task: `accept` says what dropping it would do, or null to refuse; `drop` does it. */
export function onTaskDropped(app: App, el: HTMLElement, accept: () => string | null, drop: () => void): void {
  dragManager(app)?.handleDrop(el, (_evt, draggable, over) => {
    const action = draggable?.type === TASK_DRAG ? accept() : null;
    if (!action) return null;
    if (!over) drop();
    return { action, dropEffect: "move", hoverEl: el, hoverClass: "is-drop-target" };
  });
}

/**
 * Let `el` take dropped files and folders. `accept` says what dropping them
 * would do, in a few words, or null to refuse; `drop` does it. While they're
 * over `el` it has the class "is-drop-target".
 */
export function onFilesDropped(
  app: App,
  el: HTMLElement,
  accept: (files: TAbstractFile[]) => string | null,
  drop: (files: TAbstractFile[]) => void
): void {
  dragManager(app)?.handleDrop(el, (_evt, draggable, over) => {
    const files = draggable?.type === "files" ? draggable.files ?? [] : draggable?.file ? [draggable.file] : [];
    const action = files.length ? accept(files) : null;
    if (!action) return null;
    if (!over) drop(files);
    return { action, dropEffect: "move", hoverEl: el, hoverClass: "is-drop-target" };
  });
}

/**
 * Obsidian's own "Edit link" item in an editor's right-click menu, found by
 * its section and icon (its title is translated). Null if it isn't there.
 */
export function editLinkItem(menu: Menu): MenuItem | null {
  const items = (menu as unknown as { items?: Array<MenuItem & { section?: string; iconEl?: HTMLElement }> }).items ?? [];
  return items.find((i) => i.section === "selection" && i.iconEl?.querySelector(".lucide-text-cursor-input")) ?? null;
}
