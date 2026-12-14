import { describe, expect, test } from "vitest";
import { movedTag, putTag, retag, retagQuery, TagSpan, tagSpot } from "../../sidebar/core/tag-edits";

/** The tags in `text` as Obsidian's cache gives them (these texts have none in code or properties). */
const spans = (text: string): TagSpan[] =>
  [...text.matchAll(/#[\p{L}\p{N}_/-]+/gu)].map((m) => ({ tag: m[0], start: m.index, end: m.index + m[0].length }));
const inText = (text: string, from: string, to: string | null) => retag(text, spans(text), false, from, to);
const inProps = (yaml: string, from: string, to: string | null) => {
  const out = retag(`---\n${yaml}\n---\nBody`, [], true, from, to);
  return out && out.replace(/^---\n/, "").replace(/\n?---\nBody$/, "");
};

describe("movedTag", () => {
  test("takes the tags under it along, whatever the case, and no others", () => {
    expect(movedTag("Work", "work", "job")).toBe("job");
    expect(movedTag("work/Client", "work", "home/work")).toBe("home/work/Client");
    expect(movedTag("workshop", "work", "job")).toBeNull();
  });
});

describe("retag in the text", () => {
  test("renames each one, and those under it", () => {
    expect(inText("Call #work and #work/client, not #workshop.", "work", "job")).toBe("Call #job and #job/client, not #workshop.");
  });
  test("deletes a tag at either end of a line, with its space", () => {
    expect(inText("Plan the trip #work #home\nNext", "work", null)).toBe("Plan the trip #home\nNext");
    expect(inText("- #work Plan the trip", "work", null)).toBe("- Plan the trip");
    expect(inText("## Plan #work\r\nNext", "work", null)).toBe("## Plan\r\nNext");
    expect(inText("#work", "work", null)).toBe("");
    expect(inText("#work #home #work/client", "work", null)).toBe("#home");
  });
  test("deletes a task's tag before its fields", () => {
    expect(inText("- [ ] Buy milk #work 📅 2026-12-20", "work", null)).toBe("- [ ] Buy milk 📅 2026-12-20");
    expect(inText("- [x] Buy milk 📅 2026-12-20 #work", "work", null)).toBe("- [x] Buy milk 📅 2026-12-20");
  });
  test("inside a sentence the word stays", () => {
    expect(inText("Call #mom about #work today", "mom", null)).toBe("Call mom about #work today");
    expect(inText("Done with #work.", "work", null)).toBe("Done with work.");
  });
  test("refuses a note that changed underneath", () => {
    expect(retag("Changed #work", [{ tag: "#work", start: 0, end: 5 }], false, "work", "job")).toBeNull();
  });
});

describe("retag in the properties", () => {
  test("a list, one line or several, keeping quotes and the rest", () => {
    expect(inProps("a: 1\ntags:\n  - work\n  - \"#work/client\"\n  - home\nb: 2", "work", "job")).toBe(
      "a: 1\ntags:\n  - job\n  - \"#job/client\"\n  - home\nb: 2"
    );
    expect(inProps("tags: [Work, 'home']", "work", "job")).toBe("tags: [job, 'home']");
    expect(inProps("tags: work", "work", "job")).toBe("tags: job");
  });
  test("deletes it, also the last one", () => {
    expect(inProps("tags:\n- work\n- home", "work", null)).toBe("tags:\n- home");
    expect(inProps("tags:\n  - work", "work", null)).toBe("tags:");
    expect(inProps("tags: [work, home]", "work", null)).toBe("tags: [home]");
    expect(inProps("tags: work", "work", null)).toBe("tags:");
  });
  test("renamed to one that's there already, it's listed once", () => {
    expect(inProps("tags: [work, job]", "work", "job")).toBe("tags: [job]");
    expect(inProps("tags:\n  - work\n  - Job", "work", "job")).toBe("tags:\n  - Job");
  });
  test("a change of case only is a change", () => {
    expect(inProps("tags: [work, home]", "work", "Work")).toBe("tags: [Work, home]");
  });
  test("refuses shapes it can't read", () => {
    for (const yaml of ["tags: [\n  work ]", "tags: work, home", "tags:\n  # mine\n  - work", "tags:\n  - work # mine", "tags:\n  - work\n  # mine\n  - home", "tags: ['a, b', work]"]) {
      expect(inProps(yaml, "work", "job")).toBeNull();
    }
  });
});

test("retagQuery follows the tag, however it's written", () => {
  expect(retagQuery("#work -tag:work/client plan tag:#Work #workshop", "work", "job")).toBe("#job -tag:job/client plan tag:#job #workshop");
});

describe("dropping a tag in a note", () => {
  /** Drop #new where "|" is. */
  const drop = (marked: string) => {
    const pos = marked.indexOf("|");
    const text = marked.replace("|", "");
    const spot = tagSpot(text, pos);
    return spot && putTag(text, spot, "new");
  };
  test("between words, with a space on each side", () => {
    expect(drop("Plan |the trip")).toBe("Plan #new the trip");
    expect(drop("Plan the trip|")).toBe("Plan the trip #new");
    expect(drop("A\n|\nB")).toBe("A\n#new\nB");
  });
  test("never inside a word, a link or code", () => {
    expect(drop("Plan the tr|ip")).toBe("Plan the trip #new");
    expect(drop("See [[My| long note]] now")).toBe("See #new [[My long note]] now");
    expect(drop("Run `npm ru|n x` now")).toBe("Run `npm run x` #new now");
  });
  test("after a line's marks and before its block id", () => {
    expect(drop("|- Milk")).toBe("- #new Milk");
    expect(drop("|## Plan")).toBe("## #new Plan");
    expect(drop("> |Said")).toBe("> #new Said");
    expect(drop("Plan ^abc1|23")).toBe("Plan #new ^abc123");
  });
  test("on a task, after its words and before its fields", () => {
    expect(drop("- [ ] Buy| milk 📅 2026-12-20\nNext")).toBe("- [ ] Buy milk #new 📅 2026-12-20\nNext");
  });
  test("in the properties, to the tags there", () => {
    expect(drop("---\nti|tle: A\n---\nBody")).toBe("---\ntitle: A\ntags:\n  - new\n---\nBody");
    expect(drop("---\ntitle: A\n---\n|Body")).toBe("---\ntitle: A\n---\n#new Body");
  });
  test("not in a code or math block", () => {
    expect(drop("```\nco|de\n```")).toBeNull();
    expect(drop("```\ncode\n```\nAf|ter")).toBe("```\ncode\n```\n#new After");
    expect(drop("$$\nx|\n$$")).toBeNull();
  });
});
