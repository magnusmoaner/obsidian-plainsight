import { describe, expect, test } from "vitest";
import {
  addCard,
  addLane,
  appendEmbed,
  cardDisplay,
  CardRef,
  deleteCard,
  deleteLane,
  editCard,
  embedBlock,
  embedTarget,
  embedView,
  readView,
  viewWord,
  setEmbedView,
  insertCard,
  LaneRef,
  moveCard,
  moveLane,
  NEW_BOARD,
  parseBoard,
  renameLane,
  replaceBlock,
  retargetEmbeds,
  setCardStatus,
  setLaneCollapsed,
  setLaneColour,
  noDateSettings,
  setNoDate,
  setLaneStatus,
  settleDoneCard,
  StaleBoardError,
  cardParts,
  toggleCard,
  toggleSubtask,
} from "../../boards/board";

/** A board with three empty lists and no settings block. */
const PLAIN = [
  "---",
  "plainsight-plugin: board",
  "---",
  "",
  "## To do",
  "",
  "",
  "",
  "## Doing",
  "",
  "",
  "",
  "## Done",
  "",
  "**Complete**",
  "",
  "",
  "",
].join("\n");

const SETTINGS = ["%% kanban:settings", "```", '{"kanban-plugin":"board"}', "```", "%%"];

const BOARD = [
  "---",
  "",
  "kanban-plugin: board",
  "",
  "---",
  "",
  "## To do (3)",
  "",
  "- [ ] Buy paint @{2026-01-31}",
  "- [/] Fix the gate",
  "    second line",
  "",
  "",
  "## Done",
  "",
  "**Complete**",
  "- [x] Pick colours",
  "",
  "",
  "",
  "***",
  "",
  "## Archive",
  "",
  "- [x] Old card",
  "",
  ...SETTINGS,
].join("\n");

function cardRef(text: string, lane: number, card: number): CardRef {
  const c = parseBoard(text).lanes[lane].cards[card];
  return { lane, card, raw: text.split("\n")[c.line] };
}

function laneRef(text: string, lane: number): LaneRef {
  return { lane, raw: text.split("\n")[parseBoard(text).lanes[lane].line] };
}

/** Lists and card texts, for compact assertions. */
function shape(text: string): string[][] {
  return parseBoard(text).lanes.map((l) => [l.title, ...l.cards.map((c) => `[${c.check}] ${c.text}`)]);
}

describe("parseBoard", () => {
  test("reads lists, WIP limits, the complete marker and multi-line cards", () => {
    const board = parseBoard(BOARD);
    expect(board.lanes.map((l) => [l.title, l.limit, l.marker !== null])).toEqual([
      ["To do", "3", false],
      ["Done", "", true],
    ]);
    expect(board.lanes[0].cards[1]).toMatchObject({ check: "/", text: "Fix the gate\nsecond line" });
  });

  test("the archive and settings block are not part of the board", () => {
    expect(shape(BOARD)).toEqual([
      ["To do", "[ ] Buy paint @{2026-01-31}", "[/] Fix the gate\nsecond line"],
      ["Done", "[x] Pick colours"],
    ]);
  });

  test("a plain board with three empty lists reads as such", () => {
    expect(shape(PLAIN)).toEqual([["To do"], ["Doing"], ["Done"]]);
    expect(parseBoard(PLAIN).lanes[2].marker).not.toBeNull();
  });

  test("a new board has Inbox, Doing, Done and Abandoned, coloured, each giving its cards a status", () => {
    const lanes = parseBoard(NEW_BOARD).lanes;
    expect(lanes.map((l) => [l.title, l.colour, l.status, l.cards.length])).toEqual([
      ["Inbox", null, null, 0],
      ["Doing", "blue", "/", 0],
      ["Done", "green", "x", 0],
      ["Abandoned", "purple", "-", 0],
    ]);
    expect(NEW_BOARD).not.toContain("**Complete**");
  });

  test("a new board takes cards and lists like any other, keeping its colours", () => {
    const card = addCard(NEW_BOARD, laneRef(NEW_BOARD, 0), "Buy paint");
    expect(card).toContain("## Inbox\n\n- [ ] Buy paint\n");
    expect(shape(addCard(NEW_BOARD, laneRef(NEW_BOARD, 2), "Old job"))[2]).toEqual(["Done", "[x] Old job"]);
    const more = addLane(card, "Later");
    expect(parseBoard(more).lanes.map((l) => `${l.title}:${l.colour}`)).toEqual(["Inbox:null", "Doing:blue", "Done:green", "Abandoned:purple", "Later:null"]);
  });
});

