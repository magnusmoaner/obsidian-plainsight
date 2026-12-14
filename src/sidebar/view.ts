import {
  FileView,
  getLinkpath,
  HoverParent,
  HoverPopover,
  ItemView,
  Keymap,
  MarkdownView,
  Menu,
  normalizePath,
  Notice,
  PaneType,
  Platform,
  SearchComponent,
  setIcon,
  TAbstractFile,
  TFile,
  TFolder,
  WorkspaceLeaf,
} from "obsidian";
import type WysiwygPlugin from "../main";
import { edgeEnds, wrapLabel } from "./core/canvas-map";
import { cardDate, dueDateLabel, localISODate } from "./core/format";
import {
  filterTaskRows,
  folderRows,
  BOARD_TYPES,
  BoardType,
  boardType,
  groupNotesBy,
  kindCounts,
  NoteGrouping,
  groupTaskRows,
  TaskGrouping,
  TaskRow,
  notesOfTaskRows,
  notesFor,
  Place,
  QueryOptions,
  SortKey,
  tagRows,
  TaskFilter,
  taskProgress,
  taskRows,
  TreeRow,
  visibleRows,
  VisibleRow,
  compareNames,
} from "./core/queries";
import {
  AttachmentFile,
  attachmentFolderMatcher,
  AttachmentGrouping,
  attachmentsFor,
  groupAttachments,
  formatSize,
} from "./core/attachments";
import type { OcrBox } from "./core/ocr-boxes";
import { openBoardPage } from "../boards/page";
import { extractSnippet } from "./core/snippet";
import { dragCopy, draggedTask, moveTaskOut, overBoard, setDraggedTask, taskCardCopy } from "../drag";
import { movedPath } from "./core/edits";
import { movedTag, retagQuery } from "./core/tag-edits";
import { addTaskTag } from "./core/task-fields";
import { appendTask } from "./core/task-move";
import { cardTitle, taskDetails } from "./core/task-details";
import { listChips, listGrouping, listSorts } from "../settings-data";
import type { KindFilter } from "./core/view-state";
import type { SavedSearch } from "../settings-data";
import { BadgeEdits, taskBadges } from "./task-badges";
import { PRIORITIES } from "./core/task-line";
import { taskTextColumn } from "./core/tasks";
import { CanvasMap, holdsCards, inFolder, isClosed, NoteSummary, renamedPath, TaskItem } from "./core/types";
import { NAV_WIDTH } from "./core/view-state";
import { SearchModal, SearchSource } from "./search-modal";
import {
  addTagToNote,
  addTaskLine,
  createBoard,
  createCanvas,
  createNote,
  createTaskListBoard,
  editTaskLine,
  notesTagged,
  openFile,
  retagNotes,
  toggleTask,
  togglePin,
  withTaskStatus,
  withTaskText,
} from "./actions";
import {
  canHoldTasks,
  ConfirmModal,
  NotebookModal,
  RenameModal,
  RenameTagModal,
  NotePickerModal,
  PickerModal,
  NameModal,
  TagModal,
  QuickTaskModal,
} from "./modals";
import {
  attachmentFolderSetting,
  Bookmark,
  bookmarksInstance,
  corePluginEnabled,
  dailyNotesFolder,
  onBookmarksChanged,
  openGlobalSearch,
  openSettingsTab,
  hasCommand,
  placePopover,
  hasTasksPlugin,
  KANBAN_NEW_BOARD,
  onFilesDropped,
  onTagDropped,
  onTaskDropped,
  startFileDrag,
  startTagDrag,
  startTaskDrag,
  newKanbanBoard,
  readBookmarks,
  removeBookmark,
  runCommand,
  TASK_LIST_KANBAN_NEW_BOARD,
  tasksLineOptions,
  tasksCreateModal,
  tasksEditLine,
  templateOptions,
} from "./internals";

export const SIDEBAR_VIEW = "plainsight-sidebar";

// Commands the More menu runs, as registered by Obsidian or the plugins.
// Items whose command isn't registered (plugin off or missing) are hidden.
const IMPORTER = "obsidian-importer:open-modal";
const INSERT_TEMPLATE = "templates:insert-template";
const OPEN_TODAY = "daily-notes";
const NAV_COMMANDS: Array<[string, string, string]> = [
  ["switcher:open", "Quick switcher", "file-search"],
  ["graph:open", "Open graph view", "git-fork"],
];
/** Containing notes listed in an attachment's menu before "…and N more". */
const MAX_CONTAINING = 5;
/** Cards rendered per scroll step; the rest load as the end comes into view. */
const BATCH = 100;
/** Nav tree rows per skippable block, and a row's height with its margin. */
const NAV_BLOCK = 40;
/** How long typing must pause before the sidebar catches up with it. */
const TYPING_PAUSE_MS = 800;
const NAV_ROW_HEIGHT = 34;

type ListItem = { label: string } | { note: NoteSummary } | { file: AttachmentFile };

/**
 * One row of the notes or tasks list: `key` says which row it is, `data`
 * what it shows (compared value by value), `draw` makes its element, and
 * `el` is that element once drawn (rows are drawn in batches on scroll).
 */
interface ListEntry {
  key: string;
  data: unknown[];
  draw: () => HTMLElement;
  el: HTMLElement | null;
}

/** Not attachments: notes, canvases and bases are documents in their own right. */
const DOCUMENT_EXTENSIONS = new Set(["md", "canvas", "base"]);

/** The index split into the user's notes and attachment companions. */
interface Partitioned {
  notes: NoteSummary[];
  /** Attachment file path → the extracted-text notes made from it. */
  companions: Map<string, NoteSummary[]>;
  /** Attachment file path → OCR Extractor boxes holding its text, and the notes they're in. */
  boxes: Map<string, Array<{ note: NoteSummary; box: OcrBox }>>;
  isAttachmentFolder: (folder: string) => boolean;
}

// The lists' groupings, sort orders, tabs and chips by name: for their
// menus, and for saying what a filter holds.
const NOTE_GROUPS: Array<[NoteGrouping, string, string]> = [
  ["date", "Date", "calendar"],
  ["folder", "Folder", "folder"],
  ["kind", "Type", "shapes"],
  ["embed", "Note it's embedded in", "file-text"],
  ["none", "No grouping", "list"],
];
const ATTACHMENT_GROUPS: Array<[AttachmentGrouping, string, string]> = [
  ["date", "Date", "calendar"],
  ["folder", "Folder", "folder"],
  ["type", "Type", "shapes"],
  ["none", "No grouping", "list"],
];
const TASK_GROUPS: Array<[TaskGrouping, string, string]> = [
  ["due", "Due date", "calendar"],
  ["scheduled", "Scheduled date", "calendar-clock"],
  ["priority", "Priority", "flag"],
  ["recurrence", "Recurrence", "repeat"],
  ["tag", "Tag", "tag"],
  ["folder", "Folder", "folder"],
  ["note", "Note", "file-text"],
  ["board", "Board", "kanban"],
  ["none", "No grouping", "list"],
];
const SORTS: Array<[SortKey, string]> = [
  ["modified", "Date updated"],
  ["created", "Date created"],
  ["title", "Title"],
];
const TASK_TABS: Array<[TaskFilter, string]> = [
  ["open", "Open"],
  ["overdue", "Overdue"],
  ["done", "Done"],
];
const CHIPS: Record<string, string> = {
  all: "All",
  note: "Notes",
  board: "Boards",
  canvas: "Canvases",
  plainsight: "Plainsight",
  kanban: "Kanban",
  taskList: "Task List Kanban",
};

/** Two columns: places on the left, the selected place's notes or tasks on the right. */
export class SidebarView extends ItemView implements HoverParent {
  private popover: HoverPopover | null = null;
  private place: Place = { kind: "notes" };
  /** The folder last viewed: where a note from a template goes. */
  private lastNotebook: string | null = null;
  private sort: SortKey = "modified";
  private search = "";
  /** Tasks page: only this note's tasks, or all notes when null. */
  private taskNoteFilter: string | null = null;
  /** Mobile shows one column at a time. */
  private mobilePane: "nav" | "list" = "nav";

  /** The left column: the action row above the scrolling places. */
  private placesEl!: HTMLElement;
  private actionsEl!: HTMLElement;
  private navEl!: HTMLElement;
  /** Above the list: how it's grouped and sorted. */
  private howEl!: HTMLElement;
  private filterInput!: SearchComponent;
  private headerEl!: HTMLElement;
  private filtersEl!: HTMLElement;
  private bodyEl!: HTMLElement;
  private observers: IntersectionObserver[] = [];
  private renderTimer: number | null = null;
  /** When a key was last pressed anywhere: updates wait for a pause in typing. */
  private lastKey = 0;
  /** Items rendered so far; re-renders restore at least this many so the
   * saved scroll position still has content to land on. */
  private renderedCount = 0;
  /** Renders the list's next batch, while there is one (renderIncrementally). */
  private renderNext: (() => boolean) | null = null;
  /** Rendered task rows by "path\0line", for O(1) highlight changes. */
  private taskRowEls = new Map<string, HTMLElement>();
  private activeTaskEl: HTMLElement | null = null;
  private unsubscribe: (() => void) | null = null;
  /** Whether the list has been drawn since the running fill began. */
  private drawnWhileLoading = false;
  /** A mouse button or finger is down inside the sidebar. */
  private pointerHeld = false;
  /** A render came due while the pointer was held; run it on release. */
  private renderWaiting = false;
  private unsubscribeBookmarks: (() => void) | null = null;
  private watchedBookmarks: unknown = null;

  constructor(leaf: WorkspaceLeaf, private plugin: WysiwygPlugin) {
    super(leaf);
  }

  getViewType(): string {
    return SIDEBAR_VIEW;
  }

  /**
   * The open Page Preview popover, set and cleared by Obsidian. A render
   * would replace the card it belongs to and close it under the mouse, so
   * renders wait (see queueRender) until it closes.
   */
  get hoverPopover(): HoverPopover | null {
    return this.popover;
  }

  set hoverPopover(popover: HoverPopover | null) {
    this.popover = popover;
    if (popover) {
      placePopover(popover, (hoverEl, target) => this.placeBeside(hoverEl, target));
      return;
    }
    this.markActive();
    if (this.renderWaiting) {
      this.renderWaiting = false;
      this.queueRender();
    }
  }

  getDisplayText(): string {
    return "Plainsight";
  }

  getIcon(): string {
    return "notebook";
  }

  /** The list panel's gaps and rounded corners, from the settings. */
  applyListInset(): void {
    const s = this.plugin.settings;
    this.contentEl.toggleClass("ps-inset-top", s.listInsetTop);
    this.contentEl.toggleClass("ps-inset-bottom", s.listInsetBottom);
    this.contentEl.toggleClass("ps-inset-left", s.listInsetLeft);
    this.contentEl.toggleClass("ps-inset-right", s.listInsetRight);
  }

  async onOpen(): Promise<void> {
    const root = this.contentEl;
    root.empty();
    root.addClass("ps-sidebar");
    this.applyListInset();
    root.toggleClass("is-mobile", Platform.isMobile);
    root.style.setProperty("--ps-nav-width", `${this.plugin.viewState.state.navWidth}px`);

    // The action row sits above the scrolling places, not over them, so it
    // needs no background of its own (a translucent window has none to copy).
    this.placesEl = root.createDiv("ps-places");
    this.actionsEl = this.placesEl.createDiv("ps-nav-actions");
    this.navEl = this.placesEl.createDiv("ps-nav");
    const divider = root.createDiv("ps-divider");
    const list = root.createDiv("ps-list");
    this.headerEl = list.createDiv("ps-list-header");
    // Obsidian's own SearchComponent: the same pill, magnifier and clear
    // button as its other search fields. Built once — re-creating it on
    // every render would steal focus mid-typing.
    this.filterInput = new SearchComponent(list.createDiv("ps-search"))
      .setPlaceholder("Filter")
      .onChange((value) => {
        this.search = value;
        if (!value.trim()) this.endSavedSearch();
        this.resetScroll();
        this.renderList();
      });
    this.filtersEl = list.createDiv("ps-filters");
    this.howEl = list.createDiv("ps-list-how");
    this.bodyEl = list.createDiv("ps-list-body");

    this.makeResizable(divider);
    this.watchListWidth();
    this.unsubscribe = this.plugin.index.subscribe(() => this.onIndexChange());
    // Rebuilding the DOM between pointerdown and pointerup would swallow the
    // click; renders that come due meanwhile wait for the release. Only the
    // main button: a right-click opens a menu, and macOS's native menus take
    // the pointerup, which would leave every later render waiting.
    this.registerDomEvent(this.contentEl, "pointerdown", (evt) => {
      if (evt.button === 0) this.pointerHeld = true;
    });
    const release = () => {
      this.pointerHeld = false;
      if (this.renderWaiting) {
        this.renderWaiting = false;
        this.queueRender();
      }
    };
    this.registerDomEvent(window, "pointerup", release);
    this.registerDomEvent(window, "keydown", () => (this.lastKey = Date.now()), { capture: true });
    this.registerDomEvent(window, "pointercancel", release);
    this.registerDomEvent(window, "blur", release);
    this.registerDomEvent(window, "contextmenu", release);
    this.watchBookmarks();
    this.registerEvent(this.app.workspace.on("file-open", () => this.markActive()));
    // The index tracks .md only; everything else (attachments, and bookmarked
    // canvases/bases) comes straight from the vault, so re-render ourselves.
    const onFile = (file: { path: string }) => {
      if (!/\.md$/i.test(file.path)) this.queueRender();
    };
    for (const name of ["create", "delete", "rename", "modify"] as const) {
      this.registerEvent(this.app.vault.on(name as "create", onFile));
    }
    this.registerEvent(this.app.vault.on("rename", (file, oldPath) => this.followRename(oldPath, file.path)));
    this.render();
  }

  async onClose(): Promise<void> {
    this.resizeObserver?.disconnect();
    if (this.fitFrame !== null) window.cancelAnimationFrame(this.fitFrame);
    this.unsubscribe?.();
    this.unsubscribeBookmarks?.();
    this.disconnectObservers();
    if (this.renderTimer !== null) window.clearTimeout(this.renderTimer);
  }

  /**
   * Index changes arrive in bursts (startup, folder renames); coalesce them.
   * While someone types they arrive with every save, so the update waits
   * until typing pauses: sidebar work never lands between two keystrokes.
   */
  private queueRender(): void {
    if (this.renderTimer !== null) return;
    this.renderTimer = window.setTimeout(() => {
      this.renderTimer = null;
      if (Date.now() - this.lastKey < TYPING_PAUSE_MS) return this.queueRender();
      if (this.pointerHeld || this.popover) this.renderWaiting = true;
      else this.update();
    }, 150);
  }

  /**
   * While the index fills, a full render per batch would redo work
   * proportional to the whole vault every 150 ms. Draw the list once the
   * first batch is in (the most recent notes), then only move the progress
   * bar, and draw everything once more when the fill ends.
   */
  private onIndexChange(): void {
    const loading = this.plugin.index.loading;
    if (!loading) {
      this.drawnWhileLoading = false;
      this.queueRender();
    } else if (!this.drawnWhileLoading && this.plugin.index.size > 0) {
      this.drawnWhileLoading = true;
      this.queueRender();
    } else {
      const bar = this.headerEl.querySelector<HTMLElement>(".ps-loading");
      if (bar) this.showProgress(bar, loading);
      else this.queueRender(); // nothing drawn yet: cheap, the index is still empty
    }
  }

  private showProgress(bar: HTMLElement, loading: { done: number; total: number }): void {
    bar.setAttr("aria-label", `Reading notes: ${loading.done.toLocaleString()} of ${loading.total.toLocaleString()}`);
    bar.setCssProps({ "--ps-progress": `${Math.round((loading.done / Math.max(loading.total, 1)) * 100)}%` });
  }

  /**
   * Keep view state attached to what was renamed — here or in File
   * explorer: the selected folder, fold state of a renamed folder and its
   * subfolders, the task note filter, and the default task note. Otherwise
   * a rename would drop the user back to Notes and unfold everything.
   */
  private followRename(from: string, to: string): void {
    if (this.place.kind === "notebook") {
      this.place = { kind: "notebook", folder: renamedPath(this.place.folder, from, to) };
    }
    if (this.taskNoteFilter) this.taskNoteFilter = renamedPath(this.taskNoteFilter, from, to);
    const collapsed = this.plugin.viewState.state.collapsed;
    const renamed = collapsed.map((key) =>
      key.startsWith("notebook:") ? `notebook:${renamedPath(key.slice("notebook:".length), from, to)}` : key
    );
    if (renamed.some((key, i) => key !== collapsed[i])) this.plugin.viewState.update({ collapsed: renamed });
    // Settings that name a note follow it.
    for (const key of ["defaultTaskNote", "boardTemplate"] as const) {
      const path = this.plugin.settings[key];
      if (path && renamedPath(path, from, to) !== path) void this.plugin.updateSettings({ [key]: renamedPath(path, from, to) });
    }
    this.queueRender();
  }

