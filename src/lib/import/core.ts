/**
 * Importing tasks from another app (#489), the parts that every source shares and that need no server: GitHub's issues are
 * the first, and CSV files (#280), Linear (#493) and Jira (#494) come next. The browser asks for one page after another
 * (`runImport`), and the server writes each one down together with its tasks (store.ts), so an import that someone cancels
 * or leaves halfway goes on where it stopped.
 */

/** How many items a page holds. One request imports one page, which keeps it well inside a function's time limit. */
export const IMPORT_PAGE_SIZE = 100;
/** How many items one import takes. */
export const IMPORT_MAX_ITEMS = 2_000;
/** How many failures an import keeps, out of all it counts. */
export const IMPORT_FAILURES_KEPT = 50;

/** An item that became no task: what people call it, such as "#12", and why. */
export type ImportFailure = { item: string; reason: string };

/** An import as the server wrote it down last. */
export type ImportRun = {
  id: string;
  /** Which of the source's items it takes, such as "open". */
  scope: string;
  /** Where its next page starts, in the source's own words; null for the first one. */
  position: string | null;
  /** How many items the source had when it started. */
  total: number;
  created: number;
  /** Items that were tasks here already. */
  skipped: number;
  failed: number;
  /** The first ones that failed. */
  failures: ImportFailure[];
  finished: boolean;
};

/** Reads the failures back from the database. */
export function readImportFailures(value: unknown): ImportFailure[] {
  if (!Array.isArray(value)) return [];
  return value.filter((failure): failure is ImportFailure => typeof failure?.item === "string" && typeof failure.reason === "string");
}

/**
 * How far an import is: the items it's done with, whatever became of them, out of all of them, and the same in percent. Items
 * come and go at the source meanwhile, so there can be more than it counted, and only a finished import says 100.
 */
export function importProgress({ created, skipped, failed, total, finished }: ImportRun) {
  const done = created + skipped + failed;
  const all = Math.max(done, total);
  return { done, total: all, percent: finished ? 100 : all === 0 ? 0 : Math.min(99, Math.floor((done / all) * 100)) };
}

/** What the server says to a page of an import that isn't the project's any more. */
export const IMPORT_REPLACED = "Someone started this import over. Close this, then import again.";
const IMPORT_STUCK = "The import doesn't get any further. Try again later.";

/** An import as the server has it, or the words for what went wrong: null when the person has been told already. */
export type ImportAnswer = ImportRun | { problem: string | null };

/**
 * Asks for one page after another until the import is finished, `stopped` says to stop, or a page brings a problem. Gives the
 * import as it was left, which can go on from there at any time: today, next week, or in someone else's browser. It has a
 * `problem` only when one stopped it.
 */
export async function runImport({
  run,
  nextPage,
  stopped,
  onProgress,
}: {
  run: ImportRun;
  /** Has the server import the page that starts at `position`, and gives the import as it is then. */
  nextPage: (run: ImportRun) => Promise<ImportAnswer>;
  stopped: () => boolean;
  onProgress: (run: ImportRun) => void;
}): Promise<{ run: ImportRun; problem?: string | null }> {
  let current = run;
  while (!current.finished && !stopped()) {
    const next = await nextPage(current);
    if ("problem" in next) return { run: current, problem: next.problem };
    // Another tab may have brought it further, which is as good. One that stays where it was would go on forever.
    const stuck = !next.finished && next.position === current.position;
    current = next;
    onProgress(current);
    if (stuck) return { run: current, problem: IMPORT_STUCK };
  }
  return { run: current };
}

/**
 * Saves `items` together or, when that fails, in halves, so one that can't be saved keeps none of the others out. `save`
 * undoes what it did before it throws, and gives how many it added.
 */
export async function saveInParts<Item>(
  items: readonly Item[],
  save: (items: readonly Item[]) => Promise<number>,
): Promise<{ added: number; refused: { item: Item; error: unknown }[] }> {
  if (items.length === 0) return { added: 0, refused: [] };
  try {
    return { added: await save(items), refused: [] };
  } catch (error) {
    if (items.length === 1) return { added: 0, refused: [{ item: items[0], error }] };
    const middle = Math.ceil(items.length / 2);
    const first = await saveInParts(items.slice(0, middle), save);
    const rest = await saveInParts(items.slice(middle), save);
    return { added: first.added + rest.added, refused: [...first.refused, ...rest.refused] };
  }
}