describe("card edits", () => {
  test("toggle flips open and done, and any other status to open", () => {
    expect(shape(toggleCard(BOARD, cardRef(BOARD, 0, 0)))[0][1]).toBe("[x] Buy paint @{2026-01-31}");
    expect(shape(toggleCard(BOARD, cardRef(BOARD, 0, 1)))[0][2]).toMatch(/^\[ \] Fix the gate/);
    expect(shape(toggleCard(BOARD, cardRef(BOARD, 1, 0)))[1][1]).toBe("[ ] Pick colours");
  });

  test("the lines under a card are its subtasks and its text", () => {
    expect(cardParts(["a note", "- [ ] Buy paint", "    - [x] Pick colours", "    about the paint", "- plain", "    - [/] Deep", "last"])).toEqual({
      subtasks: [
        { depth: 0, status: " ", text: "Buy paint" },
        { depth: 1, status: "x", text: "Pick colours" },
        { depth: 0, status: "/", text: "Deep" },
      ],
      text: ["a note", "- plain", "last"],
    });
  });

  test("a subtask is ticked by its place among the task lines under the card", () => {
    const text = ["## To do", "", "- [ ] Paint the shed", "    a note", "    - [ ] Buy paint", "        - [x] Pick colours", "- [ ] Next", ""].join("\n");
    const ref = cardRef(text, 0, 0);
    expect(toggleSubtask(text, ref, 0).split("\n")[4]).toBe("    - [x] Buy paint");
    expect(toggleSubtask(text, ref, 1).split("\n")[5]).toBe("        - [ ] Pick colours");
    expect(toggleSubtask(text, ref, 1, (l) => l.replace("[x]", "[ ]") + " via").split("\n")[5]).toBe("        - [ ] Pick colours via");
    expect(() => toggleSubtask(text, ref, 2)).toThrow();
  });

  test("edit replaces all of a multi-line card and keeps its status", () => {
    const out = editCard(BOARD, cardRef(BOARD, 0, 1), "Fix the fence\nby Friday");
    expect(out).toContain("- [/] Fix the fence\n    by Friday\n\n");
    expect(shape(out)[0]).toHaveLength(3);
  });

  test("add goes to the bottom of the list; a complete list checks it", () => {
    expect(shape(addCard(BOARD, laneRef(BOARD, 0), "New"))[0][3]).toBe("[ ] New");
    expect(shape(addCard(BOARD, laneRef(BOARD, 1), "New"))[1][2]).toBe("[x] New");
  });

  test("add to an empty list leaves Kanban's blank line under the heading", () => {
    const out = addCard(PLAIN, laneRef(PLAIN, 1), "First");
    expect(out).toContain("## Doing\n\n- [ ] First\n");
    expect(addCard(PLAIN, laneRef(PLAIN, 2), "Done one")).toContain("**Complete**\n- [x] Done one\n");
  });

  test("delete removes every line of the card", () => {
    expect(shape(deleteCard(BOARD, cardRef(BOARD, 0, 1)))[0]).toEqual(["To do", "[ ] Buy paint @{2026-01-31}"]);
  });

  test("move within a list, both directions", () => {
    expect(shape(moveCard(BOARD, cardRef(BOARD, 0, 0), laneRef(BOARD, 0), 2))[0].map((c) => c.slice(0, 12))).toEqual([
      "To do",
      "[/] Fix the ",
      "[ ] Buy pain",
    ]);
    expect(shape(moveCard(BOARD, cardRef(BOARD, 0, 1), laneRef(BOARD, 0), 0))[0][1]).toMatch(/^\[\/\] Fix the gate/);
  });

  test("dropping a card where it is changes nothing", () => {
    expect(moveCard(BOARD, cardRef(BOARD, 0, 0), laneRef(BOARD, 0), 1)).toBe(BOARD);
  });

  test("moving into a complete list checks the card; moving out unchecks it", () => {
    const into = moveCard(BOARD, cardRef(BOARD, 0, 0), laneRef(BOARD, 1), 1);
    expect(shape(into)).toEqual([
      ["To do", "[/] Fix the gate\nsecond line"],
      ["Done", "[x] Pick colours", "[x] Buy paint @{2026-01-31}"],
    ]);
    const out = moveCard(BOARD, cardRef(BOARD, 1, 0), laneRef(BOARD, 0), 0);
    expect(shape(out)[0][1]).toBe("[ ] Pick colours");
  });

  test("an edit on a card that changed since the board was drawn is refused", () => {
    const ref = cardRef(BOARD, 0, 0);
    const changed = BOARD.replace("Buy paint", "Buy brushes");
    expect(() => toggleCard(changed, ref)).toThrow(StaleBoardError);
  });

  test("the archive and settings block survive every edit", () => {
    const tail = BOARD.slice(BOARD.indexOf("***"));
    const out = moveLane(deleteCard(addCard(BOARD, laneRef(BOARD, 1), "x"), cardRef(BOARD, 0, 0)), laneRef(BOARD, 1), 0);
    expect(out.endsWith(tail)).toBe(true);
  });
});