  /** Re-render everything, e.g. after a setting changed what's shown. */
  refresh(): void {
    this.navKey = "";
    this.render();
  }

  private render(): void {
    this.leaveMissingPlace();
    this.contentEl.toggleClass("show-list", this.mobilePane === "list");
    this.renderNav();
    this.renderList();
  }

  /** After the index or vault changed: only what that changed is redrawn. */
  private update(): void {
    if (this.leaveMissingPlace()) return this.render();
    this.renderNav();
    this.updateList();
  }

  /** A renamed or deleted notebook would otherwise leave an empty list whose
   * "New note" targets a folder that no longer exists; a Daily notes or
   * Templates place whose row is now hidden, a list with no way back. */
  private leaveMissingPlace(): boolean {
    const kind = this.place.kind;
    const gone =
      kind === "notebook"
        ? !this.plugin.indexer.folders().includes(this.place.folder)
        : (kind === "daily" && !this.showsDaily()) ||
          (kind === "templates" && !this.showsTemplates()) ||
          (kind === "boards" && !this.showsBoards()) ||
          (kind === "tasks" && !this.plugin.settings.tasks);
    if (!gone) return false;
    this.place = { kind: "notes" };
    this.resetScroll();
    return true;
  }

  private setPlace(place: Place): void {
    // A search belongs to the list it was typed in: another list starts without one.
    if (!this.isActive(place)) {
      this.filterInput.setValue("");
      this.search = "";
      this.openedSearch = null;
      this.endSavedSearch();
    }
    this.place = place;
    if (place.kind === "notebook") this.lastNotebook = place.folder;
    this.taskNoteFilter = null;
    this.mobilePane = "list";
    this.resetScroll();
    this.render();
  }

  /** A new place, sort, filter or search starts at the top again. */
  private resetScroll(): void {
    this.renderedCount = 0;
    this.bodyEl.scrollTop = 0;
  }

  private isActive(place: Place): boolean {
    return JSON.stringify(place) === JSON.stringify(this.place);
  }

  private queryOptions(search = this.search): QueryOptions {
    return {
      sort: this.sort,
      search,
      templatesFolder: templateOptions(this.app).folder,
      dailyFolder: dailyNotesFolder(this.app),
    };
  }

  /** The Daily notes row: on in settings, and its core plugin on. */
  private showsDaily(): boolean {
    return this.plugin.settings.showDailyNotes && corePluginEnabled(this.app, "daily-notes");
  }

  /** The Templates row: on in settings, and its core plugin on. */
  private showsTemplates(): boolean {
    return this.plugin.settings.showTemplates && corePluginEnabled(this.app, "templates");
  }

  /**
   * Folders listed by a row of their own (Daily notes, Templates), so left
   * out of Folders. Only while that row shows: otherwise Folders is the
   * way to them.
   */
  private ownPlaceFolders(): string[] {
    const folders: string[] = [];
    const daily = this.showsDaily() ? dailyNotesFolder(this.app) : null;
    const templates = this.showsTemplates() ? templateOptions(this.app).folder : null;
    if (daily) folders.push(daily);
    if (templates) folders.push(templates);
    return folders;
  }

  /** In Folders' terms: not an attachment folder, nor one with its own row. */
  private notebookFilter(isAttachmentFolder: (folder: string) => boolean): (folder: string) => boolean {
    const own = this.ownPlaceFolders();
    return (f) => !isAttachmentFolder(f) && !own.some((h) => inFolder(f, h));
  }

  /**
   * Split the index into the user's notes and attachment companions. A note
   * is only folded under a file when it is `type: extracted-text` AND one of
   * its links resolves to an actual attachment — so it has a card to live
   * on. Everything else stays a note, including notes the user keeps inside
   * an Attachments folder and extracts whose source is gone: hiding a note
   * with nowhere else to find it would lose it from the sidebar entirely.
   */
  private partition(): Partitioned {
    const isAttachmentFolder = attachmentFolderMatcher(attachmentFolderSetting(this.app));
    const notes: NoteSummary[] = [];
    const companions = new Map<string, NoteSummary[]>();
    const boxes = new Map<string, Array<{ note: NoteSummary; box: OcrBox }>>();
    for (const note of this.plugin.index.all()) {
      const source = note.extracted ? this.sourceFile(note) : null;
      if (!source) {
        notes.push(note);
        for (const box of note.ocrBoxes) {
          const file = this.app.metadataCache.getFirstLinkpathDest(box.link, note.path);
          if (!file || DOCUMENT_EXTENSIONS.has(file.extension.toLowerCase())) continue;
          const list = boxes.get(file.path);
          if (list) list.push({ note, box });
          else boxes.set(file.path, [{ note, box }]);
        }
        continue;
      }
      const list = companions.get(source.path);
      if (list) list.push(note);
      else companions.set(source.path, [note]);
    }
    return { notes, companions, boxes, isAttachmentFolder };
  }

  /** All text extracted from each attachment, lower-cased: its companion
   * notes' and the OCR Extractor boxes under its embeds. */
  private extractedTexts({ companions, boxes }: Partitioned): Map<string, string> {
    const texts = new Map<string, string>();
    for (const [path, list] of companions) texts.set(path, list.map((n) => n.searchText).join(" "));
    for (const [path, list] of boxes) {
      const text = list.map((b) => b.box.text.toLowerCase()).join(" ");
      texts.set(path, texts.has(path) ? `${texts.get(path)} ${text}` : text);
    }
    return texts;
  }

  /** The first of a companion's links that resolves to an attachment file. */
  private sourceFile(note: NoteSummary): TFile | null {
    for (const link of note.sourceLinks) {
      const file = this.app.metadataCache.getFirstLinkpathDest(link, note.path);
      if (file && !DOCUMENT_EXTENSIONS.has(file.extension.toLowerCase())) return file;
    }
    return null;
  }

  private attachmentFiles(): AttachmentFile[] {
    return this.app.vault
      .getFiles()
      .filter((f) => !DOCUMENT_EXTENSIONS.has(f.extension.toLowerCase()))
      .map((f) => ({
        path: f.path,
        name: f.name,
        folder: !f.parent || f.parent.isRoot() ? "" : f.parent.path,
        extension: f.extension.toLowerCase(),
        size: f.stat.size,
        mtime: f.stat.mtime,
        ctime: f.stat.ctime,
      }));
  }

  /** Where a new note goes: the folder viewed, or the templates folder
   * for a new template; null = Obsidian's default location. */
  private showsBoards(): boolean {
    return this.plugin.settings.boards && this.plugin.settings.showBoardsRow;
  }

  /** Make a board, or a template: at once when there's one kind, from a menu with more. */
  private newBoard(evt: MouseEvent, boards = this.boardMakers()): void {
    if (boards.length === 1) return boards[0].make();
    const menu = new Menu();
    for (const b of boards) menu.addItem((i) => i.setTitle(b.label).setIcon(b.icon).onClick(() => b.make()));
    menu.showAtMouseEvent(evt);
  }

  private currentFolder(): string | null {
    if (this.place.kind === "notebook") return this.place.folder;
    if (this.place.kind === "templates") return templateOptions(this.app).folder;
    return null;
  }

  /** Where a note from a template goes: the folder last viewed, if it's still there. */
  private templateTarget(): string | null {
    const folder = this.lastNotebook;
    return folder && this.plugin.indexer.folders().includes(folder) ? folder : null;
  }

  /** A new note from a template; from a board template, a new board, opened as one. */
  private newFromTemplate(template: TFile, board = false): void {
    if (!board) return void createNote(this.app, this.templateTarget(), template);
    void createBoard(this.app, this.templateTarget(), template.path)
      .then((made) => openBoardPage(this.app.workspace.getLeaf(false), made))
      .catch((err: Error) => new Notice(`Couldn't create the board: ${err.message}`));
  }

  /** Every template, for the Note button's "New note from template…". */
  private pickTemplate(): void {
    const folder = templateOptions(this.app).folder;
    if (!folder) {
      new Notice("Choose a templates folder first, in the Templates core plugin's settings.");
      openSettingsTab(this.app, "templates", () => this.refresh());
      return;
    }
    const templates = this.app.vault
      .getMarkdownFiles()
      .filter((f) => inFolder(f.parent?.path ?? "", folder))
      .sort((a, b) => compareNames(a.path, b.path));
    if (!templates.length) {
      new Notice(`There are no templates in ${folder} yet.`);
      return;
    }
    new PickerModal(this.app, "New note from template", templates, (f) => f.path.slice(folder.length + 1).replace(/\.md$/, ""), (f) =>
      this.newFromTemplate(f)
    ).open();
  }

  /**
   * Ways to make a template in the templates folder: a note first, then a
   * board (with the default lists) while boards are on. Without a templates
   * folder, the one way leads to where to set it.
   */
  private templateMakers(): Array<{ label: string; icon: string; make: () => void }> {
    const folder = templateOptions(this.app).folder;
    if (!folder) return [{ label: "New template", icon: "file-plus-2", make: () => this.setPlace({ kind: "templates" }) }];
    const makers = [{ label: "New template", icon: "file-plus-2", make: () => void createNote(this.app, folder) }];
    if (this.plugin.settings.boards) {
      makers.push({
        label: "New board template",
        icon: "kanban",
        make: () =>
          void createBoard(this.app, folder, "", "Untitled board template")
            .then((board) => openBoardPage(this.app.workspace.getLeaf(false), board))
            .catch((err: Error) => new Notice(`Couldn't create the board template: ${err.message}`)),
      });
    }
    return makers;
  }

  private openToday(): void {
    if (!runCommand(this.app, OPEN_TODAY)) new Notice("Turn on the Daily notes core plugin first.");
  }

  // ---------- nav column ----------

  /**
   * Bookmarks live outside the index; refresh the nav when they change. The
   * listener belongs to the Bookmarks plugin's current instance, which is
   * replaced when the user toggles that core plugin — so re-attach whenever
   * the instance differs from the one we're watching.
   */
  private watchBookmarks(): void {
    const instance = bookmarksInstance(this.app);
    if (instance === this.watchedBookmarks) return;
    this.unsubscribeBookmarks?.();
    this.watchedBookmarks = instance;
    this.unsubscribeBookmarks = onBookmarksChanged(this.app, () => this.renderNav());
  }

  /** What the nav was last drawn from; a render with the same skips the DOM. */
  private navKey = "";

  /**
   * The places column. Index changes arrive every couple of seconds while a
   * note is being typed in, and rebuilding ~1,000 rows each time made
   * typing lag (every new element needs styling, which the editor's own
   * measuring then waits for). So everything the column shows is gathered
   * first, and the DOM is rebuilt only when that differs.
   */
  private renderNav(): void {
    const nav = this.navEl;
    const { notes, isAttachmentFolder } = this.partition();
    const templates = templateOptions(this.app).folder;
    const unfiltered = this.queryOptions("");
    const s = this.plugin.settings;
    const bookmarks = readBookmarks(this.app);
    const noteCount = notesFor(notes, { kind: "notes" }, unfiltered).length;
    const openTasks = taskRows(notes, "open", localISODate(), templates, s.boardCardsInTasks).length;
    const attachmentCount = this.attachmentFiles().length;
    const showsDaily = this.showsDaily();
    const showsTemplates = this.showsTemplates();
    const dailyPlugin = corePluginEnabled(this.app, "daily-notes");
    const dailyFolder = dailyNotesFolder(this.app);
    const dailyCount = showsDaily && dailyFolder ? notesFor(notes, { kind: "daily" }, unfiltered).length : null;
    const templateCount = showsTemplates && templates ? notesFor(notes, { kind: "templates" }, unfiltered).length : null;
    const showsBoards = this.showsBoards();
    const saved = s.showSavedSearches ? s.savedSearches : [];
    const boardCount = showsBoards ? notesFor(notes, { kind: "boards" }, unfiltered).length : null;
    const canMakeBoard = this.boardMakers().length > 0;
    const notebooks = folderRows(this.plugin.indexer.folders(), notes, this.ownPlaceFolders(), isAttachmentFolder);
    const tags = tagRows(notes);

    const tree = (rows: TreeRow[]) => rows.map((r) => [r.path, r.count]);
    const key = JSON.stringify([
      [s.showActionRow, s.showSearchButton, s.showDailyNoteButton, s.showNewFolderButton, s.showNewTaskButton, s.showMoreButton],
      this.place,
      this.plugin.viewState.state.collapsed,
      bookmarks?.map((b) => [b.kind, b.title, b.target, b.group, b.kind === "search" || !!this.app.vault.getAbstractFileByPath(b.target)]) ?? null,
      [noteCount, openTasks, attachmentCount, templateCount, templates, dailyCount, dailyFolder, showsDaily, showsTemplates, dailyPlugin],
      [showsBoards, boardCount, canMakeBoard, s.tasks],
      saved,
      tree(notebooks),
      tree(tags),
    ]);
    if (key === this.navKey) return;
    this.navKey = key;
    // The column is rebuilt, not moved: it stays scrolled where it was.
    const scroll = nav.scrollTop;
    nav.empty();
    this.actionsEl.empty();

    // Evernote-style action row: the Note pill, then round icon buttons. The
    // row and each round button can be turned off in settings; a round
    // button that's off moves into the ⋯ menu. The row is two groups, and on
    // a narrow column the second wraps under the first (styles.css).
    if (s.showActionRow) {
      const main = this.actionsEl.createDiv("ps-action-group is-main");
      const newNote = main.createDiv("ps-new-note");
      setIcon(newNote.createSpan("ps-nav-icon"), "file-plus-2");
      newNote.createSpan({ text: "Note" });
      newNote.addEventListener("click", () => void createNote(this.app, this.currentFolder()));
      if (showsTemplates) {
        newNote.addEventListener("contextmenu", (evt) => {
          const menu = new Menu();
          menu.addItem((i) => i.setTitle("New note from template…").setIcon("layout-template").onClick(() => this.pickTemplate()));
          menu.showAtMouseEvent(evt);
        });
      }
      if (s.showSearchButton) {
        this.roundButton(main, "search", "Search everywhere", () => this.openSearch()).addClass("is-accent");
      }
      const others = this.actionsEl.createDiv("ps-action-group");
      // The Daily note button needs the Daily notes core plugin.
      if (dailyPlugin && s.showDailyNoteButton) this.roundButton(others, "calendar-plus", "Daily note", () => this.openToday());
      if (s.showNewFolderButton) this.roundButton(others, "folder-plus", "New folder", () => this.newNotebook(isAttachmentFolder));
      if (s.tasks && s.showNewTaskButton) this.roundButton(others, "list-checks", "New task", () => void this.newTask());
      if (s.showMoreButton) this.roundButton(others, "more-horizontal", "More", (evt) =>
        this.moreMenu(
          evt,
          tagRows(this.partition().notes).map((t) => t.path),
          {
            search: !s.showSearchButton,
            daily: dailyPlugin && !s.showDailyNoteButton,
            folder: !s.showNewFolderButton,
            task: s.tasks && !s.showNewTaskButton,
          },
          isAttachmentFolder
        )
      );
    }

    // Bookmarks and filters (saved searches) share one section, the filters last.
    const marks = bookmarks ?? [];
    const kept = marks.length ? (saved.length ? "Bookmarks & filters" : "Bookmarks") : "Filters";
    if ((marks.length || saved.length) && this.navHeading(nav, kept, "bookmark", "section:bookmarks")) {
      for (const b of marks) this.bookmarkRow(nav, b);
      for (const search of saved) this.savedSearchRow(nav, search);
    }

    this.placeRow(nav, "Notes", "file-text", { kind: "notes" }, 0, noteCount, () => void createNote(this.app, null));
    if (showsDaily) {
      this.placeRow(nav, "Daily notes", "calendar-days", { kind: "daily" }, 0, dailyCount, () => this.openToday(), "Open today's note");
    }
    if (s.tasks) this.placeRow(nav, "Tasks", "check-circle-2", { kind: "tasks" }, 0, openTasks, () => void this.newTask());
    if (showsBoards) {
      this.placeRow(nav, "Boards", "kanban", { kind: "boards" }, 0, boardCount, canMakeBoard ? (evt) => this.newBoard(evt) : undefined);
    }
    this.placeRow(nav, "Attachments", "paperclip", { kind: "attachments" }, 0, attachmentCount);
    if (showsTemplates) {
      this.placeRow(nav, "Templates", "layout-template", { kind: "templates" }, 0, templateCount, (evt) => this.newBoard(evt, this.templateMakers()));
    }

    if (this.navHeading(nav, "Folders", "folder", "section:notebooks", () => this.newNotebook(isAttachmentFolder))) {
      this.treeSection(nav, notebooks, "notebook", (row) => ({ kind: "notebook", folder: row.path }), "folder");
    }

    if (this.navHeading(nav, "Tags", "tag", "section:tags", () => this.newTag(tags.map((t) => t.path)))) {
      this.treeSection(nav, tags, "tag", (row) => ({ kind: "tag", tag: row.path }));
    }
    nav.scrollTop = scroll;
  }

