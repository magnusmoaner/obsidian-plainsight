/*
 * Text edits for tags: renaming, moving or deleting one in a note, and
 * putting one where it's dropped. Like the edits beside it (edits.ts), they
 * change the tags and nothing else, and refuse what they can't read.
 */

import { addTag, BLANK_OR_COMMENT, ITEM, SAFE_ITEM } from "./edits";
import { readFrontmatter, writeFrontmatter } from "./frontmatter";
import { addTaskTag, taskFields } from "./task-fields";
import { taskTextColumn } from "./tasks";

/** What `tag` becomes when `from` is renamed to `to`, the tags under it following; null if it's another tag. */
export function movedTag(tag: string, from: string, to: string): string | null {
  const lower = tag.toLowerCase();
  const old = from.toLowerCase();
  return lower === old || lower.startsWith(`${old}/`) ? to + tag.slice(from.length) : null;
}

/** A tag in a note's text, "#" included, where Obsidian found it. */
export interface TagSpan {
  tag: string;
  start: number;
  end: number;
}

/** What a line starts with before its own text: quote, list, task, heading and table marks. */
const LINE_START = /^\s*(?:>\s?)*(?:(?:[-*+]|\d+[.)])\s+(?:\[.\]\s+)?|#{1,6}\s+|\|\s*)?/;

/** Delete the tag at `span`: whole at either end of its line's text; inside a sentence, where it's one of the words, only its "#". */
function cutTag(text: string, { start, end }: TagSpan): string {
  const lineFrom = text.lastIndexOf("\n", start - 1) + 1;
  const lineEnd = text.indexOf("\n", start);
  const line = text.slice(lineFrom, lineEnd === -1 ? text.length : lineEnd).replace(/\r$/, "");
  const textFrom = lineFrom + Math.min(LINE_START.exec(line)![0].length, start - lineFrom);
  const content = text.slice(textFrom, lineFrom + line.length);
  const at = start - textFrom;
  const apart = taskFields(content).hidden.some((s) => s.from <= at && at < s.to) || !content.replace(/#\S+/g, "").trim();
  if (!apart) return text.slice(0, start) + text.slice(start + 1);
  let from = start;
  let to = end;
  while (from > textFrom && /[ \t]/.test(text[from - 1])) from--;
  if (from === textFrom) while (/[ \t]/.test(text[to] ?? "")) to++;
  return text.slice(0, from) + text.slice(to);
}

/**
 * Change the tags in the tags property, in the shapes addTag knows (and
 * quoted items in a one-line list). Returns whether one was changed; null
 * for a property it can't read. `lines` is edited in place.
 */
function retagProperty(lines: string[], from: string, to: string | null): boolean | null {
  // Obsidian reads the first key matching /^tags?$/i.
  const at = lines.findIndex((l) => /^tags?\s*:/i.test(l));
  if (at === -1) return false;
  const colon = lines[at].indexOf(":") + 1;
  const value = lines[at].slice(colon).trim();
  let changed = false;
  /** The items as they should be, keeping each one's quotes and "#". Null if one can't be read. */
  const retag = (items: string[]): string[] | null => {
    const plain = (item: string) => item.trim().replace(/^["']?#?|["']$/g, "").toLowerCase();
    const out: string[] = [];
    for (const item of items) {
      const m = SAFE_ITEM.test(item) ? /^(["']?#?)(.*?)(["']?\s*)$/.exec(item) : null;
      if (!m) return null;
      const moved = movedTag(m[2], from, to ?? "");
      if (moved === null) {
        out.push(item);
        continue;
      }
      changed = true;
      const next = `${m[1]}${moved}${m[3]}`;
      // Renamed to one the note has too: once is enough.
      if (to !== null && !items.some((i) => i !== item && plain(i) === plain(next)) && !out.some((i) => plain(i) === plain(next))) out.push(next);
    }
    return out;
  };

  if (value === "") {
    let end = at + 1;
    const marks: string[] = [];
    const items: string[] = [];
    for (let m; (m = ITEM.exec(lines[end] ?? "")); end++) {
      items.push(m[2]);
      marks.push(lines[end].slice(0, lines[end].length - m[2].length));
    }
    // Mixed indents, or a list that goes on after a comment: not a shape we edit.
    if (marks.some((m) => m !== marks[0])) return null;
    for (let i = end; i < lines.length && BLANK_OR_COMMENT.test(lines[i]); i++) if (ITEM.test(lines[i + 1] ?? "")) return null;
    const next = retag(items);
    if (next && changed) lines.splice(at + 1, items.length, ...next.map((item) => marks[0] + item));
    return next && changed;
  }
  const flow = /^\[(.*)\]$/.exec(value);
  // A word on its own is a list of one.
  const next = retag(flow ? flow[1].split(",").map((v) => v.trim()).filter(Boolean) : [value]);
  if (!next || (!flow && /[\s,]/.test(value))) return null;
  if (changed) lines[at] = `${lines[at].slice(0, colon)} ${flow ? `[${next.join(", ")}]` : next[0] ?? ""}`.trimEnd();
  return changed;
}

/**
 * Rename `from` to `to` in a note, or delete it (null), with the tags under
 * it. `spans`: the tags in its text; `inProperty`: Obsidian sees the tag in
 * its properties. Null, so nothing is written, if a tag isn't where it was
 * or the property can't be edited safely.
 */
export function retag(text: string, spans: TagSpan[], inProperty: boolean, from: string, to: string | null): string | null {
  let next = text;
  // From the end, so earlier positions stay right.
  for (const span of [...spans].sort((a, b) => b.start - a.start)) {
    const moved = movedTag(span.tag.slice(1), from, to ?? "");
    if (moved === null) continue;
    if (text.slice(span.start, span.end) !== span.tag) return null;
    next = to === null ? cutTag(next, span) : `${next.slice(0, span.start)}#${moved}${next.slice(span.end)}`;
  }
  if (!inProperty) return next;
  const fm = readFrontmatter(next);
  return fm && retagProperty(fm.lines, from, to) ? writeFrontmatter(fm) : null;
}

/** A saved filter's search with a renamed tag followed: #work, -#work, tag:work. */
export function retagQuery(query: string, from: string, to: string): string {
  return query.replace(/(^|\s)(-?(?:tag:#?|#))(\S+)/gi, (all, space: string, mark: string, tag: string) => {
    const moved = movedTag(tag, from, to);
    return moved === null ? all : `${space}${mark}${moved}`;
  });
}

/** Where a dropped tag goes: into the tags property, onto a task, or into the text at `at`. */
export type TagSpot = { kind: "properties" } | { kind: "task"; from: number; to: number } | { kind: "text"; at: number };

/** What a tag can't be put inside: a link, inline code, math, or a word, with whatever touches it. */
const WHOLE = /(?:!?\[\[[^\]]*\]\]|!?\[[^\]]*\]\([^)]*\)|`[^`]+`|\$[^$]+\$|\S)+/g;

/** Where a tag dropped at `pos` in a note's text goes. Null in a code or math block, where it wouldn't be a tag. */
export function tagSpot(text: string, pos: number): TagSpot | null {
  const lines = text.split("\n");
  const top = readFrontmatter(text);
  const first = top ? top.lines.length + 2 : 0;
  let fence: string | null = null;
  let from = 0;
  for (let i = 0; i < lines.length; from += lines[i].length + 1, i++) {
    const line = lines[i];
    const here = pos <= from + line.length;
    if (i < first) {
      if (here) return { kind: "properties" };
      continue;
    }
    const mark = /^[\s>]*(`{3,}|~{3,}|\$\$)/.exec(line)?.[1];
    const inside = fence !== null;
    if (fence !== null) {
      if (mark?.startsWith(fence)) fence = null;
    } else if (mark && !(mark === "$$" && line.trim().length > 2 && line.trim().endsWith("$$"))) {
      fence = mark;
    }
    if (!here) continue;
    if (inside || mark) return null;
    if (taskTextColumn(line)) return { kind: "task", from, to: from + line.length };
    return { kind: "text", at: from + column(line, pos - from) };
  }
  return null;
}