describe("list edits", () => {
  test("add goes after the last list, before the archive", () => {
    const out = addLane(BOARD, "Later");
    expect(shape(out).map((l) => l[0])).toEqual(["To do", "Done", "Later"]);
    expect(out).toContain("## Later\n\n\n\n***");
  });

  test("rename keeps the WIP limit", () => {
    expect(renameLane(BOARD, laneRef(BOARD, 0), "Next")).toContain("## Next (3)\n");
  });

  test("delete removes the list and its cards", () => {
    expect(shape(deleteLane(BOARD, laneRef(BOARD, 0)))).toEqual([["Done", "[x] Pick colours"]]);
  });

  test("move reorders lists, both directions", () => {
    const titles = (t: string) => shape(t).map((l) => l[0]);
    expect(titles(moveLane(PLAIN, laneRef(PLAIN, 0), 3))).toEqual(["Doing", "Done", "To do"]);
    expect(titles(moveLane(PLAIN, laneRef(PLAIN, 2), 0))).toEqual(["Done", "To do", "Doing"]);
    const moved = moveLane(BOARD, laneRef(BOARD, 1), 0);
    expect(shape(moved)[0]).toEqual(["Done", "[x] Pick colours"]);
    expect(parseBoard(moved).lanes[0].marker).not.toBeNull();
  });
});

describe("cardDisplay", () => {
  test("takes out the date, time and block id", () => {
    expect(cardDisplay("Call **Ann** @{2026-01-31} @@{14:00} ^ab12")).toEqual({
      body: "Call **Ann**",
      date: "2026-01-31",
      time: "14:00",
    });
  });

  test("reads a date linked to a daily note", () => {
    expect(cardDisplay("Pay rent @[[2026-02-01]]")).toMatchObject({ body: "Pay rent", date: "2026-02-01" });
  });
});