  /**
   * A section heading that folds its section. Its icon turns into a fold
   * chevron on hover; `onAdd` adds a "+" on the right, also shown on hover.
   * Returns whether the section is expanded.
   */
  private navHeading(
    parent: HTMLElement,
    label: string,
    icon: string,
    key: string,
    onAdd?: (evt: MouseEvent) => void
  ): boolean {
    const collapsed = this.isCollapsed(key);
    const el = parent.createDiv("ps-nav-heading is-foldable");
    el.toggleClass("is-collapsed", collapsed);
    this.foldSlot(el, icon, collapsed);
    el.createSpan({ cls: "ps-nav-label", text: label });
    if (onAdd) this.addButton(el, `New ${label.toLowerCase().replace(/s$/, "")}`, onAdd);
    el.addEventListener("click", () => this.toggleCollapsed(key));
    // Dropping on "Folders" moves to the top level.
    if (key === "section:notebooks") this.dropInto(el, "", "the top level", null);
    return !collapsed;
  }

  /** Icon slot that shows `icon` normally and a fold chevron on hover. */
  private foldSlot(row: HTMLElement, icon: string | null, collapsed: boolean): HTMLElement {
    const slot = row.createSpan("ps-nav-icon ps-fold-slot");
    if (icon) setIcon(slot.createSpan("ps-fold-icon"), icon);
    const chevron = slot.createSpan("ps-nav-chevron");
    chevron.toggleClass("is-collapsed", collapsed);
    setIcon(chevron, "chevron-down");
    return slot;
  }

  private roundButton(
    parent: HTMLElement,
    icon: string,
    label: string,
    onClick: (evt: MouseEvent) => void
  ): HTMLElement {
    const button = parent.createDiv({ cls: "ps-round-button", attr: { "aria-label": label } });
    setIcon(button, icon);
    button.addEventListener("click", onClick);
    return button;
  }

  /**
   * Ways to create a board, for each board plugin that's enabled (its create
   * command is registered only then). Boards go in the folder being viewed.
   */
  private boardMakers(): Array<{ label: string; icon: string; make: () => void }> {
    if (!this.plugin.settings.boards) return [];
    const folder = this.currentFolder();
    const run = (make: () => Promise<void>) => () =>
      void make().catch((err: Error) => new Notice(`Couldn't create the board: ${err.message}`));
    // Plainsight's own board always; the board plugins' kinds while they're on.
    const makers: Array<{ label: string; icon: string; make: () => void }> = [
      {
        label: "New board",
        icon: "kanban",
        // Straight to the board page: Obsidian hasn't read the new file's properties yet.
        make: run(async () => openBoardPage(this.app.workspace.getLeaf(false), await createBoard(this.app, folder, this.plugin.settings.boardTemplate))),
      },
    ];
    if (this.plugin.settings.kanbanBoards && hasCommand(this.app, KANBAN_NEW_BOARD)) {
      makers.push({ label: "New Kanban board", icon: "kanban", make: run(() => newKanbanBoard(this.app, folder)) });
    }
    if (this.plugin.settings.taskListBoards && hasCommand(this.app, TASK_LIST_KANBAN_NEW_BOARD)) {
      makers.push({
        label: "New Task List Kanban board",
        icon: "square-kanban",
        make: run(() => createTaskListBoard(this.app, folder)),
      });
    }
    return makers;
  }

  private moreMenu(
    evt: MouseEvent,
    tags: string[],
    hidden: { search: boolean; daily: boolean; folder: boolean; task: boolean },
    isAttachmentFolder: (folder: string) => boolean
  ): void {
    const menu = new Menu();
    const folder = this.currentFolder();
    // Round buttons turned off in settings.
    if (hidden.search) {
      menu.addItem((i) => i.setTitle("Search everywhere…").setIcon("search").onClick(() => this.openSearch()));
    }
    if (hidden.daily) {
      menu.addItem((i) => i.setTitle("Daily note").setIcon("calendar-plus").onClick(() => this.openToday()));
    }
    if (hidden.folder) {
      menu.addItem((i) => i.setTitle("New folder…").setIcon("folder-plus").onClick(() => this.newNotebook(isAttachmentFolder)));
    }
    if (hidden.task) {
      menu.addItem((i) => i.setTitle("New task…").setIcon("list-checks").onClick(() => void this.newTask()));
    }

    // Create
    menu.addItem((i) => i.setTitle("New tag…").setIcon("tag").onClick(() => this.newTag(tags)));
    menu.addItem((i) =>
      i
        .setTitle("New canvas")
        .setIcon("layout-dashboard")
        .onClick(() => void createCanvas(this.app, folder))
    );
    for (const board of this.boardMakers()) {
      menu.addItem((i) => i.setTitle(board.label).setIcon(board.icon).onClick(() => board.make()));
    }
    if (hasCommand(this.app, INSERT_TEMPLATE)) {
      menu.addItem((i) =>
        i
          .setTitle("Insert template")
          .setIcon("layout-template")
          .onClick(() => this.inNote(() => runCommand(this.app, INSERT_TEMPLATE)))
      );
    }

    // Navigate
    menu.addSeparator();
    menu.addItem((i) =>
      i
        .setTitle("Open Obsidian search")
        .setIcon("search")
        .onClick(() => {
          if (!openGlobalSearch(this.app, "")) new Notice("The core Search plugin is turned off.");
        })
    );
    for (const [id, title, icon] of NAV_COMMANDS) {
      if (!hasCommand(this.app, id)) continue;
      menu.addItem((i) => i.setTitle(title).setIcon(icon).onClick(() => runCommand(this.app, id)));
    }
    if (hasCommand(this.app, IMPORTER)) {
      menu.addItem((i) => i.setTitle("Import…").setIcon("import").onClick(() => runCommand(this.app, IMPORTER)));
    }

    menu.addSeparator();
    menu.addItem((i) => i.setTitle("Expand all").setIcon("chevrons-up-down").onClick(() => this.setAllCollapsed(false)));
    menu.addItem((i) => i.setTitle("Collapse all").setIcon("chevrons-down-up").onClick(() => this.setAllCollapsed(true)));
    menu.addSeparator();
    menu.addItem((i) =>
      i
        .setTitle("Remove bookmarks to deleted notes")
        .setIcon("bookmark-minus")
        .onClick(() => this.plugin.removeDeadBookmarks())
    );
    menu.addItem((i) =>
      i
        .setTitle("Plainsight settings")
        .setIcon("settings")
        .onClick(() => openSettingsTab(this.app, this.plugin.manifest.id))
    );
    menu.showAtMouseEvent(evt);
  }

  /**
   * Run an editor command against the note the user was last in. Clicking
   * the sidebar makes it the active leaf, and editor commands such as
   * Insert template act on the active note — so focus that note first.
   */
  private inNote(run: () => boolean): void {
    const leaf = this.app.workspace.getMostRecentLeaf();
    if (!leaf || leaf.view.getViewType() !== "markdown") {
      new Notice("Open a note first.");
      return;
    }
    this.app.workspace.setActiveLeaf(leaf, { focus: true });
    if (!run()) new Notice("Couldn't run that here. Put the cursor in a note and try again.");
  }

  /** Fold or unfold every section and nested folder/tag at once. */
  private setAllCollapsed(collapsed: boolean): void {
    if (collapsed) {
      const { notes, isAttachmentFolder } = this.partition();
      const parents = (rows: TreeRow[], prefix: string) =>
        visibleRows(rows, new Set())
          .filter((r) => r.hasChildren)
          .map((r) => `${prefix}:${r.path}`);
      this.plugin.viewState.update({
        collapsed: [
          "section:bookmarks",
          "section:notebooks",
          "section:tags",
          ...parents(folderRows(this.plugin.indexer.folders(), notes, this.ownPlaceFolders(), isAttachmentFolder), "notebook"),
          ...parents(tagRows(notes), "tag"),
        ],
      });
    } else {
      this.plugin.viewState.update({ collapsed: [] });
    }
    this.renderNav();
  }

  private addButton(row: HTMLElement, label: string, onAdd: (evt: MouseEvent) => void): void {
    const plus = row.createSpan({ cls: "ps-nav-add", attr: { "aria-label": label } });
    setIcon(plus, "plus-circle");
    plus.addEventListener("click", (evt) => {
      evt.stopPropagation();
      onAdd(evt);
    });
  }

  private isCollapsed(key: string): boolean {
    return this.plugin.viewState.state.collapsed.includes(key);
  }

  private toggleCollapsed(key: string): void {
    this.setCollapsed(key, !this.isCollapsed(key));
    this.renderNav();
  }

  /** Record a fold state without re-rendering (callers render once after). */
  private setCollapsed(key: string, collapsed: boolean): void {
    const list = this.plugin.viewState.state.collapsed;
    if (collapsed === list.includes(key)) return;
    this.plugin.viewState.update({ collapsed: collapsed ? [...list, key] : list.filter((k) => k !== key) });
  }

  private navRow(
    parent: HTMLElement,
    label: string,
    icon: string | null,
    depth: number,
    count: number | null,
    active: boolean
  ): HTMLElement {
    const row = parent.createDiv("ps-nav-item");
    row.style.setProperty("--ps-depth", String(depth));
    row.toggleClass("is-active", active);
    const iconEl = row.createSpan("ps-nav-icon");
    if (icon) setIcon(iconEl, icon);
    row.createSpan({ cls: "ps-nav-label", text: label });
    if (count !== null) row.createSpan({ cls: "ps-nav-count", text: String(count) });
    return row;
  }

  private placeRow(
    parent: HTMLElement,
    label: string,
    icon: string | null,
    place: Place,
    depth: number,
    count: number | null,
    onAdd?: (evt: MouseEvent) => void,
    addLabel = `New ${label.toLowerCase().replace(/s$/, "")}`
  ): void {
    const row = this.navRow(parent, label, icon, depth, count, this.isActive(place));
    if (onAdd) this.addButton(row, addLabel, onAdd);
    row.addEventListener("click", () => this.setPlace(place));
    // A note dropped on Templates becomes a template: it moves into that folder.
    const templates = place.kind === "templates" ? templateOptions(this.app).folder : null;
    if (templates) this.dropInto(row, templates, "Templates", null, true);
  }

  // ---------- drag and drop ----------

  /** Make a card or a folder row draggable. */
  private draggable(el: HTMLElement, path: string): void {
    el.draggable = true;
    el.addEventListener("dragstart", (evt) => {
      const file = this.app.vault.getAbstractFileByPath(path);
      if (file) dragCopy(evt, el, (ghost) => startFileDrag(this.app, evt, file, ghost));
    });
  }

  /**
   * Make a task's row draggable: into a note, onto a bookmarked note, or onto
   * a board, where it becomes a card. Over a board, the copy that follows the
   * pointer turns into a card of that board's width.
   */
  private draggableTask(el: HTMLElement, note: NoteSummary, task: TaskItem, today: string): void {
    el.draggable = true;
    el.addEventListener("dragstart", (evt) => {
      const details = taskDetails(task.text);
      dragCopy(
        evt,
        el,
        (ghost) => {
          if (!startTaskDrag(this.app, evt, details.description || task.text, ghost)) return false;
          setDraggedTask({ path: note.path, ref: { line: task.line, status: task.status, text: task.text } });
          taskCardCopy(ghost.el, task.status, task.text, (foot) =>
            taskBadges(foot, details, isClosed(task), today, { due: task.due, done: task.done })
          );
          return true;
        },
        overBoard,
        () => setDraggedTask(null)
      );
    });
  }

  /**
   * Let a bookmarked note's row take a task dropped on it: the task moves to
   * the end of that note, without opening it. (Note cards can't be targets:
   * they're never on screen with the Tasks list.)
   */
  private dropTaskOnNote(row: HTMLElement, file: TFile): void {
    onTaskDropped(
      this.app,
      row,
      () => (draggedTask() && draggedTask()!.path !== file.path ? `Move to the end of “${file.basename}”` : null),
      () => {
        const task = draggedTask();
        if (!task) return;
        void moveTaskOut(this.app, task, async (block) => {
          await this.app.vault.process(file, (text) => appendTask(text, block));
        }).then((moved) => moved && new Notice(`Moved the task to “${file.basename}”.`));
      }
    );
  }

  /** A folded folder a drag has rested on, and since when: it opens after a moment. */
  private dropRest: { key: string; since: number } | null = null;

  /**
   * Let a row take files and folders dropped on it: they move into `folder`
   * ("" is the top level). `foldKey`: the row is a folded folder, which opens
   * when a drag rests on it. `notesOnly`: folders aren't taken.
   */
  private dropInto(el: HTMLElement, folder: string, name: string, foldKey: string | null, notesOnly = false): void {
    const movable = (files: TAbstractFile[]) =>
      files.filter((f) => !(notesOnly && !(f instanceof TFile && f.extension === "md")) && movedPath(f.path, folder) !== null);
    onFilesDropped(
      this.app,
      el,
      (files) => {
        if (!movable(files).length) return null;
        if (foldKey) {
          const now = Date.now();
          if (this.dropRest?.key !== foldKey) this.dropRest = { key: foldKey, since: now };
          else if (now - this.dropRest.since > 800) {
            this.dropRest = null;
            this.setCollapsed(foldKey, false);
            this.renderNav();
          }
        }
        return folder ? `Move into “${name}”` : "Move to the top level";
      },
      (files) => void this.moveInto(movable(files), folder, name)
    );
  }

  /** Move files and folders into `folder`, links to them following; one that would overwrite something stays. */
  private async moveInto(files: TAbstractFile[], folder: string, name: string): Promise<void> {
    const moved: string[] = [];
    for (const file of files) {
      const to = movedPath(file.path, folder);
      if (!to) continue;
      if (this.app.vault.getAbstractFileByPath(normalizePath(to))) {
        new Notice(`“${file.name}” wasn't moved: ${folder ? `“${name}”` : "the top level"} already has something with that name.`);
        continue;
      }
      try {
        await this.app.fileManager.renameFile(file, normalizePath(to));
        moved.push(file instanceof TFile ? file.basename : file.name);
      } catch (err) {
        new Notice(`Couldn't move “${file.name}”: ${(err as Error).message}`);
      }
    }
    if (moved.length) new Notice(`Moved ${moved.length === 1 ? `“${moved[0]}”` : `${moved.length} items`} to ${folder ? `“${name}”` : "the top level"}.`);
  }

  /** Let a tag row take notes dropped on it: they get the tag. */
  private dropOnTag(el: HTMLElement, tag: string): void {
    const notes = (files: TAbstractFile[]) => files.filter((f): f is TFile => f instanceof TFile && f.extension === "md");
    onFilesDropped(
      this.app,
      el,
      (files) => (notes(files).length ? `Add #${this.writtenTag(tag)}` : null),
      (files) => {
        for (const note of notes(files)) this.tagNote(note, this.writtenTag(tag));
      }
    );
  }

  /** Add a tag dropped on a note's card, or that the card was dropped on. */
  private tagNote(note: TFile, tag: string): void {
    void addTagToNote(this.app, note, tag).then((added) => {
      new Notice(
        added
          ? `Added #${tag} to “${note.basename}”.`
          : `“${note.basename}” has a tags property Plainsight won't edit automatically. Add the tag in the note's Properties instead.`
      );
    });
  }

  /** A tag as it's written in the vault; rows are keyed by its lower-cased form. */
  private writtenTag(tag: string): string {
    const tags = this.plugin.index.all().flatMap((n) => n.tags);
    const own = tags.find((t) => t.toLowerCase() === tag);
    // A tag that only groups others is written as the start of one of them.
    return own ?? tags.find((t) => t.toLowerCase().startsWith(`${tag}/`))?.slice(0, tag.length) ?? tag;
  }

  /** The right-click menu of a tag: rename it, put it under another, or delete it, in every note. */
  private tagMenu(evt: MouseEvent, tag: string): void {
    evt.preventDefault();
    const menu = new Menu();
    menu.addItem((i) => i.setTitle("Rename…").setIcon("pencil-line").onClick(() => this.renameTag(tag)));
    menu.addItem((i) => i.setTitle("Move to…").setIcon("folder-tree").onClick(() => this.moveTag(tag)));
    menu.addSeparator();
    menu.addItem((i) => i.setTitle("Delete…").setIcon("trash-2").setWarning(true).onClick(() => this.deleteTag(tag)));
    menu.showAtMouseEvent(evt);
  }

