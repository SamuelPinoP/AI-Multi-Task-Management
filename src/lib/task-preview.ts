// What a list shows of a task's description (#768): its start, `preview`. Only a task's own page reads all of it. When every
// list read all of every description, a project with a few thousand imported issues could use up the 5 GB a month that the
// free database sends. Plain functions, so the server, the lists and the unit tests share them; the server reads the starts
// in task-preview-server.ts.
import { descriptionPreview, firstText } from "@/lib/description-sections";

/** About how many characters of a description a list shows. */
export const PREVIEW_LENGTH = 200;

/** How many characters of a description the database sends for that: a few more, since headings and Markdown marks don't show. */
export const START_LENGTH = 240;

/** The word a start was cut in, or right after. */
const LAST_WORD = /\s\S{0,40}$/;
/** What that can leave of a list: a last line with only an item's marks, "- " or "- [ ] ". */
const EMPTY_ITEM = /\n[ \t>]*(?:[-*+]|\d{1,9}[.)])?[ \t]*(?:\[[ xX]?\]?)?$/;

/** A long text cut at a word, or inside one that's very long, with "…" at its end. */
function shortened(text: string) {
  if (text.length <= PREVIEW_LENGTH) return text;
  // An emoji can be two of JavaScript's characters: half of one would show as a box.
  const start = text.slice(0, PREVIEW_LENGTH - 1).replace(/[\uD800-\uDBFF]$/, "");
  const space = start.search(/\s\S*$/);
  return `${(space > PREVIEW_LENGTH / 2 ? start.slice(0, space) : start).trimEnd()}…`;
}

/** What a list shows of `description`, or null when that's nothing. */
export function previewOf(description: string | null | undefined): string | null {
  return shortened(descriptionPreview(description)) || null;
}

/**
 * The same from only the start of a description, as the server reads it: `start` has a character more than START_LENGTH when
 * there's more, and `sections` says whether the whole description has any. Both are null for a task without one.
 */
export function previewFromStart(start: string | null, sections: boolean | null): string | null {
  if (!start) return null;
  const characters = [...start];
  const text = characters.length > START_LENGTH ? `${characters.slice(0, START_LENGTH).join("").replace(LAST_WORD, "").replace(EMPTY_ITEM, "")}…` : start;
  return shortened(sections ? firstText(text) : text) || null;
}

/** A whole task, as the API answers when one is saved, the way lists have it. */
export function asListTask<Task extends { description: string | null }>({ description, ...task }: Task) {
  return { ...task, preview: previewOf(description) };
}