describe("statuses", () => {
  test("a card can be set to any status", () => {
    expect(shape(setCardStatus(BOARD, cardRef(BOARD, 0, 0), "/"))[0][1]).toBe("[/] Buy paint @{2026-01-31}");
    expect(shape(setCardStatus(BOARD, cardRef(BOARD, 0, 1), "-"))[0][2]).toMatch(/^\[-\] Fix the gate/);
  });

  test("a list's done status is Kanban's Complete line; other statuses go in the settings block", () => {
    // A Plainsight board keeps done in the key; a Kanban board as its "**Complete**" line.
    const done = setLaneStatus(PLAIN, laneRef(PLAIN, 0), "x");
    expect(done).toContain('"plainsight-list-status":{"To do":"x"}');
    expect(done.match(/\*\*Complete\*\*/g)).toHaveLength(1);
    expect(parseBoard(done).lanes[0].status).toBe("x");
    const kanbanDone = setLaneStatus(BOARD, laneRef(BOARD, 0), "x");
    expect(kanbanDone).toContain("## To do (3)\n\n**Complete**\n");
    expect(kanbanDone).not.toContain("plainsight-list-status");
    const doing = setLaneStatus(BOARD, laneRef(BOARD, 0), "/");
    expect(doing).toContain('{"kanban-plugin":"board","plainsight-list-status":{"To do":"/"}}');
    expect(parseBoard(doing).lanes.map((l) => l.status)).toEqual(["/", "x"]);
  });

  test("a board without a settings block gets one when a list needs it", () => {
    const out = setLaneStatus(PLAIN, laneRef(PLAIN, 1), "-");
    expect(out.endsWith('%% kanban:settings\n```\n{"kanban-plugin":"board","plainsight-list-status":{"Doing":"-"}}\n```\n%%')).toBe(true);
    expect(parseBoard(out).lanes.map((l) => l.status)).toEqual([null, "-", "x"]);
  });

  test("a Plainsight board's old Complete line goes when its list's status changes", () => {
    const doing = setLaneStatus(PLAIN, laneRef(PLAIN, 2), "/");
    expect(doing).not.toContain("**Complete**");
    expect(parseBoard(doing).lanes[2].status).toBe("/");
  });

  test("clearing a status removes the Complete line and the stored entry", () => {
    const plain = setLaneStatus(BOARD, laneRef(BOARD, 1), null);
    expect(plain).not.toContain("**Complete**");
    const doing = setLaneStatus(BOARD, laneRef(BOARD, 0), "/");
    expect(setLaneStatus(doing, laneRef(doing, 0), null)).toContain('{"kanban-plugin":"board"}');
  });

  test("a list's status follows a rename and goes with a delete", () => {
    const doing = setLaneStatus(BOARD, laneRef(BOARD, 0), "/");
    expect(parseBoard(renameLane(doing, laneRef(doing, 0), "Now")).lanes[0]).toMatchObject({ title: "Now", status: "/" });
    expect(deleteLane(doing, laneRef(doing, 0))).toContain('{"kanban-plugin":"board"}');
  });

  test("cards take the status of the list they land in, and lose it when they leave", () => {
    const doing = setLaneStatus(PLAIN, laneRef(PLAIN, 1), "/");
    const added = addCard(doing, laneRef(doing, 1), "Paint the shed");
    expect(shape(added)[1][1]).toBe("[/] Paint the shed");
    const back = moveCard(added, cardRef(added, 1, 0), laneRef(added, 0), 0);
    expect(shape(back)[0][1]).toBe("[ ] Paint the shed");
    const plain = addCard(doing, laneRef(doing, 0), "Sand the door");
    const moved = moveCard(plain, cardRef(plain, 0, 0), laneRef(plain, 1), 0);
    expect(shape(moved)[1][1]).toBe("[/] Sand the door");
  });

  test("an unreadable settings block is left alone", () => {
    const broken = BOARD.replace('{"kanban-plugin":"board"}', "{oops");
    expect(setLaneStatus(broken, laneRef(broken, 0), "/")).toBe(broken);
  });
});