  /** Every tag in the vault, lower-cased, with those that only group others. */
  private allTags(): string[] {
    return tagRows(this.plugin.index.all()).map((t) => t.path);
  }

  /** What changing a tag would change, in words: "12 notes", and "the 2 tags under it" if it has any. */
  private tagScope(tag: string): { notes: string; under: string | null } {
    const n = notesTagged(this.app, tag).length;
    const under = this.allTags().filter((t) => t.startsWith(`${tag}/`)).length;
    return { notes: `${n} note${n === 1 ? "" : "s"}`, under: under ? `the ${under === 1 ? "tag" : `${under} tags`} under it` : null };
  }

  /** Ask for the tag's new name, starting from `value`. */
  private renameTag(tag: string, value?: string): void {
    const written = this.writtenTag(tag);
    const { notes, under } = this.tagScope(tag);
    new RenameTagModal(
      this.app,
      {
        tag: written,
        value: value ?? written,
        cta: value === undefined ? "Rename" : "Move",
        scope: `In ${notes}${under ? `, with ${under}` : ""}.`,
        taken: (to) => movedTag(to, tag, "") === null && this.allTags().includes(to.toLowerCase()),
      },
      (to) => void this.retag(tag, to)
    ).open();
  }

  /** Pick the tag to put this one under, then confirm its new name. */
  private moveTag(tag: string): void {
    const cut = tag.lastIndexOf("/");
    const parent = cut === -1 ? "" : tag.slice(0, cut);
    const places = ["", ...this.allTags().filter((t) => movedTag(t, tag, "") === null)].filter((t) => t !== parent);
    new PickerModal(
      this.app,
      `Put #${this.writtenTag(tag)} under…`,
      places,
      (t) => (t ? `#${this.writtenTag(t)}` : "(top level)"),
      (to) => {
        const name = this.writtenTag(tag).slice(cut + 1);
        this.renameTag(tag, to ? `${this.writtenTag(to)}/${name}` : name);
      }
    ).open();
  }

  private deleteTag(tag: string): void {
    const { notes, under } = this.tagScope(tag);
    new ConfirmModal(
      this.app,
      `Delete #${this.writtenTag(tag)}${under ? ` and ${under}` : ""} from ${notes}? The notes stay, and a tag inside a sentence stays as a word. This can't be undone.`,
      () => void this.retag(tag, null)
    ).open();
  }

  /** Rename a tag in every note, or delete it (null); what the sidebar remembers about it follows. */
  private async retag(tag: string, to: string | null): Promise<void> {
    const written = this.writtenTag(tag);
    const { changed, left } = await retagNotes(this.app, tag, to);
    const notes = `${changed} note${changed === 1 ? "" : "s"}`;
    if (changed) new Notice(to === null ? `Deleted #${written} from ${notes}.` : `#${written} is now #${to} in ${notes}.`);
    if (left.length) {
      const names = left.slice(0, 5).map((f) => `“${f.basename}”`).join(", ");
      new Notice(
        `#${written} is still in ${names}${left.length > 5 ? ` and ${left.length - 5} more` : ""}: the tags property is written in a way ` +
          "Plainsight won't edit, or the note was being changed. Change the tag there by hand.",
        0
      );
    }
    if (!changed) return;
    const place = this.place.kind === "tag" ? movedTag(this.place.tag, tag, to ?? "") : null;
    if (to === null) {
      if (place !== null) this.setPlace({ kind: "notes" });
      return;
    }
    if (place !== null) this.place = { kind: "tag", tag: place.toLowerCase() };
    const follow = (key: string) => (key.startsWith("tag:") ? movedTag(key.slice(4), tag, to.toLowerCase()) : null);
    this.plugin.viewState.update({ collapsed: [...new Set(this.plugin.viewState.state.collapsed.map((key) => (follow(key) === null ? key : `tag:${follow(key)}`)))] });
    const saved = this.plugin.settings.savedSearches;
    const followed = saved.map((s) => {
      const at = s.place.kind === "tag" ? movedTag(s.place.tag, tag, to.toLowerCase()) : null;
      return { ...s, query: retagQuery(s.query, tag, to), place: at === null ? s.place : { kind: "tag" as const, tag: at } };
    });
    if (JSON.stringify(followed) !== JSON.stringify(saved)) await this.plugin.updateSettings({ savedSearches: followed });
    this.queueRender();
  }

  /** Indented rows; parents get a chevron that folds their children. */
  private treeSection(
    parent: HTMLElement,
    rows: TreeRow[],
    keyPrefix: string,
    toPlace: (row: TreeRow) => Place,
    /** Shown on every row; on parents it gives way to the fold chevron on hover. */
    icon: string | null = null
  ): void {
    const collapsed = new Set(
      this.plugin.viewState.state.collapsed
        .filter((k) => k.startsWith(`${keyPrefix}:`))
        .map((k) => k.slice(keyPrefix.length + 1))
    );
    // Rows go in blocks the browser skips while they're scrolled out of
    // view (content-visibility), so a long tree costs little to restyle.
    const visible = visibleRows(rows, collapsed);
    let block = parent;
    visible.forEach((row, i) => {
      if (i % NAV_BLOCK === 0) {
        block = parent.createDiv("ps-nav-block");
        const n = Math.min(NAV_BLOCK, visible.length - i);
        block.style.setProperty("contain-intrinsic-size", `auto ${n * NAV_ROW_HEIGHT}px`);
      }
      this.treeRow(block, row, keyPrefix, toPlace, icon);
    });
  }

  private treeRow(
    parent: HTMLElement,
    row: VisibleRow,
    keyPrefix: string,
    toPlace: (row: TreeRow) => Place,
    icon: string | null
  ): void {
    const place = toPlace(row);
    const el = this.navRow(parent, row.name, icon, row.depth + 1, row.count, this.isActive(place));
    const key = `${keyPrefix}:${row.path}`;
    if (place.kind === "notebook") {
      const folder = place.folder;
      this.draggable(el, folder);
      this.dropInto(el, folder, row.name, row.collapsed ? key : null);
    } else if (place.kind === "tag") {
      const { tag } = place;
      this.dropOnTag(el, tag);
      el.draggable = true;
      el.addEventListener("dragstart", (evt) => dragCopy(evt, el, (ghost) => startTagDrag(this.app, evt, this.writtenTag(tag), ghost)));
      el.addEventListener("contextmenu", (evt) => this.tagMenu(evt, tag));
    }
    if (place.kind === "notebook") {
      el.addEventListener("contextmenu", (evt) => {
        const folder = this.app.vault.getAbstractFileByPath(place.folder);
        if (folder instanceof TFolder) this.fileMenu(evt, folder);
      });
    }
    el.addEventListener("click", () => {
      if (!row.hasChildren) return this.setPlace(place);
      // A parent is a place and a group: the first click selects it (and
      // opens it if folded); clicking it again while selected folds or
      // unfolds it, like a section heading.
      if (this.isActive(place)) return this.toggleCollapsed(key);
      if (row.collapsed) this.setCollapsed(key, false);
      this.setPlace(place);
    });
    if (!row.hasChildren) return;
    // Swap the icon slot for one that shows the chevron on hover.
    el.addClass("is-foldable");
    const slot = this.foldSlot(el, icon, row.collapsed);
    el.querySelector(".ps-nav-icon")!.replaceWith(slot);
    slot.addEventListener("click", (evt) => {
      evt.stopPropagation();
      this.toggleCollapsed(key);
    });
  }

  private bookmarkRow(parent: HTMLElement, bookmark: Bookmark): void {
    const icon =
      bookmark.kind === "folder" ? "folder" : bookmark.kind === "search" ? "search" : "file-text";
    const target = bookmark.kind === "search" ? null : this.app.vault.getAbstractFileByPath(bookmark.target);
    // Obsidian keeps a bookmark after its note is deleted; show it, but say so.
    const missing = bookmark.kind !== "search" && !target;
    const row = this.navRow(parent, bookmark.title, icon, 1, null, false);
    // The bookmark's group, where folders show their count.
    if (bookmark.group) row.createSpan({ cls: "ps-nav-count ps-nav-group", text: bookmark.group });
    row.toggleClass("is-missing", missing);
    if (missing) row.setAttribute("aria-label", `Deleted: ${bookmark.target}. Click to remove the bookmark.`);
    // A bookmarked note (not a board) takes a task dropped on it.
    if (bookmark.kind === "file" && target instanceof TFile && canHoldTasks(this.app, target)) this.dropTaskOnNote(row, target);
    const menu = (evt: MouseEvent) => {
      evt.preventDefault();
      const m = new Menu();
      m.addItem((item) =>
        item
          .setTitle("Remove bookmark")
          .setIcon("bookmark-minus")
          .onClick(() => {
            if (!removeBookmark(this.app, bookmark)) {
              new Notice("Couldn't remove it: the Bookmarks plugin didn't respond as expected.");
            }
          })
      );
      m.showAtMouseEvent(evt);
    };
    row.addEventListener("contextmenu", menu);
    row.addEventListener("click", (evt) => {
      if (missing) {
        // Nothing to open; offer the one useful action right here.
        menu(evt);
      } else if (bookmark.kind === "folder" && target instanceof TFolder) {
        this.setPlace({ kind: "notebook", folder: target.path });
      } else if (bookmark.kind === "search") {
        openGlobalSearch(this.app, bookmark.target);
      } else if (target instanceof TFile) {
        // openLinkText honours a heading/block subpath; openFile would not.
        void this.app.workspace.openLinkText(
          `${target.path}${bookmark.subpath}`,
          "",
          Keymap.isModEvent(evt)
        );
      }
    });
  }

  // ---------- "+" flows ----------

  /** Our quick-add dialog; the finished task is appended as one line. */
  private async newTask(): Promise<void> {
    const target = await this.taskNote();
    if (!target) return;
    const add = async (file: TFile, line: string) => {
      if (!line.trim()) return; // cancelled
      try {
        await addTaskLine(this.app, file, line);
        new Notice(`Task added to ${file.basename}`);
      } catch (err) {
        new Notice(`Couldn't add the task to ${file.basename}: ${(err as Error).message}\n${line}`, 0);
      }
    };
    const today = localISODate();
    const options = await tasksLineOptions(this.app, today);
    // Tasks is installed but its settings can't be read: we can't write a
    // line it would accept, so use its own dialog.
    if (options === null) {
      void tasksCreateModal(this.app)?.then((line) => add(target, line), () => undefined);
      return;
    }
    new QuickTaskModal(this.app, target, today, options, (task) => void add(task.target, task.line)).open();
  }

  /** The default task note; the first time (or if it's gone), ask and remember. */
  private taskNote(): Promise<TFile | null> {
    const current = this.app.vault.getAbstractFileByPath(this.plugin.settings.defaultTaskNote);
    // Only a plain Markdown note: appending to a canvas, base or PDF would
    // corrupt it, and in a Kanban board the task would be hidden.
    if (current instanceof TFile && canHoldTasks(this.app, current)) return Promise.resolve(current);
    return new Promise((resolve) => {
      new NotePickerModal(this.app, "Choose the note new tasks are added to", (file) => {
        void this.plugin.updateSettings({ defaultTaskNote: file.path });
        new Notice(`New tasks will go to ${file.basename}. Change it in Plainsight settings.`);
        resolve(file);
      }).open();
    });
  }

  private newNotebook(isAttachmentFolder: (folder: string) => boolean, parentFolder?: string): void {
    const folders = this.plugin.indexer.folders().filter(this.notebookFilter(isAttachmentFolder)).sort(compareNames);
    const parent = parentFolder ?? (this.place.kind === "notebook" ? this.place.folder : "");
    new NotebookModal(this.app, folders, parent, (path) => {
      void this.app.vault.createFolder(path).then(
        () => this.setPlace({ kind: "notebook", folder: path }),
        (err: Error) => new Notice(`Couldn't create the folder: ${err.message}`)
      );
    }).open();
  }

  private newTag(existing: string[]): void {
    const file = this.app.workspace.getActiveFile();
    if (!file || file.extension !== "md") {
      new Notice("Open a note first: a new tag is added to the note you're in.");
      return;
    }
    new TagModal(this.app, file.basename, existing, (tag) => {
      void addTagToNote(this.app, file, tag).then((added) => {
        if (added) this.setPlace({ kind: "tag", tag: tag.toLowerCase() });
        else
          new Notice(
            `"${file.basename}" has a tags property Plainsight won't edit automatically ` +
              "(comments or a multi-line list). Add the tag in the note's Properties instead.",
            8000
          );
      });
    }).open();
  }

  // ---------- divider ----------

  private makeResizable(divider: HTMLElement): void {
    divider.addEventListener("mousedown", (down) => {
      down.preventDefault();
      const startX = down.clientX;
      const startWidth = this.placesEl.getBoundingClientRect().width;
      let width = startWidth;
      const move = (evt: MouseEvent) => {
        width = Math.min(NAV_WIDTH.max, Math.max(NAV_WIDTH.min, startWidth + evt.clientX - startX));
        this.contentEl.style.setProperty("--ps-nav-width", `${width}px`);
      };
      const up = () => {
        document.removeEventListener("mousemove", move);
        document.removeEventListener("mouseup", up);
        // Saved once, when the drag ends.
        this.plugin.viewState.update({ navWidth: Math.round(width) });
      };
      document.addEventListener("mousemove", move);
      document.addEventListener("mouseup", up);
    });
  }

  // ---------- list column ----------

  // ---------- search everywhere ----------

  /** Search everywhere (the search window); `initial` pre-fills the query. */
  openSearch(initial = ""): void {
    new SearchModal(this.app, this.searchSource(), initial).open();
  }

  /**
   * Show a place with nothing narrowing its list (no Filter text or note
   * filter), its nav row unfolded, selected and scrolled into view, and the
   * sidebar revealed.
   */
  private showPlace(place: Place): void {
    const parentOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
    const unfold: string[] = [];
    if (place.kind === "notebook") {
      unfold.push("section:notebooks");
      for (let p = parentOf(place.folder); p; p = parentOf(p)) unfold.push(`notebook:${p}`);
    } else if (place.kind === "tag") {
      unfold.push("section:tags");
      for (let p = parentOf(place.tag); p; p = parentOf(p)) unfold.push(`tag:${p}`);
    }
    const collapsed = this.plugin.viewState.state.collapsed;
    if (unfold.some((key) => collapsed.includes(key))) {
      this.plugin.viewState.update({ collapsed: collapsed.filter((key) => !unfold.includes(key)) });
    }
    this.filterInput.setValue("");
    this.search = "";
    this.setPlace(place);
    void this.app.workspace.revealLeaf(this.leaf);
    this.navEl.querySelector(".ps-nav-item.is-active")?.scrollIntoView({ block: "nearest" });
  }

