import assert from "node:assert/strict";
import test from "node:test";
import { importProgress, readImportFailures, runImport, saveInParts, type ImportAnswer, type ImportRun } from "./core";

const RUN: ImportRun = { id: "import-1", scope: "open", position: null, total: 250, created: 0, skipped: 0, failed: 0, failures: [], finished: false };

/** A server that has `pages`, each with how many items it creates, and writes down how far an import is, like store.ts. */
function server(pages: number[], start: ImportRun = RUN) {
  const asked: (string | null)[] = [];
  let run = start;
  return {
    asked,
    now: () => run,
    nextPage: async ({ id, position }: ImportRun): Promise<ImportAnswer> => {
      asked.push(position);
      if (id !== run.id) return { problem: "Someone started this import over." };
      if (run.finished || position !== run.position) return run;
      const page = Number(position ?? 0);
      const last = page === pages.length - 1;
      run = { ...run, created: run.created + pages[page], position: last ? null : String(page + 1), finished: last };
      return run;
    },
  };
}

test("an import asks for one page after another until the last", async () => {
  const { asked, nextPage } = server([100, 100, 50]);
  const seen: number[] = [];
  const { run, problem } = await runImport({ run: RUN, nextPage, stopped: () => false, onProgress: (run) => seen.push(importProgress(run).percent) });
  assert.deepEqual(asked, [null, "1", "2"]);
  assert.deepEqual(seen, [40, 80, 100]);
  assert.equal(problem, null);
  assert.deepEqual([run.created, run.finished], [250, true]);
});

test("a cancelled import finishes its page, and resumes with the next one", async () => {
  const github = server([100, 100, 50]);
  let cancelled = false;
  const left = await runImport({ run: RUN, nextPage: github.nextPage, stopped: () => cancelled, onProgress: () => (cancelled = true) });
  assert.deepEqual([left.run.created, left.run.position, left.run.finished, left.problem], [100, "1", false, null]);

  const resumed = await runImport({ run: left.run, nextPage: github.nextPage, stopped: () => false, onProgress: () => {} });
  assert.deepEqual(github.asked, [null, "1", "2"], "no page twice");
  assert.deepEqual([resumed.run.created, resumed.run.finished], [250, true]);

  // Cancelled before its first page, it asks for none.
  const none = server([100]);
  assert.deepEqual(await runImport({ run: RUN, nextPage: none.nextPage, stopped: () => true, onProgress: () => {} }), { run: RUN, problem: null });
  assert.deepEqual(none.asked, []);
});

test("an import that another tab brought further goes on from there", async () => {
  const github = server([100, 100, 50]);
  await github.nextPage(RUN);
  await github.nextPage(github.now());
  // This one was drawn before both pages: it hears where the import is, then asks for the last page.
  const { run, problem } = await runImport({ run: RUN, nextPage: github.nextPage, stopped: () => false, onProgress: () => {} });
  assert.deepEqual(github.asked, [null, "1", null, "2"]);
  assert.deepEqual([run.created, run.finished, problem], [250, true, null]);
});

test("a problem stops an import where it is", async () => {
  const github = server([100, 100, 50]);
  let answers = 0;
  const nextPage = async (run: ImportRun): Promise<ImportAnswer> => ((answers += 1) === 2 ? { problem: "GitHub couldn't be reached. Try again." } : github.nextPage(run));
  const left = await runImport({ run: RUN, nextPage, stopped: () => false, onProgress: () => {} });
  assert.deepEqual([left.run.position, left.run.created, left.problem], ["1", 100, "GitHub couldn't be reached. Try again."]);

  // Someone whose session ended has been told already.
  assert.deepEqual(await runImport({ run: RUN, nextPage: async () => ({ problem: null }), stopped: () => false, onProgress: () => {} }), { run: RUN, problem: null });
});

test("an import that doesn't get any further stops asking", async () => {
  const at = { ...RUN, position: "1", created: 100 };
  let asked = 0;
  const { run, problem } = await runImport({ run: at, nextPage: async () => ((asked += 1), at), stopped: () => false, onProgress: () => {} });
  assert.equal(asked, 1);
  assert.equal(run, at);
  assert.equal(problem, "The import doesn't get any further. Try again later.");
});

test("an import's progress counts what it skipped and failed, and says 100% only once it's finished", () => {
  assert.deepEqual(importProgress(RUN), { done: 0, total: 250, percent: 0 });
  assert.deepEqual(importProgress({ ...RUN, created: 80, skipped: 15, failed: 5 }), { done: 100, total: 250, percent: 40 });
  // The source got more items since it counted them, or lost some.
  assert.deepEqual(importProgress({ ...RUN, created: 260 }), { done: 260, total: 260, percent: 99 });
  assert.deepEqual(importProgress({ ...RUN, created: 240, finished: true }), { done: 240, total: 250, percent: 100 });
  assert.deepEqual(importProgress({ ...RUN, total: 0 }), { done: 0, total: 0, percent: 0 });
});

test("one item that can't be saved keeps none of the others out", async () => {
  const items = Array.from({ length: 100 }, (_, index) => index + 1);
  const saved: number[] = [];
  const save = async (part: readonly number[]) => {
    if (part.includes(13) || part.includes(77)) throw new Error("refused");
    saved.push(...part);
    // Those that were there already don't count.
    return part.filter((item) => item % 10 !== 0).length;
  };
  const { added, refused } = await saveInParts(items, save);
  assert.deepEqual(refused.map(({ item, error }) => [item, (error as Error).message]), [[13, "refused"], [77, "refused"]]);
  assert.deepEqual(saved, items.filter((item) => item !== 13 && item !== 77), "each once, in their order");
  assert.equal(added, 88);

  let calls = 0;
  assert.deepEqual(await saveInParts(items, async (part) => ((calls += 1), part.length)), { added: 100, refused: [] });
  assert.equal(calls, 1, "all at once when nothing is wrong");
  assert.deepEqual(await saveInParts([], async () => assert.fail("nothing to save")), { added: 0, refused: [] });
});

test("only failures that say what and why are read back", () => {
  const failure = { item: "#12", reason: "It couldn't be saved here." };
  assert.deepEqual(readImportFailures([failure, { item: "#13" }, { reason: "?" }, null, "#14"]), [failure]);
  assert.deepEqual(readImportFailures(null), []);
  assert.deepEqual(readImportFailures({ item: "#12", reason: "?" }), []);
});