describe("embed blocks", () => {
  test("a block names its board by link or path", () => {
    expect(embedTarget("title: Plan\nboard: [[Garden/Plan board|Plan]]")).toBe("Garden/Plan board");
    expect(embedTarget("board: Garden/Plan board.md")).toBe("Garden/Plan board.md");
    expect(embedTarget("lanes: Todo")).toBeNull();
    expect(embedTarget(embedBlock("Plan board").split("\n")[1])).toBe("Plan board");
  });

  test("an embed block's view, and the board's own", () => {
    // No line: the embed shows the board as the board itself is set to.
    expect(embedView("board: [[Plan]]")).toBeUndefined();
    expect(embedView("board: [[Plan]]\nview: board")).toEqual({ mode: "board", zoom: null });
    expect(embedView("board: [[Plan]]\nview: timeline")).toEqual({ mode: "timeline", zoom: null });
    expect(embedView("board: [[Plan]]\nview: Weeks")).toEqual({ mode: "timeline", zoom: "week" });
    expect(embedView("view: days\nboard: [[Plan]]")).toEqual({ mode: "timeline", zoom: "day" });
    expect(embedView("view: months")).toEqual({ mode: "timeline", zoom: "month" });
    expect(embedView("view: years")).toEqual({ mode: "timeline", zoom: "year" });
    expect(embedView("view: decades")).toBeUndefined();
    // The board's property, as its properties are read.
    expect(readView("years")).toEqual({ mode: "timeline", zoom: "year" });
    expect(readView(undefined)).toBeUndefined();
    expect(readView(3)).toBeUndefined();
    for (const word of ["board", "timeline", "days", "weeks", "months", "years"] as const) expect(viewWord(readView(word)!)).toBe(word);
  });

  test("the view picked on an embed is written into its block", () => {
    expect(setEmbedView("board: [[Plan]]\n", "weeks")).toBe("board: [[Plan]]\nview: weeks\n");
    expect(setEmbedView("board: [[Plan]]", "days")).toBe("board: [[Plan]]\nview: days");
    // An existing view line is changed where it is.
    expect(setEmbedView("view: timeline\nboard: [[Plan]]\n", "months")).toBe("view: months\nboard: [[Plan]]\n");
    expect(setEmbedView("board: [[Plan]]\nview: years\n", "timeline")).toBe("board: [[Plan]]\nview: timeline\n");
    // Board is written too: it overrides the board's own view.
    expect(setEmbedView("board: [[Plan]]\nview: Weeks\n", "board")).toBe("board: [[Plan]]\nview: board\n");
  });

  test("a board is embedded at the end of a note, after a blank line", () => {
    expect(appendEmbed("Plans for the shed.\n\n\n", "Shed board")).toBe("Plans for the shed.\n\n```plainsight-board\nboard: [[Shed board]]\n```\n");
    expect(appendEmbed("---\ntags: [home]\n---\nText", "Shed board")).toBe("---\ntags: [home]\n---\nText\n\n```plainsight-board\nboard: [[Shed board]]\n```\n");
    expect(appendEmbed("", "Shed board")).toBe("```plainsight-board\nboard: [[Shed board]]\n```\n");
    expect(embedTarget(appendEmbed("Text", "Folder/Shed board"))).toBe("Folder/Shed board");
  });

  test("a renamed board is retargeted in the blocks that named it, and nowhere else", () => {
    const note = ["See [[Plan board]].", "", "```plainsight-board", "board: [[Plan board]]", "```", "", "```kanban-embed", "board: [[Garden/Plan board|Plan]]", "```", "", "```plainsight-board", "board: [[Other board]]", "```"].join("\n");
    const out = retargetEmbeds(note, "Garden/Plan board.md", "Garden/Beds");
    expect(out).toContain("See [[Plan board]].");
    expect(out).toContain("```plainsight-board\nboard: [[Garden/Beds]]\n```");
    expect(out).toContain("board: [[Garden/Beds|Plan]]");
    expect(out).toContain("board: [[Other board]]");
  });
});