/** The nearest column to `at` where a tag fits: after the line's marks, before its block id, beside words and links. */
function column(line: string, at: number): number {
  const start = LINE_START.exec(line)![0].length;
  const end = /(?:^|\s+)\^[\w-]+\s*$/.exec(line)?.index ?? line.length;
  const col = Math.max(start, Math.min(at, Math.max(start, end)));
  for (const m of line.matchAll(WHOLE)) {
    const to = m.index + m[0].length;
    if (m.index < col && col < to) return col - m.index < to - col ? Math.max(start, m.index) : to;
  }
  return col;
}

/** The note's text with `tag` put at `spot`, spaces around it as needed. Null if its tags property can't be edited safely. */
export function putTag(text: string, spot: TagSpot, tag: string): string | null {
  if (spot.kind === "properties") return addTag(text, tag);
  if (spot.kind === "task") {
    const at = spot.from + taskTextColumn(text.slice(spot.from, spot.to));
    return text.slice(0, at) + addTaskTag(text.slice(at, spot.to), tag) + text.slice(spot.to);
  }
  const { at } = spot;
  const gap = (char: string | undefined) => (char && /\S/.test(char) ? " " : "");
  return `${text.slice(0, at)}${gap(text[at - 1])}#${tag}${gap(text[at])}${text.slice(at)}`;
}