  /** A snapshot of what to search, taken when the window opens. */
  private searchSource(): SearchSource {
    const part = this.partition();
    const { notes, companions, boxes, isAttachmentFolder } = part;
    const extracted = this.extractedTexts(part);
    const templates = templateOptions(this.app).folder;
    const boards = this.plugin.settings.boardCardsInTasks;
    const today = localISODate();
    const open = (path: string, newTab: boolean) => {
      const file = this.app.vault.getAbstractFileByPath(path);
      if (file instanceof TFile) void openFile(this.app, file, newTab ? "tab" : false);
    };
    const card = (path: string) => () =>
      Array.from(this.bodyEl.querySelectorAll<HTMLElement>(".ps-card")).find((el) => el.dataset.path === path);
    const tags = new Map<string, string>();
    for (const note of notes) for (const tag of note.tags) if (!tags.has(tag.toLowerCase())) tags.set(tag.toLowerCase(), tag);
    return {
      notes: () => notes,
      savedSearches: () => {
        const { showSavedSearches, savedSearches } = this.plugin.settings;
        return showSavedSearches ? savedSearches.map((saved) => ({ saved, where: this.placeTitle(saved.place) })) : [];
      },
      openSavedSearch: (saved) => this.openSavedSearch(saved),
      // Tasks turned off: none to find.
      taskRows: () =>
        this.plugin.settings.tasks
          ? [...taskRows(notes, "open", today, templates, boards), ...taskRows(notes, "done", today, templates, boards)]
          : [],
      attachments: () =>
        this.attachmentFiles().map((file) => ({
          file,
          extracted: extracted.get(file.path) ?? "",
          companion: companions.get(file.path)?.[0]?.path ?? null,
          boxText: boxes.get(file.path)?.map((b) => b.box.text).join("\n") ?? null,
        })),
      folders: () => this.plugin.indexer.folders().filter(this.notebookFilter(isAttachmentFolder)).sort(compareNames),
      tags: () => [...tags.values()].sort(compareNames),
      // A note: its folder in the nav (Notes for the vault root; Daily notes
      // or Templates for theirs), with the note's card selected, and the note open.
      openNote: (path, newTab) => {
        const note = this.plugin.index.get(path);
        const own = (folder: string | null, shown: boolean) => !!note && shown && !!folder && inFolder(note.folder, folder);
        let place: Place = { kind: "notes" };
        if (own(templates, this.showsTemplates())) place = { kind: "templates" };
        else if (own(dailyNotesFolder(this.app), this.showsDaily())) place = { kind: "daily" };
        else if (note?.folder) place = { kind: "notebook", folder: note.folder };
        // A remembered kind filter that leaves this note out would hide it here too.
        const kind = this.plugin.viewState.state.noteKindFilter;
        const shown = kind === "plainlist" ? !!note?.plainlist || this.plainlistProjects().has(path) : kind === note?.kind;
        if (note && kind !== "all" && !shown) this.plugin.viewState.update({ noteKindFilter: "all" });
        this.showPlace(place);
        this.revealInList(card(path))?.addClass("is-active");
        open(path, newTab);
      },
      // A task: the Tasks list on the tab that holds it, the task selected,
      // and its note open with the caret on it.
      openTask: (row, newTab) => {
        const closed = isClosed(row.task);
        const tab = this.plugin.viewState.state.taskFilter;
        if (closed ? tab !== "done" : tab === "done") this.plugin.viewState.update({ taskFilter: closed ? "done" : "open" });
        this.plugin.activeTask = { path: row.note.path, line: row.task.line };
        this.showPlace({ kind: "tasks" });
        this.revealInList(() => this.taskRowEls.get(`${row.note.path}\u0000${row.task.line}`));
        this.markActiveTask();
        void this.openTaskIn(row.note.path, row.task.line, newTab ? "tab" : false);
      },
      openAttachment: (path, newTab) => {
        this.showPlace({ kind: "attachments" });
        this.revealInList(card(path))?.addClass("is-active");
        open(path, newTab);
      },
      openFolder: (path) => this.showPlace({ kind: "notebook", folder: path }),
      // Tag places are keyed by the lower-cased tag path, like the nav's rows.
      openTag: (tag) => this.showPlace({ kind: "tag", tag: tag.toLowerCase() }),
      showInList: (list, filter) => {
        this.showPlace({ kind: list });
        this.filterInput.setValue(filter);
        this.search = filter;
        this.resetScroll();
        this.renderList();
      },
      obsidianSearch: (query) => {
        if (!openGlobalSearch(this.app, query)) new Notice("The core Search plugin is turned off.");
      },
      tasksAvailable: () => this.plugin.settings.tasks && hasTasksPlugin(this.app),
      // Into the note last edited, on lines of its own at the caret; with no
      // note open, onto the clipboard instead.
      insertTasksQuery: (block) => {
        const leaf = this.app.workspace.getMostRecentLeaf();
        const view = leaf?.view;
        if (!(view instanceof MarkdownView)) {
          void navigator.clipboard.writeText(block).then(
            () => new Notice("No note is open, so the Tasks query was copied instead."),
            () => new Notice("Open a note to insert the Tasks query into.")
          );
          return;
        }
        this.app.workspace.setActiveLeaf(view.leaf, { focus: true });
        // After the caret's line if it has text, else on it; with a blank line
        // between the block and any text above. One edit, so one undo.
        const editor = view.editor;
        const { line } = editor.getCursor();
        const text = editor.getLine(line);
        const above = text.trim() !== "" || (line > 0 && editor.getLine(line - 1).trim() !== "");
        const at = { line, ch: text.trim() ? text.length : 0 };
        editor.replaceRange(`${text.trim() ? "\n" : ""}${above ? "\n" : ""}${block}\n`, at);
      },
    };
  }

  /** The Boards list: the type of board shown. Kept until the sidebar closes. */
  private boardTypeFilter: BoardType | "all" = "all";

  /** The notes or tasks list as drawn; empty for the other lists. */
  private listEntries: ListEntry[] = [];

  private renderList(): void {
    const what = { tasks: "tasks", boards: "boards", attachments: "attachments", templates: "templates", daily: "daily notes" } as Record<
      string,
      string
    >;
    this.filterInput.setPlaceholder(`Search ${what[this.place.kind] ?? "notes"}`);
    const scroll = this.bodyEl.scrollTop;
    this.headerEl.empty();
    this.filtersEl.empty();
    this.listEntries = [];

    if (this.place.kind === "tasks" || this.isNoteList()) {
      this.drawEntries(this.place.kind === "tasks" ? this.renderTasks() : this.renderNotes());
    } else if (this.place.kind === "attachments") {
      this.clearBody();
      this.renderAttachments();
    } else {
      // Daily notes or Templates with no folder set in its core plugin.
      const daily = this.place.kind === "daily";
      this.clearBody();
      this.renderHeader(this.placeTitle(), null);
      const empty = this.bodyEl.createDiv("ps-empty");
      empty.createDiv({ text: `No ${daily ? "daily notes" : "templates"} folder is set.` });
      empty.createDiv({
        cls: "ps-empty-hint",
        text: `Choose one in the ${daily ? "Daily notes" : "Templates"} core plugin's settings, and its notes are listed here.`,
      });
      const button = empty.createEl("button", { text: "Choose folder" });
      button.addEventListener("click", () =>
        openSettingsTab(this.app, daily ? "daily-notes" : "templates", () => this.refresh())
      );
    }
    this.bodyEl.scrollTop = scroll;
  }

  /** Places listed as note cards (Daily notes or Templates without a folder isn't). */
  private isNoteList(): boolean {
    const kind = this.place.kind;
    if (kind === "templates") return !!templateOptions(this.app).folder;
    if (kind === "daily") return !!dailyNotesFolder(this.app);
    return kind !== "tasks" && kind !== "attachments";
  }

  private clearBody(): void {
    this.disconnectObservers();
    this.taskRowEls.clear();
    this.activeTaskEl = null;
    this.bodyEl.empty();
  }

  /** A fresh list body: the rows (drawn in batches), or the empty-list text. */
  private drawEntries(entries: ListEntry[] | string): void {
    this.clearBody();
    if (typeof entries === "string") {
      this.bodyEl.createDiv({ cls: "ps-empty", text: entries });
      return;
    }
    this.listEntries = entries;
    this.renderIncrementally(entries.length, (i) => {
      entries[i].el = entries[i].draw();
    });
  }

  /**
   * The list after the index changed, typically a note being typed in.
   * Header and filters are redrawn (they're small); in the body, when the
   * same rows are listed in the same order, only rows whose content changed
   * are drawn again, in place. Otherwise the body is rebuilt.
   */
  private updateList(): void {
    if (!(this.place.kind === "tasks" || this.isNoteList()) || !this.listEntries.length) return this.renderList();
    const scroll = this.bodyEl.scrollTop;
    this.headerEl.empty();
    this.filtersEl.empty();
    const next = this.place.kind === "tasks" ? this.renderTasks() : this.renderNotes();
    const old = this.listEntries;
    const sameRows =
      typeof next !== "string" && next.length === old.length && next.every((entry, i) => entry.key === old[i].key);
    if (typeof next === "string" || !sameRows) {
      this.drawEntries(next);
      this.bodyEl.scrollTop = scroll;
      return;
    }
    next.forEach((entry, i) => {
      const was = old[i];
      const same = entry.data.length === was.data.length && entry.data.every((value, j) => value === was.data[j]);
      if (same) return;
      // `old` is the array the batch renderer reads, so rows not drawn yet
      // pick up the new content when they're scrolled to.
      old[i] = entry;
      if (!was.el) return;
      const el = entry.draw();
      was.el.replaceWith(el);
      entry.el = el;
    });
  }

  private renderNotes(): ListEntry[] | string {
    const view = this.plugin.viewState.state;
    const everything = notesFor(this.partition().notes, this.place, this.queryOptions());
    const onBoards = this.place.kind === "boards";
    const counts = kindCounts(everything);
    const projects = this.plainlistProjects();
    const ofPlainlist = (n: NoteSummary) => !!n.plainlist || projects.has(n.path);
    const plainlist = everything.filter(ofPlainlist).length;
    // A remembered kind this place doesn't have would show an empty list
    // with no visible cause; fall back to all.
    const wantedKind = view.noteKindFilter;
    const kind = wantedKind !== "all" && (wantedKind === "plainlist" ? plainlist : counts[wantedKind]) ? wantedKind : null;
    // The Boards list filters by type of board instead.
    const wanted = this.boardTypeFilter;
    const type = onBoards && wanted !== "all" && everything.some((n) => boardType(n) === wanted) ? wanted : null;
    const list = onBoards
      ? type
        ? everything.filter((n) => boardType(n) === type)
        : everything
      : kind
        ? everything.filter((n) => (kind === "plainlist" ? ofPlainlist(n) : n.kind === kind))
        : everything;
    const datedOnly = this.place.kind === "daily" || this.place.kind === "templates";
    const grouping: NoteGrouping = datedOnly ? "date" : view.noteGroupBy;
    this.renderHeader(this.placeTitle(), list.length);
    if (onBoards) this.boardTypeChips(everything, type);
    else this.kindChips(counts, kind, plainlist);
    if (!list.length) {
      const none = onBoards ? "No boards" : "No notes";
      return this.plugin.index.loading ? "Loading notes…" : this.search ? "No matches" : none;
    }
    const entries: ListEntry[] = [];
    const embeddedIn = onBoards ? this.embeddingNotes() : undefined;
    const today = localISODate();
    for (const group of groupNotesBy(list, this.sort, grouping, embeddedIn && ((b) => embeddedIn.get(b.path) ?? null))) {
      if (group.label) entries.push(this.labelEntry(group.label, group.label));
      for (const note of group.notes) {
        // A changed note is a new summary object, so the reference says it all;
        // what a card shows from other notes goes alongside.
        const project = projects.get(note.path) ?? null;
        const due = note.plainlist ? this.plainlistToday(note, today) : null;
        entries.push({ key: `note:${note.path}`, data: [note, project, due], draw: () => this.renderCard(note, project, due), el: null });
      }
    }
    return entries;
  }

  private labelEntry(name: string, text: string): ListEntry {
    return {
      key: `label:${name}`,
      data: [text],
      draw: () => this.bodyEl.createDiv({ cls: "ps-group-label", text }),
      el: null,
    };
  }

  /**
   * All · Notes · Boards · Canvases, with counts. Shown only when the place
   * holds more than one kind — a folder of plain notes needs no filter.
   */
  /** All · Notes · Boards · Canvases · Plainlist (its file and projects, which are notes too). Shown with two or more. */
  private kindChips(counts: Record<"note" | "board" | "canvas", number>, active: string | null, plainlist: number): void {
    const kinds = (["note", "board", "canvas"] as const).filter((k) => counts[k] > 0);
    if (kinds.length + (plainlist ? 1 : 0) < 2) return;
    const labels = { note: "Notes", board: "Boards", canvas: "Canvases" };
    const chip = (label: string, value: KindFilter, count: number) =>
      this.filterChip(label, count, (active ?? "all") === value, () => this.plugin.viewState.update({ noteKindFilter: value }));
    chip("All", "all", counts.note + counts.board + counts.canvas);
    for (const k of kinds) chip(labels[k], k, counts[k]);
    if (plainlist) chip("Plainlist", "plainlist", plainlist);
  }

  /** The Boards list's own chips: All · Plainsight · Kanban · Task List Kanban. Shown with two types or more. */
  private boardTypeChips(boards: NoteSummary[], active: BoardType | null): void {
    const types = BOARD_TYPES.filter((t) => boards.some((b) => boardType(b) === t));
    if (types.length < 2) return;
    const labels = { plainsight: "Plainsight", kanban: "Kanban", taskList: "Task List Kanban" };
    const chip = (label: string, value: BoardType | "all", count: number) =>
      this.filterChip(label, count, (active ?? "all") === value, () => (this.boardTypeFilter = value));
    chip("All", "all", boards.length);
    for (const t of types) chip(labels[t], t, boards.filter((b) => boardType(b) === t).length);
  }

  private filterChip(label: string, count: number, active: boolean, pick: () => void): void {
    const el = this.filtersEl.createDiv({ cls: "ps-filter" });
    el.createSpan({ text: label });
    el.createSpan({ cls: "ps-filter-count", text: String(count) });
    el.toggleClass("is-active", active);
    el.addEventListener("click", () => {
      pick();
      this.resetScroll();
      this.renderList();
    });
  }

  /**
   * Each embedded board's path → the name of the note that embeds it (the
   * first found, for a board embedded in several).
   * shortcut: knows a note's first embed block only (as its card does), widen with the index if notes with several boards matter.
   */
  private embeddingNotes(): Map<string, string> {
    const out = new Map<string, string>();
    for (const note of this.plugin.index.all()) {
      if (!note.embeddedBoard) continue;
      const board = this.app.metadataCache.getFirstLinkpathDest(note.embeddedBoard, note.path);
      if (board && !out.has(board.path)) out.set(board.path, note.title);
    }
    return out;
  }