describe("minimized lists", () => {
  const collapsed = (t: string) => parseBoard(t).lanes.map((l) => `${l.title}:${l.collapsed}`);

  test("a list is minimized through the Kanban plugin's own setting", () => {
    const out = setLaneCollapsed(BOARD, laneRef(BOARD, 1), true);
    expect(out).toContain('{"kanban-plugin":"board","list-collapse":[false,true]}');
    expect(collapsed(out)).toEqual(["To do:false", "Done:true"]);
    expect(collapsed(setLaneCollapsed(out, laneRef(out, 1), false))).toEqual(["To do:false", "Done:false"]);
  });

  test("a minimized list stays minimized when lists move or go", () => {
    const one = setLaneCollapsed(PLAIN, laneRef(PLAIN, 0), true);
    expect(collapsed(moveLane(one, laneRef(one, 0), 3))).toEqual(["Doing:false", "Done:false", "To do:true"]);
    expect(collapsed(moveLane(one, laneRef(one, 2), 0))).toEqual(["Done:false", "To do:true", "Doing:false"]);
    expect(collapsed(deleteLane(one, laneRef(one, 1)))).toEqual(["To do:true", "Done:false"]);
    expect(collapsed(deleteLane(one, laneRef(one, 0)))).toEqual(["Doing:false", "Done:false"]);
  });

  test("moving or deleting lists on a board with none minimized stores nothing", () => {
    expect(moveLane(PLAIN, laneRef(PLAIN, 0), 3)).not.toContain("kanban:settings");
    expect(deleteLane(BOARD, laneRef(BOARD, 0))).toContain('{"kanban-plugin":"board"}');
  });
});

describe("through the Tasks plugin", () => {
  // Stands in for the Tasks plugin: a done date on completing, and a
  // repeating task's next round as a line above it.
  const tasks = (line: string): string => {
    if (/\[[xX]\]/.test(line)) return line.replace(/\[[xX]\]/, "[ ]").replace(/ ✅ \S+$/, "");
    const done = line.replace(/\[.\]/, "[x]") + " ✅ 2026-01-02";
    return line.includes("🔁") ? `${line}\n${done}` : done;
  };

  test("ticking a card gives it a done date; unticking takes it away", () => {
    const done = toggleCard(BOARD, cardRef(BOARD, 0, 0), tasks);
    expect(shape(done)[0][1]).toBe("[x] Buy paint @{2026-01-31} ✅ 2026-01-02");
    expect(toggleCard(done, cardRef(done, 0, 0), tasks)).toBe(BOARD);
  });

  test("a multi-line card keeps its other lines", () => {
    expect(toggleCard(BOARD, cardRef(BOARD, 0, 1), tasks)).toContain("- [x] Fix the gate ✅ 2026-01-02\n    second line\n");
  });

  test("a repeating card leaves its next round behind", () => {
    const board = addCard(PLAIN, laneRef(PLAIN, 0), "Water plants 🔁 every week");
    expect(shape(toggleCard(board, cardRef(board, 0, 0), tasks))[0]).toEqual([
      "To do",
      "[ ] Water plants 🔁 every week",
      "[x] Water plants 🔁 every week ✅ 2026-01-02",
    ]);
  });

  test("marking as done from the menu, and dropping on a done list, date the card too", () => {
    expect(shape(setCardStatus(BOARD, cardRef(BOARD, 0, 0), "x", tasks))[0][1]).toMatch(/✅ 2026-01-02$/);
    expect(shape(setCardStatus(BOARD, cardRef(BOARD, 0, 0), "/", tasks))[0][1]).toBe("[/] Buy paint @{2026-01-31}");
    const moved = moveCard(BOARD, cardRef(BOARD, 0, 0), laneRef(BOARD, 1), 1, tasks);
    expect(shape(moved)[1][2]).toBe("[x] Buy paint @{2026-01-31} ✅ 2026-01-02");
    const back = moveCard(moved, cardRef(moved, 1, 1), laneRef(moved, 0), 0, tasks);
    expect(shape(back)[0][1]).toBe("[ ] Buy paint @{2026-01-31}");
  });

  test("without the Tasks plugin a card is just ticked", () => {
    expect(shape(toggleCard(BOARD, cardRef(BOARD, 0, 0), () => null))[0][1]).toBe("[x] Buy paint @{2026-01-31}");
  });
});

describe("the timeline's No date list", () => {
  test("is minimized in the settings block, and opened again", () => {
    const small = setNoDate(BOARD, "minimized", true);
    expect(small).toContain('"plainsight-no-date-minimized":true');
    expect(noDateSettings(small).minimized).toBe(true);
    expect(noDateSettings(BOARD)).toEqual({ minimized: false, minimizeEmpty: null });
    expect(setNoDate(small, "minimized", null)).toBe(BOARD);
  });

  test("a board can minimize it when empty, or not, whatever the setting says", () => {
    const on = setNoDate(BOARD, "minimizeEmpty", true);
    expect(noDateSettings(on).minimizeEmpty).toBe(true);
    const off = setNoDate(on, "minimizeEmpty", false);
    expect(off).toContain('"plainsight-no-date-minimize-empty":false');
    expect(noDateSettings(off).minimizeEmpty).toBe(false);
    // null: back to the setting.
    expect(setNoDate(off, "minimizeEmpty", null)).toBe(BOARD);
  });
});

describe("list colours", () => {
  const colours = (t: string) => parseBoard(t).lanes.map((l) => `${l.title}:${l.colour}`);

  test("a list's colour is kept by its name in the settings block, and can be taken away", () => {
    const blue = setLaneColour(BOARD, laneRef(BOARD, 0), "blue");
    expect(blue).toContain('{"kanban-plugin":"board","plainsight-list-colour":{"To do":"blue"}}');
    expect(colours(blue)).toEqual(["To do:blue", "Done:null"]);
    expect(setLaneColour(blue, laneRef(blue, 0), null)).toBe(BOARD);
  });

  test("a board without a settings block gets one for its first colour", () => {
    const out = setLaneColour(PLAIN, laneRef(PLAIN, 1), "green");
    expect(colours(out)).toEqual(["To do:null", "Doing:green", "Done:null"]);
    expect(out).toContain('"plainsight-list-colour":{"Doing":"green"}');
  });

  test("a colour that isn't one of the list is not stored, and one written by hand is not read", () => {
    expect(setLaneColour(BOARD, laneRef(BOARD, 0), "#ff0000")).toBe(BOARD);
    const odd = BOARD.replace('{"kanban-plugin":"board"}', '{"kanban-plugin":"board","plainsight-list-colour":{"To do":"url(x)"}}');
    expect(colours(odd)).toEqual(["To do:null", "Done:null"]);
  });

  test("the colour follows a rename, a move and a status, and goes with a delete", () => {
    const blue = setLaneColour(PLAIN, laneRef(PLAIN, 0), "blue");
    expect(colours(renameLane(blue, laneRef(blue, 0), "Next"))).toEqual(["Next:blue", "Doing:null", "Done:null"]);
    expect(colours(moveLane(blue, laneRef(blue, 0), 3))).toEqual(["Doing:null", "Done:null", "To do:blue"]);
    const both = setLaneStatus(blue, laneRef(blue, 0), "/");
    expect(parseBoard(both).lanes[0]).toMatchObject({ colour: "blue", status: "/" });
    expect(deleteLane(blue, laneRef(blue, 0))).not.toContain("plainsight-list-colour");
  });
});