  /** Render `count` items in batches as the user scrolls, not all at once. */
  private renderIncrementally(count: number, renderAt: (i: number) => void): void {
    let next = 0;
    let size = Math.max(BATCH, this.renderedCount);
    let sentinel: HTMLElement | null = null;
    let observer: IntersectionObserver | null = null;
    // Renders the next batch; true while more remain. Run by scrolling (the
    // sentinel), or directly to reach an item further down (revealInList).
    const step = (): boolean => {
      observer?.disconnect();
      sentinel?.remove();
      const end = Math.min(next + size, count);
      for (; next < end; next++) renderAt(next);
      this.renderedCount = next;
      size = BATCH;
      if (next >= count) {
        this.renderNext = null;
        return false;
      }
      const mark = (sentinel = this.bodyEl.createDiv("ps-sentinel"));
      const watcher = (observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((e) => e.isIntersecting) && mark.isConnected) step();
        },
        { root: this.bodyEl }
      ));
      watcher.observe(mark);
      this.observers.push(watcher);
      return true;
    };
    this.renderNext = step;
    step();
  }

  /** Render batches until `find` turns up an element, then scroll to it. */
  private revealInList(find: () => HTMLElement | null | undefined): HTMLElement | null {
    let el = find() ?? null;
    while (!el && this.renderNext?.()) el = find() ?? null;
    el?.scrollIntoView({ block: "center" });
    return el;
  }

  private fitFrame: number | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private lastBodyWidth = 0;

  /** Fit newly rendered cards' tag rows on the next frame, once per batch. */
  private queueFitTags(): void {
    if (this.fitFrame !== null) return;
    this.fitFrame = window.requestAnimationFrame(() => {
      this.fitFrame = null;
      this.fitTagRows();
    });
  }

  /**
   * Keep each card's meta row on one line: show as many tags as fit after
   * the date and badge, and fold the rest into "+N". All widths are read
   * first, then all rows written, so a batch costs one layout pass. Rows
   * are refitted only when the list's width changes.
   */
  private fitTagRows(): void {
    const rows = Array.from(this.bodyEl.querySelectorAll<HTMLElement>('.ps-card-meta[data-fit="pending"]'));
    if (!rows.length) return;
    const GAP = 6;
    const MORE = 34; // room kept for a "+N" chip
    // Reset phase (writes only): show everything again before measuring.
    for (const row of rows) {
      for (const el of Array.from(row.children) as HTMLElement[]) el.style.display = "";
    }
    // Read phase (reads only): one layout for the whole batch.
    const plans = rows.map((row) => {
      const children = Array.from(row.children) as HTMLElement[];
      const tags = children.filter((el) => el.hasClass("ps-card-tag"));
      const fixed = children.filter((el) => !el.hasClass("ps-card-tag") && !el.hasClass("ps-card-more"));
      return {
        row,
        tags,
        available: row.clientWidth,
        fixedWidth: fixed.reduce((sum, el) => sum + el.offsetWidth + GAP, 0),
        tagWidths: tags.map((el) => el.offsetWidth),
      };
    });
    // Write phase.
    for (const { row, tags, available, fixedWidth, tagWidths } of plans) {
      let used = fixedWidth;
      let shown = 0;
      for (let i = 0; i < tags.length; i++) {
        const reserve = i < tags.length - 1 ? MORE : 0;
        if (used + tagWidths[i] + GAP + reserve > available) break;
        used += tagWidths[i] + GAP;
        shown++;
      }
      tags.forEach((el, i) => (el.style.display = i < shown ? "" : "none"));
      const more = row.querySelector<HTMLElement>(".ps-card-more");
      if (more) {
        const hidden = tags.length - shown;
        more.textContent = hidden ? `+${hidden}` : "";
        more.style.display = hidden ? "" : "none";
        if (hidden) more.title = tags.slice(shown).map((el) => el.textContent).join(", ");
      }
      row.dataset.fit = "done";
    }
  }

  /** Refit every rendered row when the list column changes width. */
  private watchListWidth(): void {
    this.resizeObserver = new ResizeObserver((entries) => {
      const width = Math.round(entries[0]?.contentRect.width ?? 0);
      if (width === this.lastBodyWidth) return;
      this.lastBodyWidth = width;
      this.bodyEl.querySelectorAll<HTMLElement>(".ps-card-meta").forEach((row) => (row.dataset.fit = "pending"));
      this.queueFitTags();
    });
    this.resizeObserver.observe(this.bodyEl);
  }

  private disconnectObservers(): void {
    for (const o of this.observers) o.disconnect();
    this.observers = [];
    this.renderNext = null;
  }

  private renderHeader(title: string, count: number | null): void {
    const row = this.headerEl.createDiv("ps-header-row");
    // Mobile shows one column at a time: a full-size back button in the
    // title row returns to the places list.
    if (Platform.isMobile) {
      const back = row.createEl("button", { cls: "ps-back", attr: { "aria-label": "Back to places" } });
      setIcon(back, "chevron-left");
      back.addEventListener("click", () => {
        this.mobilePane = "nav";
        this.render();
      });
    }
    row.createSpan({ cls: "ps-title", text: title });
    if (count !== null) row.createSpan({ cls: "ps-count", text: String(count) });
    // While notes are still being read, counts are still growing: say so.
    const loading = this.plugin.index.loading;
    if (loading && loading.total > 0) {
      this.showProgress(this.headerEl.createDiv({ cls: "ps-loading", attr: { role: "progressbar" } }), loading);
    }
    const actions = row.createDiv("ps-actions");

    // The first button creates what this place lists: a task on Tasks, a
    // template on Templates, a note everywhere else.
    if (this.place.kind === "tasks") {
      const task = actions.createDiv({ cls: "ps-action", attr: { "aria-label": "New task" } });
      setIcon(task, "list-checks");
      task.addEventListener("click", () => void this.newTask());
    } else if (this.place.kind === "daily") {
      const today = actions.createDiv({ cls: "ps-action", attr: { "aria-label": "Open today's note" } });
      setIcon(today, "calendar-plus");
      today.addEventListener("click", () => this.openToday());
    } else if (this.place.kind !== "boards") {
      const templates = this.place.kind === "templates";
      const add = actions.createDiv({ cls: "ps-action", attr: { "aria-label": templates ? "New template" : "New note" } });
      setIcon(add, "file-plus-2");
      add.addEventListener("click", () => (templates ? this.templateMakers()[0].make() : void createNote(this.app, this.currentFolder())));
    }

    // New board: only for board plugins that are enabled. With one, a click
    // creates that kind; with both, it asks which.
    // Daily notes and Templates: none, nor a choice of grouping; they're
    // grouped by date. On Templates the button makes a board template.
    const datedOnly = this.place.kind === "daily" || this.place.kind === "templates";
    let boards = this.place.kind === "templates" ? this.templateMakers().slice(1) : datedOnly ? [] : this.boardMakers();
    if (this.place.kind === "boards" && boards.length) {
      // On Boards the first button makes a Plainsight board; the board
      // plugins' kinds follow in the next one.
      const [own, ...others] = boards;
      const add = actions.createDiv({ cls: "ps-action", attr: { "aria-label": own.label } });
      setIcon(add, "kanban");
      add.addEventListener("click", () => own.make());
      boards = others;
    }
    if (boards.length) {
      const plugins = this.place.kind === "boards";
      const label = boards.length === 1 ? boards[0].label : plugins ? "New Kanban or Task List Kanban board" : "New board";
      const board = actions.createDiv({ cls: "ps-action", attr: { "aria-label": label } });
      setIcon(board, plugins ? "square-kanban" : "kanban");
      board.addEventListener("click", (evt) => this.newBoard(evt, boards));
    }

    // Above the list, in a few quiet words: how it's grouped and sorted,
    // each part a menu to change it. Tasks are ordered by their grouping;
    // Daily notes and Templates are always grouped by date.
    const how = this.howEl;
    how.empty();
    const part = (text: string, label: string, open: (evt: MouseEvent) => void) => {
      const button = how.createEl("button", { cls: "ps-list-how-choice", attr: { "aria-label": label } });
      button.createSpan({ text });
      setIcon(button.createSpan("ps-filter-caret"), "chevron-down");
      button.addEventListener("click", open);
    };
    const named = (list: Array<[string, string, ...string[]]>, key: string) => (list.find(([k]) => k === key)?.[1] ?? key).toLowerCase();
    const grouped = (key: string, list: Array<[string, string, ...string[]]>, open: (evt: MouseEvent) => void) =>
      part(key === "none" ? "Not grouped" : `Grouped by ${named(list, key)}`, "Group by", open);
    const view = this.plugin.viewState.state;
    if (this.place.kind === "tasks") {
      // As the list is drawn: by due date when grouped by board with boards turned off.
      grouped(view.taskGroupBy === "board" && !this.plugin.settings.boards ? "due" : view.taskGroupBy, TASK_GROUPS, (evt) => this.groupMenu(evt));
    } else if (this.place.kind === "attachments") {
      grouped(view.attachmentGroupBy, ATTACHMENT_GROUPS, (evt) => this.attachmentGroupMenu(evt));
    } else if (!datedOnly) {
      grouped(view.noteGroupBy, NOTE_GROUPS, (evt) => this.noteGroupMenu(evt));
    }
    if (this.place.kind !== "tasks") part(`Sorted by ${named(SORTS, this.sort)}`, "Sort", (evt) => this.sortMenu(evt));
    this.saveSearchButton(actions);
  }

  private sortMenu(evt: MouseEvent): void {
    const menu = new Menu();
    for (const [key, label] of SORTS) {
      menu.addItem((item) =>
        item
          .setTitle(label)
          .setChecked(this.sort === key)
          .onClick(() => {
            this.sort = key;
            this.resetScroll();
            this.renderList();
          })
      );
    }
    menu.showAtMouseEvent(evt);
  }

  private placeTitle(place: Place = this.place): string {
    switch (place.kind) {
      case "notes":
        return "Notes";
      case "tasks":
        return "Tasks";
      case "boards":
        return "Boards";
      case "daily":
        return "Daily notes";
      case "templates":
        return "Templates";
      case "attachments":
        return "Attachments";
      case "notebook":
        return place.folder.split("/").pop()!;
      case "tag":
        return `#${place.tag}`;
    }
  }

  // ---------- filters: saved searches, as the interface calls them ----------

  /** The current list and what's typed in its search field, without a name yet. */
  private currentSearch(): Omit<SavedSearch, "name"> | null {
    const query = this.search.trim();
    if (!query) return null;
    const state = this.plugin.viewState.state;
    const current: Omit<SavedSearch, "name"> =
      this.place.kind === "tasks" ? { place: this.place, query, taskFilter: state.taskFilter } : { place: this.place, query };
    // How the list is grouped, which chip is chosen and how it's sorted are part of what's saved.
    const grouping = listGrouping(this.place);
    if (grouping) current.groupBy = state[grouping.key];
    if (listChips(this.place)) current.chip = this.place.kind === "boards" ? this.boardTypeFilter : state.noteKindFilter;
    if (listSorts(this.place)) current.sort = this.sort;
    return current;
  }

  /** What a filter holds, line by line, for the dialogs that save and rename one. */
  private filterDetails(filter: Omit<SavedSearch, "name">): Array<[string, string]> {
    const named = (list: Array<[string, string, ...string[]]>, key: string | undefined) => list.find(([k]) => k === key)?.[1];
    const groups = filter.place.kind === "tasks" ? TASK_GROUPS : filter.place.kind === "attachments" ? ATTACHMENT_GROUPS : NOTE_GROUPS;
    const lines: Array<[string, string | undefined]> = [
      ["List", this.placeTitle(filter.place)],
      ["Search", filter.query],
      ["Tab", named(TASK_TABS, filter.taskFilter)],
      ["Showing", filter.chip ? CHIPS[filter.chip] : undefined],
      ["Grouped by", named(groups, filter.groupBy)],
      ["Sorted by", named(SORTS, filter.sort)],
    ];
    return lines.filter((line): line is [string, string] => !!line[1]);
  }

  /** The saved search last opened from the side menu, while its list is still the one shown. */
  private openedSearch: SavedSearch | null = null;

  /**
   * In a list's header, while its search field holds something not saved
   * yet. Saving asks for a name; the name of a search this list already has
   * replaces that search, which is how one is edited: open it, change what's
   * typed, save it again.
   */
  private saveSearchButton(actions: HTMLElement): void {
    const { showSavedSearches, savedSearches } = this.plugin.settings;
    const current = this.currentSearch();
    if (!showSavedSearches || !current) return;
    const here = (s: SavedSearch) => JSON.stringify(s.place) === JSON.stringify(current.place);
    const same = (s: SavedSearch) =>
      s.query.trim() === current.query &&
      s.taskFilter === current.taskFilter &&
      s.groupBy === current.groupBy &&
      s.chip === current.chip &&
      s.sort === current.sort;
    if (savedSearches.some((s) => here(s) && same(s))) return;
    const opened = this.openedSearch && savedSearches.includes(this.openedSearch) && here(this.openedSearch) ? this.openedSearch : null;
    const save = actions.createDiv({ cls: "ps-action", attr: { "aria-label": opened ? `Save as a filter (updates “${opened.name}”)` : "Save as a filter" } });
    setIcon(save, "bookmark-plus");
    save.addEventListener("click", () => {
      new NameModal(
        this.app,
        { title: "Save as a filter", cta: "Save", value: opened?.name ?? current.query, about: this.filterDetails(current) },
        (name) => {
          const kept: SavedSearch = { name, ...current };
          const list = this.plugin.settings.savedSearches;
          const at = list.findIndex((s) => here(s) && s.name === name);
          this.openedSearch = kept;
          void this.plugin.updateSettings({ savedSearches: at === -1 ? [...list, kept] : list.map((s, i) => (i === at ? kept : s)) });
        }
      ).open();
    });
  }

  /** What an opened saved search changed about its list (tab, grouping, chip, sort), as steps that put it back. */
  private savedSearchUndo: Array<() => void> = [];

  /** The saved search is cleared or its list left: the list is as it was before it was opened. */
  private endSavedSearch(): void {
    for (const undo of this.savedSearchUndo.splice(0)) undo();
  }

  /** Show the saved search's list with its query in the search field (on Tasks, on its tab). */
  private openSavedSearch(saved: SavedSearch): void {
    this.endSavedSearch();
    this.showPlace(saved.place);
    const view = this.plugin.viewState;
    // Set what the filter holds, and remember how to put it back: only if
    // it's still as the filter set it, so a change made since is kept.
    const set = <T>(get: () => T, put: (value: T) => void, value: T) => {
      const was = get();
      put(value);
      this.savedSearchUndo.push(() => {
        if (get() === value) put(was);
      });
    };
    if (saved.taskFilter) set(() => view.state.taskFilter, (v) => view.update({ taskFilter: v }), saved.taskFilter);
    const grouping = listGrouping(saved.place);
    if (grouping && saved.groupBy) set<string>(() => view.state[grouping.key], (v) => view.update({ [grouping.key]: v }), saved.groupBy);
    if (saved.chip && saved.place.kind === "boards") set(() => this.boardTypeFilter, (v) => (this.boardTypeFilter = v), saved.chip as BoardType | "all");
    else if (saved.chip) set(() => view.state.noteKindFilter, (v) => view.update({ noteKindFilter: v }), saved.chip as KindFilter);
    if (saved.sort) set(() => this.sort, (v) => (this.sort = v), saved.sort as SortKey);
    this.openedSearch = saved;
    this.filterInput.setValue(saved.query);
    this.search = saved.query;
    this.resetScroll();
    this.renderList();
  }

  private savedSearchRow(parent: HTMLElement, saved: SavedSearch): void {
    // A filter icon: an Obsidian search bookmark, which opens Obsidian's own search, has the magnifier.
    const row = this.navRow(parent, saved.name, "list-filter", 1, null, false);
    if (saved.name !== saved.query) row.setAttribute("aria-label", saved.query);
    // Which list it searches, where a bookmark shows its group.
    row.createSpan({ cls: "ps-nav-count ps-nav-group", text: this.placeTitle(saved.place) });
    row.addEventListener("click", () => this.openSavedSearch(saved));
    row.addEventListener("contextmenu", (evt) => {
      evt.preventDefault();
      const replace = (next: SavedSearch | null) => {
        const list = this.plugin.settings.savedSearches;
        if (this.openedSearch === saved) this.openedSearch = next;
        void this.plugin.updateSettings({ savedSearches: next ? list.map((s) => (s === saved ? next : s)) : list.filter((s) => s !== saved) });
      };
      const menu = new Menu();
      menu.addItem((item) =>
        item
          .setTitle("Rename…")
          .setIcon("pencil-line")
          .onClick(() =>
            new NameModal(
              this.app,
              { title: "Rename filter", cta: "Rename", value: saved.name, about: this.filterDetails(saved) },
              (name) => replace({ ...saved, name })
            ).open()
          )
      );
      menu.addItem((item) => item.setTitle("Remove filter").setIcon("bookmark-minus").onClick(() => replace(null)));
      menu.showAtMouseEvent(evt);
    });
  }

  /** The board a note embeds, if it resolves to a Kanban board with lists. */
  private embeddedBoard(note: NoteSummary): NoteSummary | null {
    if (!note.embeddedBoard) return null;
    const file = this.app.metadataCache.getFirstLinkpathDest(note.embeddedBoard, note.path);
    const board = file && this.plugin.index.get(file.path);
    return board && board.columns.length ? board : null;
  }

  /** Notes the Plainlist file lists as projects, with each one's badge text. */
  private plainlistProjects(): Map<string, string> {
    const out = new Map<string, string>();
    for (const list of this.plugin.index.all()) {
      for (const p of list.plainlist?.projects ?? []) {
        const file = this.app.metadataCache.getFirstLinkpathDest(p.link, list.path);
        if (file) out.set(file.path, p.done ? "Project · done" : p.area ? `Project · ${p.area}` : "Project");
      }
    }
    return out;
  }

  /** Plainlist's Today: open to-dos dated today or earlier, in its file and its open projects. */
  private plainlistToday(note: NoteSummary, today: string): number {
    const notes = [note];
    for (const p of note.plainlist?.projects ?? []) {
      const file = p.done ? null : this.app.metadataCache.getFirstLinkpathDest(p.link, note.path);
      const project = file && this.plugin.index.get(file.path);
      if (project) notes.push(project);
    }
    return notes.flatMap((n) => n.tasks).filter((t) => !isClosed(t) && t.due !== null && t.due <= today).length;
  }

  /** The Plainlist file's counts as tiles, like a board's lists: Inbox, Today, Projects, Areas. */
  private renderPlainlist(parent: HTMLElement, note: NoteSummary, today: number): void {
    const plainlist = note.plainlist!;
    // Plainlist's Inbox leaves out what's put off to "someday".
    const inbox = note.tasks.filter((t) => !isClosed(t) && !/[[(] *date:: *someday *[\])]/i.test(t.text)).length;
    const tiles = parent.createDiv("ps-card-board is-compact is-outline");
    const counts: [string, number][] = [
      ["Inbox", inbox],
      ["Today", today],
      ["Projects", plainlist.projects.filter((p) => !p.done).length],
      ["Areas", plainlist.areas.length],
    ];
    for (const [name, count] of counts) {
      const head = tiles.createDiv("ps-card-lane").createDiv("ps-card-lane-head");
      head.createDiv({ cls: "ps-card-lane-name", text: name });
      head.createDiv({ cls: "ps-card-lane-count", text: String(count) });
    }
  }

  /**
   * A board's lists as tiles: name and card count; past 4, a "+N" tile.
   * `compact`: one line per tile, for a board embedded in a note. A board's
   * own card also names its first cards under each list.
   */
  private renderMiniBoard(parent: HTMLElement, note: NoteSummary, compact = false): void {
    const MAX = 4;
    const board = parent.createDiv("ps-card-board");
    board.toggleClass("is-compact", compact);
    board.toggleClass("has-titles", !compact);
    const shown = note.columns.length > MAX ? MAX - 1 : MAX;
    note.columns.slice(0, shown).forEach((name, i) => {
      const total = note.laneCards[i] ?? 0;
      // The list's cards: not the subtasks under them.
      const cards = note.tasks.filter((t) => t.section === name && t.under === undefined);
      // min(): two lists with the same name share their checked cards.
      const done = Math.min(total, cards.filter(isClosed).length);
      const lane = board.createDiv({ cls: "ps-card-lane", attr: { title: done ? `${name}: ${done} of ${total} done` : name } });
      const colour = note.laneColours[i];
      if (colour) lane.dataset.colour = colour;
      const head = lane.createDiv("ps-card-lane-head");
      head.createDiv({ cls: "ps-card-lane-name", text: name });
      head.createDiv({ cls: "ps-card-lane-count", text: String(total) });
      if (!compact) {
        // Up to three cards by name; with more, two and how many are left.
        for (const card of cards.slice(0, cards.length > 3 ? 2 : 3)) {
          lane.createDiv({ cls: "ps-card-lane-card", text: cardTitle(card.text) }).toggleClass("is-done", isClosed(card));
        }
        if (cards.length > 3) lane.createDiv({ cls: "ps-card-lane-card is-more", text: `+${cards.length - 2} more` });
      }
      if (done) lane.createDiv("ps-card-lane-done").style.width = `${(done / total) * 100}%`;
    });
    const rest = note.columns.length - shown;
    if (rest > 0) {
      // The lists that don't fit: a narrow tile saying how many, naming them on hover.
      const names = note.columns.slice(shown).join(", ");
      board.createDiv({
        cls: "ps-card-lane is-more",
        text: `+${rest}`,
        attr: { title: `${rest} more list${rest === 1 ? "" : "s"}: ${names}`, "aria-label": `${rest} more list${rest === 1 ? "" : "s"}: ${names}` },
      });
    }
  }

  /** `project`: its badge when the Plainlist file lists it as a project; `today`: the Plainlist file's Today count. */
  private renderCard(note: NoteSummary, project: string | null = null, today: number | null = null): HTMLElement {
    const card = this.bodyEl.createDiv({ cls: "ps-card", attr: { "data-path": note.path } });
    card.toggleClass("is-active", this.activeFile()?.path === note.path);
    this.draggable(card, note.path);
    // Notes and boards take a tag; a canvas is JSON, with nowhere to put one.
    if (note.kind !== "canvas") {
      onTagDropped(this.app, card, () => note.tags, (tag) => {
        const file = this.app.vault.getAbstractFileByPath(note.path);
        if (file instanceof TFile) this.tagNote(file, tag);
      });
    }
    const text = card.createDiv("ps-card-text");

    const title = text.createDiv("ps-card-title");
    if (note.kind !== "note" || note.plainlist) {
      setIcon(title.createSpan("ps-card-kind"), note.plainlist ? "list-checks" : note.kind === "board" ? "kanban" : "layout-dashboard");
    }
    title.createSpan({ text: note.title });
    if (note.pinned) setIcon(title.createSpan("ps-card-pin"), "pin");
    if (note.columns.length) this.renderMiniBoard(text, note);
    else if (note.plainlist) this.renderPlainlist(text, note, today ?? 0);
    // A canvas: a map of it, in the space a board's lists take.
    else if (note.canvasMap) this.renderCanvasMap(text.createDiv("ps-card-canvas"), note.canvasMap);
    else if (note.snippet) text.createDiv({ cls: "ps-card-snippet", text: note.snippet });
    // An embedded board spans the card, under the text and the image; the
    // meta line follows it (CSS orders both after the image).
    const embedded = this.embeddedBoard(note);
    card.toggleClass("has-board", !!embedded);
    if (embedded) this.renderMiniBoard(card, embedded, true);

    // One line: date · task badge (or a board's/canvas's count) · tags,
    // with tags that don't fit folded into "+N" by fitTagRows().
    const meta = (embedded ? card : text).createDiv({ cls: "ps-card-meta", attr: { "data-fit": "pending" } });
    const time = this.sort === "created" ? note.ctime : note.mtime;
    meta.createSpan({ cls: "ps-card-date", text: cardDate(time) });
    let { closed, total } = taskProgress(note);
    if (embedded) {
      // The embedded board's cards are this note's tasks too.
      const board = taskProgress(embedded);
      closed += board.closed;
      total += board.total;
    }
    if (note.taskListBoard) {
      // Its cards are tasks from other notes, chosen by that plugin's rules:
      // name the kind of board rather than guess a count.
      const chip = meta.createSpan("ps-card-tasks ps-card-items");
      setIcon(chip.createSpan(), "list-checks");
      chip.createSpan({ text: "Task List Kanban" });
    } else if (note.kind === "canvas" || (note.kind === "board" && !note.columns.length)) {
      // Boards without lanes (their mini board shows the counts otherwise): card count (their checkboxes are cards, not progress);
      // canvases: how many boxes they hold.
      const label = note.kind === "board" ? "card" : "box";
      const chip = meta.createSpan("ps-card-tasks ps-card-items");
      setIcon(chip.createSpan(), note.kind === "board" ? "square-stack" : "shapes");
      chip.createSpan({ text: `${note.items} ${label}${note.items === 1 ? "" : label === "box" ? "es" : "s"}` });
    } else if (total && this.plugin.settings.tasks) {
      const chip = meta.createSpan("ps-card-tasks");
      setIcon(chip.createSpan(), "check-circle-2");
      chip.createSpan({ text: `${closed}/${total}` });
    }
    // What the Plainlist plugin makes of the note: its file, or one of its projects.
    const label = note.plainlist ? "Plainlist" : project;
    if (label) {
      const chip = meta.createSpan("ps-card-tasks ps-card-items");
      setIcon(chip.createSpan(), note.plainlist ? "list-checks" : "briefcase");
      chip.createSpan({ text: label });
    }
    for (const tag of note.tags) meta.createSpan({ cls: "ps-card-tag", text: tag });
    if (note.tags.length) meta.createSpan({ cls: "ps-card-more" });
    this.queueFitTags();

    const src = this.imageSrc(note);
    if (src) {
      card.createDiv("ps-card-thumb").createEl("img", { attr: { src, loading: "lazy", alt: "" } });
    }

    // Templates: the card opens the template; this button makes a note from
    // it, or a board from a Plainsight board. Only Markdown can seed a note;
    // a canvas "template" just opens.
    if (this.place.kind === "templates" && (note.kind === "note" || note.ownBoard)) {
      const board = note.ownBoard;
      card.addClass("is-template");
      const use = card.createDiv({ cls: "ps-card-use", attr: { "aria-label": board ? "New board from template" : "New note from template" } });
      setIcon(use.createSpan(), board ? "kanban" : "file-plus-2");
      use.createSpan({ text: board ? "New board" : "New note" });
      use.addEventListener("click", (evt) => {
        evt.stopPropagation();
        const file = this.app.vault.getAbstractFileByPath(note.path);
        if (file instanceof TFile) this.newFromTemplate(file, board);
      });
    }

    card.addEventListener("click", (evt) => {
      const file = this.app.vault.getAbstractFileByPath(note.path);
      if (file instanceof TFile) void openFile(this.app, file, Keymap.isModEvent(evt));
    });
    card.addEventListener("contextmenu", (evt) => this.cardMenu(evt, note));
    this.previewOnHover(card, note.path);
    return card;
  }

  /**
   * Page Preview opens above or below the card, over the list. Put it to the
   * right of the card instead, centred on it, so the list stays in view.
   * Returns false when it doesn't fit there, leaving Obsidian's placement.
   */
  private placeBeside(hoverEl: HTMLElement, target: HTMLElement): boolean {
    const win = target.ownerDocument.defaultView;
    if (!win) return false;
    const margin = 10;
    const card = target.getBoundingClientRect();
    const left = card.right + margin;
    if (left + hoverEl.offsetWidth > win.innerWidth - margin) return false;
    hoverEl.style.maxHeight = `${win.innerHeight - 2 * margin}px`;
    const height = hoverEl.offsetHeight;
    const centred = card.top + card.height / 2 - height / 2;
    const top = Math.max(margin, Math.min(centred, win.innerHeight - height - margin));
    hoverEl.style.left = `${left}px`;
    hoverEl.style.top = `${top}px`;
    hoverEl.style.right = "";
    hoverEl.style.bottom = "";
    return true;
  }

  /**
   * Obsidian's Page Preview for `path` when the mouse rests on `el`, scrolled
   * to (and highlighting) `line` when given. Whether Cmd/Ctrl must be held is
   * the user's choice in Page Preview's settings. Mouse only: a tap on a
   * touch screen fires pointer events too, and shouldn't pop up a preview.
   */
  private previewOnHover(el: HTMLElement, path: string, line?: number): void {
    // Page Preview reads everything after a "#" as a heading, with no way to
    // escape it: "C# basics.md" would preview "C". Better no preview.
    if (path.includes("#")) return;
    el.addEventListener("pointerenter", (evt) => {
      if (evt.pointerType !== "mouse" || !this.plugin.settings.hoverPreviews) return;
      this.app.workspace.trigger("hover-link", {
        event: evt,
        source: SIDEBAR_VIEW,
        hoverParent: this,
        targetEl: el,
        linktext: path,
        state: line === undefined ? undefined : { scroll: line },
      });
    });
  }

  private cardMenu(evt: MouseEvent, note: NoteSummary): void {
    const file = this.app.vault.getAbstractFileByPath(note.path);
    if (!(file instanceof TFile)) return;
    this.fileMenu(evt, file, (menu) => {
      // Pinning writes a frontmatter line: fine for notes and boards
      // (Markdown), never for a canvas, whose JSON it would corrupt.
      if (note.kind !== "canvas") {
        menu.addItem((item) =>
          item
            .setTitle(note.pinned ? "Unpin note" : "Pin note")
            .setIcon(note.pinned ? "pin-off" : "pin")
            .onClick(() => void togglePin(this.app, file))
        );
      }
      if (this.place.kind === "templates" && file.extension === "md") {
        menu.addItem((item) =>
          item
            .setTitle(note.ownBoard ? "New board from template" : "New note from template")
            .setIcon(note.ownBoard ? "kanban" : "file-plus-2")
            .onClick(() => this.newFromTemplate(file, note.ownBoard))
        );
      }
    });
  }

  /**
   * The right-click menu for a file or folder, modelled on File explorer's.
   * Obsidian's views add Rename, Delete, New note etc. themselves and only
   * then trigger "file-menu" for other plugins' items — triggering the event
   * alone yields none of them. So the core items are added here, using the
   * public APIs (renameFile via RenameModal; promptForDeletion, which shows
   * Obsidian's own confirmation and honours its trash setting), and the
   * event follows for plugin items (Move to…, Bookmark…, Merge…). The source
   * is File explorer's, as this sidebar stands in for it and some plugins
   * only add their folder items for that source.
   */
  private fileMenu(evt: MouseEvent, file: TAbstractFile, extra?: (menu: Menu) => void): void {
    evt.preventDefault();
    evt.stopPropagation();
    const menu = new Menu();
    if (file instanceof TFolder) {
      menu.addItem((i) =>
        i
          .setTitle("New note")
          .setIcon("file-plus-2")
          .onClick(() => void createNote(this.app, file.path))
      );
      menu.addItem((i) =>
        i
          .setTitle("New folder")
          .setIcon("folder-plus")
          .onClick(() => this.newNotebook(this.partition().isAttachmentFolder, file.path))
      );
    } else if (file instanceof TFile) {
      menu.addItem((i) =>
        i
          .setTitle("Open in new tab")
          .setIcon("file-plus")
          .onClick(() => void openFile(this.app, file, "tab"))
      );
      menu.addItem((i) =>
        i
          .setTitle("Open to the right")
          .setIcon("separator-vertical")
          .onClick(() => void openFile(this.app, file, "split"))
      );
    }
    if (extra) {
      menu.addSeparator();
      extra(menu);
    }
    menu.addSeparator();
    menu.addItem((i) =>
      i
        .setTitle("Rename…")
        .setIcon("pencil-line")
        .onClick(() => new RenameModal(this.app, file).open())
    );
    menu.addItem((i) =>
      i
        .setTitle("Delete")
        .setIcon("trash-2")
        .setWarning(true)
        .onClick(() => void this.app.fileManager.promptForDeletion(file))
    );
    menu.addSeparator();
    this.app.workspace.trigger("file-menu", menu, file, "file-explorer-context-menu", null);
    menu.showAtMouseEvent(evt);
  }

  /**
   * A canvas in miniature, across the card: its boxes where they are, in
   * their colours, with the lines between them, and what each says where it's
   * big enough to read. Like a picture that covers its frame: scaled evenly
   * until it fills it, centred, and cut off where it runs over. Drawn in screen
   * pixels, so text and lines keep their size.
   */
  private renderCanvasMap(parent: HTMLElement, map: CanvasMap): void {
    const FONT = 9;
    const PAD = 6;
    const H = 100; // .ps-card-canvas svg's height in styles.css
    const { nodes, edges } = map;
    const left = Math.min(...nodes.map((n) => n.x));
    const top = Math.min(...nodes.map((n) => n.y));
    const width = Math.max(1, Math.max(...nodes.map((n) => n.x + n.w)) - left);
    const height = Math.max(1, Math.max(...nodes.map((n) => n.y + n.h)) - top);
    // The width the card will give it, inside the frame's padding.
    const W = Math.max(120, (this.bodyEl.clientWidth || 340) - 64);
    const scale = Math.max((W - 2 * PAD) / width, (H - 2 * PAD) / height);
    const ox = (W - width * scale) / 2;
    const oy = (H - height * scale) / 2;
    const box = (n: CanvasMap["nodes"][number]) => ({ x: ox + (n.x - left) * scale, y: oy + (n.y - top) * scale, w: n.w * scale, h: n.h * scale });
    // Slices off what runs over, keeping the middle, if the card ends up another width.
    const svg = parent.createSvg("svg", { attr: { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: "xMidYMid slice", "aria-hidden": "true" } });
    for (const [from, to] of edges) {
      const [x1, y1, x2, y2] = edgeEnds(box(nodes[from]), box(nodes[to]));
      svg.createSvg("line", { cls: "ps-canvas-edge", attr: { x1, y1, x2, y2 } });
    }
    // Groups under the boxes in them.
    for (const n of [...nodes.filter((n) => n.group), ...nodes.filter((n) => !n.group)]) {
      const b = box(n);
      const rect = svg.createSvg("rect", { cls: n.group ? "ps-canvas-group" : "ps-canvas-box", attr: { x: b.x, y: b.y, width: b.w, height: b.h, rx: 3 } });
      // Canvas colours 1–6 are Obsidian's red … purple; others are hex.
      const named = ["red", "orange", "yellow", "green", "cyan", "purple"][Number(n.color) - 1];
      if (n.color) rect.style.setProperty("--ps-canvas-colour", named ? `var(--color-${named})` : n.color);
      if (!n.label) continue;
      // In the part of the box that's in view, as it's cut off at the frame.
      const x = Math.max(b.x, 0);
      const y = Math.max(b.y, 0);
      const w = Math.min(b.x + b.w, W) - x;
      const h = Math.min(b.y + b.h, H) - y;
      // About 4.8px a letter; a line every 11px. A group's label sits above it, as on the canvas.
      const perLine = Math.floor((w - 6) / 4.8);
      if (perLine < 3) continue;
      const lines = wrapLabel(n.label, perLine, n.group ? 1 : Math.floor((h - 4) / 11));
      lines.forEach((line, i) => {
        const at = n.group ? b.y - 3 : y + 3 + 11 * i + FONT * 0.85;
        svg.createSvg("text", { cls: "ps-canvas-label", attr: { x: x + (n.group ? 0 : 3), y: at, "font-size": FONT } }).textContent = line;
      });
    }
  }

  private imageSrc(note: NoteSummary): string | null {
    const target = note.thumbnail;
    if (!target) return null;
    if (/^https?:\/\//i.test(target)) return target;
    const file = this.app.metadataCache.getFirstLinkpathDest(target, note.path);
    return file ? this.app.vault.getResourcePath(file) : null;
  }

  private renderAttachments(): void {
    const part = this.partition();
    const { companions, boxes } = part;
    const files = attachmentsFor(this.attachmentFiles(), this.extractedTexts(part), this.search, this.sort);
    this.renderHeader("Attachments", files.length);
    if (!files.length) {
      this.bodyEl.createDiv({ cls: "ps-empty", text: this.search ? "No matches" : "No attachments" });
      return;
    }
    const items: ListItem[] = [];
    for (const group of groupAttachments(files, this.sort, this.plugin.viewState.state.attachmentGroupBy)) {
      if (group.label) items.push({ label: group.label });
      for (const file of group.notes) items.push({ file });
    }
    this.renderIncrementally(items.length, (i) => {
      const item = items[i];
      if ("label" in item) this.bodyEl.createDiv({ cls: "ps-group-label", text: item.label });
      else if ("file" in item)
        this.renderAttachmentCard(item.file, companions.get(item.file.path) ?? [], boxes.get(item.file.path) ?? []);
    });
  }

  private renderAttachmentCard(
    file: AttachmentFile,
    companions: NoteSummary[],
    boxes: Array<{ note: NoteSummary; box: OcrBox }>
  ): void {
    const card = this.bodyEl.createDiv({ cls: "ps-card", attr: { "data-path": file.path } });
    card.toggleClass("is-active", this.activeFile()?.path === file.path);
    const text = card.createDiv("ps-card-text");
    text.createDiv({ cls: "ps-card-title", text: file.name });
    // The extracted text is the best preview of what the file says.
    const snippet =
      companions.find((c) => c.snippet)?.snippet ??
      boxes.map((b) => extractSnippet(b.box.text)).find(Boolean);
    if (snippet) text.createDiv({ cls: "ps-card-snippet", text: snippet });
    const meta = text.createDiv("ps-card-meta");
    meta.createSpan({ cls: "ps-card-tag", text: file.extension.toUpperCase() });
    meta.createSpan({ text: formatSize(file.size) });
    meta.createSpan({ cls: "ps-card-date", text: cardDate(this.sort === "created" ? file.ctime : file.mtime) });
    const parent = file.folder.split("/").filter((p) => !/^attachments$/i.test(p)).pop();
    if (parent) meta.createSpan({ text: parent });

    const tfile = this.app.vault.getAbstractFileByPath(file.path);
    if (!(tfile instanceof TFile)) return;
    if (/^(png|jpe?g|gif|webp|svg|bmp|avif)$/.test(file.extension)) {
      card
        .createDiv("ps-card-thumb")
        .createEl("img", { attr: { src: this.app.vault.getResourcePath(tfile), loading: "lazy", alt: "" } });
    } else {
      setIcon(card.createDiv("ps-card-thumb ps-card-fileicon"), file.extension === "pdf" ? "file-text" : "file");
    }

    card.addEventListener("click", (evt) => void openFile(this.app, tfile, Keymap.isModEvent(evt)));
    this.draggable(card, tfile.path);
    this.previewOnHover(card, tfile.path);
    card.addEventListener("contextmenu", (evt) =>
      this.fileMenu(evt, tfile, (menu) => {
        // Notes that embed or link the file, opened where they mention it;
        // greyed out when no note does.
        const containing = this.containingNotes(tfile);
        if (!containing.length) {
          menu.addItem((item) => item.setTitle("Open containing note").setIcon("link").setDisabled(true));
        }
        for (const { file: note, line } of containing.slice(0, MAX_CONTAINING)) {
          menu.addItem((item) =>
            item
              .setTitle(containing.length > 1 ? `Open containing note: ${note.basename}` : "Open containing note")
              .setIcon("link")
              .onClick(() => void openFile(this.app, note, false, line))
          );
        }
        if (containing.length > MAX_CONTAINING) {
          const more = containing.length - MAX_CONTAINING;
          menu.addItem((item) => item.setTitle(`…and ${more} more note${more === 1 ? "" : "s"}`).setDisabled(true));
        }
        for (const companion of companions) {
          menu.addItem((item) =>
            item
              .setTitle(companions.length > 1 ? `Open extracted text: ${companion.title}` : "Open extracted text")
              .setIcon("text")
              .onClick(() => {
                const note = this.app.vault.getAbstractFileByPath(companion.path);
                if (note instanceof TFile) void openFile(this.app, note, false);
              })
          );
        }
        // The notes whose OCR Extractor box holds the file's text, opened at the box.
        for (const { note, box } of boxes) {
          menu.addItem((item) =>
            item
              .setTitle(boxes.length > 1 ? `Open extracted text: ${note.title}` : "Open extracted text")
              .setIcon("scan-text")
              .onClick(() => {
                const host = this.app.vault.getAbstractFileByPath(note.path);
                if (host instanceof TFile) void openFile(this.app, host, false, box.line);
              })
          );
        }
      })
    );
  }

  /**
   * Notes that embed or link `file`, by name, each with the line of its
   * first mention. Extracted-text notes don't count: they're the file's
   * text, reached through "Open extracted text".
   */
  private containingNotes(file: TFile): Array<{ file: TFile; line: number }> {
    const { metadataCache, vault } = this.app;
    const found: Array<{ file: TFile; line: number }> = [];
    for (const [source, targets] of Object.entries(metadataCache.resolvedLinks)) {
      if (!targets[file.path] || this.plugin.index.get(source)?.extracted) continue;
      const note = vault.getAbstractFileByPath(source);
      if (!(note instanceof TFile)) continue;
      const cache = metadataCache.getFileCache(note);
      const lines = [...(cache?.embeds ?? []), ...(cache?.links ?? [])]
        .filter((ref) => metadataCache.getFirstLinkpathDest(getLinkpath(ref.link), source)?.path === file.path)
        .map((ref) => ref.position.start.line);
      found.push({ file: note, line: lines.length ? Math.min(...lines) : 0 });
    }
    return found.sort((a, b) => compareNames(a.file.basename, b.file.basename));
  }

  private noteGroupMenu(evt: MouseEvent): void {
    const menu = new Menu();
    for (const [key, label, icon] of NOTE_GROUPS) {
      if (key === "embed" && this.place.kind !== "boards") continue;
      menu.addItem((item) =>
        item
          .setTitle(label)
          .setIcon(icon)
          .setChecked(this.plugin.viewState.state.noteGroupBy === key)
          .onClick(() => {
            this.plugin.viewState.update({ noteGroupBy: key });
            this.resetScroll();
            this.renderList();
          })
      );
    }
    menu.showAtMouseEvent(evt);
  }

  private attachmentGroupMenu(evt: MouseEvent): void {
    const menu = new Menu();
    for (const [key, label, icon] of ATTACHMENT_GROUPS) {
      menu.addItem((item) =>
        item
          .setTitle(label)
          .setIcon(icon)
          .setChecked(this.plugin.viewState.state.attachmentGroupBy === key)
          .onClick(() => {
            this.plugin.viewState.update({ attachmentGroupBy: key });
            this.resetScroll();
            this.renderList();
          })
      );
    }
    menu.showAtMouseEvent(evt);
  }

  private groupMenu(evt: MouseEvent): void {
    const menu = new Menu();
    for (const [key, label, icon] of TASK_GROUPS) {
      if (key === "board" && !this.plugin.settings.boards) continue;
      menu.addItem((item) =>
        item
          .setTitle(label)
          .setIcon(icon)
          .setChecked(this.plugin.viewState.state.taskGroupBy === key)
          .onClick(() => {
            this.plugin.viewState.update({ taskGroupBy: key });
            this.resetScroll();
            this.renderList();
          })
      );
    }
    menu.showAtMouseEvent(evt);
  }

  private filterTasksTo(path: string | null): void {
    this.taskNoteFilter = path;
    this.resetScroll();
    this.renderList();
  }

  /** "All notes ▾" (pick one) or "Note title ✕" (clear) beside the status tabs. */
  private noteFilterChip(rows: Parameters<typeof notesOfTaskRows>[0]): void {
    const chip = this.filtersEl.createDiv("ps-filter ps-filter-note");
    const current = this.taskNoteFilter && rows.find((r) => r.note.path === this.taskNoteFilter)?.note;
    if (current) {
      chip.addClass("is-active");
      chip.createSpan({ text: current.title });
      const clear = chip.createSpan({ cls: "ps-filter-clear", attr: { "aria-label": "All notes" } });
      setIcon(clear, "x");
      clear.addEventListener("click", (evt) => {
        evt.stopPropagation();
        this.filterTasksTo(null);
      });
    } else {
      chip.createSpan({ text: "All notes" });
      setIcon(chip.createSpan("ps-filter-caret"), "chevron-down");
    }
    chip.addEventListener("click", () => {
      const entries = notesOfTaskRows(rows);
      new PickerModal(
        this.app,
        "Show tasks from note…",
        entries,
        (e) => `${e.note.title} (${e.count})`,
        (e) => this.filterTasksTo(e.note.path)
      ).open();
    });
  }

  /**
   * Move the highlight to the task under the cursor (or clear it). One map
   * lookup; only the old and new rows change, and it scrolls only when the
   * highlighted row changed. A row in a batch not rendered yet is left
   * alone rather than forcing the whole list to render.
   */
  markActiveTask(): void {
    if (this.place.kind !== "tasks") return;
    const active = this.plugin.activeTask;
    const el = active ? this.taskRowEls.get(`${active.path}\u0000${active.line}`) ?? null : null;
    if (el === this.activeTaskEl) return;
    this.activeTaskEl?.removeClass("is-active");
    this.activeTaskEl = el;
    if (el) {
      el.addClass("is-active");
      el.scrollIntoView({ block: "nearest" });
    }
  }

  /**
   * Open a task's note with the caret on the task's first letter, not at
   * the start of the line before "- [ ]". Obsidian's line state puts it at
   * column 0, so the column is set once the note is open.
   */
  private openTask(path: string, line: number, evt: MouseEvent): Promise<void> {
    return this.openTaskIn(path, line, Keymap.isModEvent(evt));
  }

  /** Open a note with the caret on a task's text, not before its "- [ ]". */
  private async openTaskIn(path: string, line: number, mode: PaneType | boolean): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return;
    const leaf = await openFile(this.app, file, mode, line);
    const view = leaf.view;
    if (!(view instanceof MarkdownView)) return;
    const editor = view.editor;
    if (line >= editor.lineCount()) return;
    const ch = taskTextColumn(editor.getLine(line));
    editor.setCursor({ line, ch });
    editor.focus();
  }

  /**
   * The file open in the workspace. Clicking into a hover preview makes the
   * previewed note Obsidian's active file; that isn't the note that's open.
   */
  private activeFile(): TFile | null {
    const editor = this.app.workspace.activeEditor;
    if (editor && !(editor instanceof MarkdownView)) {
      const view = this.app.workspace.getMostRecentLeaf()?.view;
      return view instanceof FileView ? view.file : null;
    }
    return this.app.workspace.getActiveFile();
  }

  /** Cheap highlight update when a note is opened elsewhere. */
  private markActive(): void {
    const active = this.activeFile()?.path;
    this.bodyEl.querySelectorAll<HTMLElement>(".ps-card").forEach((el) => {
      el.toggleClass("is-active", el.dataset.path === active);
    });
  }

  // ---------- task rows ----------

  private renderTasks(): ListEntry[] | string {
    const today = localISODate();
    // Validated when loaded: anything unknown is already the default.
    const stored = this.plugin.viewState.state.taskGroupBy;
    // Grouped by board when boards were turned off: fall back to the default.
    const grouping: TaskGrouping = stored === "board" && !this.plugin.settings.boards ? "due" : stored;
    const all = taskRows(
      this.partition().notes,
      this.plugin.viewState.state.taskFilter,
      today,
      templateOptions(this.app).folder,
      // Grouping by board is an explicit ask for board cards.
      this.plugin.settings.boardCardsInTasks || grouping === "board"
    );
    // A note filter for a note that no longer has matching tasks would show
    // an empty list with no visible cause; drop it.
    if (this.taskNoteFilter && !all.some((r) => r.note.path === this.taskNoteFilter)) {
      this.taskNoteFilter = null;
    }
    const rows = filterTaskRows(all, this.search, this.taskNoteFilter);
    // Count what's shown: board grouping drops tasks from ordinary notes.
    const groups = groupTaskRows(rows, grouping, today);
    this.renderHeader("Tasks", groups.reduce((n, g) => n + g.rows.length, 0));

    const filters = TASK_TABS;
    // Each tab counts what it would show under the current search and note
    // filter (the note filter only narrows if that note has tasks there).
    const notes = this.partition().notes;
    const templates = templateOptions(this.app).folder;
    const withBoards = this.plugin.settings.boardCardsInTasks || grouping === "board";
    const countFor = (filter: TaskFilter): number => {
      const rowsFor = taskRows(notes, filter, today, templates, withBoards);
      const note = this.taskNoteFilter && rowsFor.some((r) => r.note.path === this.taskNoteFilter) ? this.taskNoteFilter : null;
      const visible = filterTaskRows(rowsFor, this.search, note);
      return grouping === "board" ? visible.filter((r) => holdsCards(r.note)).length : visible.length;
    };
    for (const [key, label] of filters) {
      const tab = this.filtersEl.createDiv({ cls: "ps-filter" });
      tab.createSpan({ text: label });
      tab.createSpan({ cls: "ps-filter-count", text: String(countFor(key)) });
      tab.toggleClass("is-active", this.plugin.viewState.state.taskFilter === key);
      tab.addEventListener("click", () => {
        this.plugin.viewState.update({ taskFilter: key });
        this.resetScroll();
        this.renderList();
      });
    }

    this.noteFilterChip(all);

    if (!groups.length) {
      // Board grouping drops tasks from ordinary notes; say so rather than
      // leave an empty list with no visible cause.
      return this.plugin.index.loading
        ? "Loading tasks…"
        : this.search
        ? "No matches"
        : grouping === "board" && rows.length
          ? "These tasks aren't on a board. Change Group by to see them."
          : grouping === "board"
            ? "No board cards"
            : "No tasks";
    }
    const entries: ListEntry[] = [];
    for (const group of groups) {
      if (group.label) entries.push(this.labelEntry(group.label, `${group.label} · ${group.rows.length}`));
      for (const row of group.rows) {
        // Task objects are new whenever their note changes, so compare what
        // the row shows: the task line's facts and the note's title.
        entries.push({
          key: `task:${row.note.path}\u0000${row.task.line}`,
          data: [JSON.stringify(row.task), row.note.title, today],
          draw: () => this.renderTaskRow(row, today),
          el: null,
        });
      }
    }
    return entries;
  }

  /** A task row's badges change its line in the note; the index update redraws the row. */
  private taskEdits(path: string, task: TaskItem): BadgeEdits {
    const inTasks = tasksEditLine(this.app);
    return {
      app: this.app,
      change: (edit) => void editTaskLine(this.app, path, task, (line) => withTaskText(line, edit)),
      status: task.status,
      setStatus: (status) => void editTaskLine(this.app, path, task, (line) => withTaskStatus(line, status)),
      inTasks: inTasks ? () => void editTaskLine(this.app, path, task, inTasks) : undefined,
    };
  }

  private renderTaskRow(item: TaskRow, today: string): HTMLElement {
    const { note, task } = item;
    const row = this.bodyEl.createDiv("ps-task");
    this.draggableTask(row, note, task, today);
    const key = `${note.path}\u0000${task.line}`;
    this.taskRowEls.set(key, row);
    const active = this.plugin.activeTask;
    if (active && active.path === note.path && active.line === task.line) {
      row.addClass("is-active");
      this.activeTaskEl = row;
    }
    const box = row.createEl("input", { type: "checkbox", cls: "task-list-item-checkbox" });
    box.checked = isClosed(task);
    box.addEventListener("click", (evt) => evt.stopPropagation());
    box.addEventListener("change", async () => {
      // On success the index update re-renders the row. When nothing was
      // written (stale line, or Tasks declined), put the box back.
      const written = await toggleTask(this.app, note.path, task, this.plugin.settings.noteDoneTasks === "bottom" && !holdsCards(note));
      if (!written) box.checked = isClosed(task);
    });

    const details = taskDetails(task.text);
    onTagDropped(this.app, row, () => details.tags, (tag) => this.taskEdits(note.path, task).change((text) => addTaskTag(text, tag)));
    const closed = isClosed(task);
    const body = row.createDiv("ps-task-body");
    body.createDiv({ cls: "ps-task-text", text: details.description || task.text });
    const meta = body.createDiv("ps-task-meta");
    const noteLink = meta.createSpan({
      cls: "ps-task-note",
      text: note.title,
      attr: { "aria-label": `Show only tasks in ${note.title}` },
    });
    noteLink.addEventListener("click", (evt) => {
      evt.stopPropagation();
      this.filterTasksTo(note.path);
    });
    // A subtask says what it's under.
    if (task.under) {
      const under = meta.createSpan({ cls: "ps-task-under", attr: { "aria-label": `Subtask of ${cardTitle(task.under)}` } });
      setIcon(under.createSpan(), "corner-down-right");
      under.createSpan({ text: cardTitle(task.under) });
    }
    taskBadges(meta, details, closed, today, { due: task.due, done: task.done }, this.taskEdits(note.path, task));

    row.addEventListener("click", (evt) => void this.openTask(note.path, task.line, evt));
    this.previewOnHover(row, note.path, task.line);
    return row;
  }
}