describe("insertCard", () => {
  test("a card from elsewhere goes where it's dropped, with its status and its other lines", () => {
    const out = insertCard(BOARD, laneRef(BOARD, 0), 1, "Call the plumber\nask about Friday", "/");
    expect(shape(out)[0].map((c) => c.split("\n")[0])).toEqual(["To do", "[ ] Buy paint @{2026-01-31}", "[/] Call the plumber", "[/] Fix the gate"]);
    expect(out).toContain("- [/] Call the plumber\n    ask about Friday\n- [/] Fix the gate");
    expect(shape(insertCard(BOARD, laneRef(BOARD, 0), 0, "First", " "))[0][1]).toBe("[ ] First");
    expect(shape(insertCard(PLAIN, laneRef(PLAIN, 1), 0, "Into an empty list", " "))[1]).toEqual(["Doing", "[ ] Into an empty list"]);
  });

  test("a list's status is given to it; a done list completes it, through the Tasks plugin when it's there", () => {
    const doing = setLaneStatus(PLAIN, laneRef(PLAIN, 1), "/");
    expect(shape(insertCard(doing, laneRef(doing, 1), 0, "Sand the door", " "))[1][1]).toBe("[/] Sand the door");
    expect(shape(insertCard(BOARD, laneRef(BOARD, 1), 0, "Old job", " "))[1][1]).toBe("[x] Old job");
    const dated = insertCard(BOARD, laneRef(BOARD, 1), 0, "Old job", " ", (line) => line.replace("[ ]", "[x]") + " ✅ 2026-01-02");
    expect(shape(dated)[1][1]).toBe("[x] Old job ✅ 2026-01-02");
    expect(shape(insertCard(BOARD, laneRef(BOARD, 1), 0, "Done before", "x", () => "never asked"))[1][1]).toBe("[x] Done before");
  });

  test("a list that changed since the board was drawn takes nothing", () => {
    expect(() => insertCard(BOARD.replace("## To do (3)", "## Later (3)"), laneRef(BOARD, 0), 0, "x", " ")).toThrow(StaleBoardError);
  });
});

describe("settleDoneCard", () => {
  const BOARD2 = ["## To do", "", "- [x] Paint", "- [ ] Gate", "- [ ] Hinges", "", "## Done", "", "**Complete**", "- [x] Colours", ""].join("\n");

  test("done: to the end of the done list", () => {
    const out = settleDoneCard(BOARD2, 0, 0, "done");
    expect(out).toContain("- [ ] Gate\n- [ ] Hinges\n");
    expect(out).toContain("- [x] Colours\n- [x] Paint");
  });

  test("bottom: to the end of its own list", () => {
    expect(settleDoneCard(BOARD2, 0, 0, "bottom")).toContain("- [ ] Gate\n- [ ] Hinges\n- [x] Paint\n");
  });

  test("done without a done list: the bottom of its own list", () => {
    const plain = BOARD2.replace("**Complete**\n", "");
    expect(settleDoneCard(plain, 0, 0, "done")).toContain("- [ ] Hinges\n- [x] Paint\n");
  });

  test("a repeating card's next round stays; stay and open cards move nothing", () => {
    const repeat = BOARD2.replace("- [x] Paint", "- [ ] Paint 🔁 every week\n- [x] Paint 🔁 every week");
    const out = settleDoneCard(repeat, 0, 0, "bottom");
    expect(out).toContain("## To do\n\n- [ ] Paint 🔁 every week\n- [ ] Gate\n- [ ] Hinges\n- [x] Paint 🔁 every week\n");
    expect(settleDoneCard(BOARD2, 0, 0, "stay")).toBe(BOARD2);
    expect(settleDoneCard(BOARD2, 0, 1, "bottom")).toBe(BOARD2);
  });
});

describe("replaceBlock", () => {
  const note = "Intro\n\n```plainsight-board\nboard: [[Plans]]\n```\n\nAfter";
  const at = { lineStart: 2, lineEnd: 4 };

  test("swaps the lines between the fences", () => {
    expect(replaceBlock(note, at, "board: [[Plans]]\n", "board: [[Trips]]")).toBe(
      "Intro\n\n```plainsight-board\nboard: [[Trips]]\n```\n\nAfter"
    );
  });

  test("keeps Windows line endings", () => {
    const crlf = note.replace(/\n/g, "\r\n");
    expect(replaceBlock(crlf, at, "board: [[Plans]]", "board: [[Trips]]")).toBe(
      "Intro\r\n\r\n```plainsight-board\r\nboard: [[Trips]]\r\n```\r\n\r\nAfter"
    );
  });

  test("refuses when the block changed", () => {
    expect(() => replaceBlock(note, at, "board: [[Other]]", "board: [[Trips]]")).toThrow(StaleBoardError);
  });
});
