"use client";

import { useEffect, useRef, useState } from "react";
import { IMPORT_REPLACED, runImport, type ImportAnswer, type ImportRun } from "@/lib/import/core";

const samePlace = (a: ImportRun | null, b: ImportRun | null) => a?.id === b?.id && a?.position === b?.position;

/**
 * Runs an import (#489) from the page that shows it: one request for each page of items, until it's done or someone cancels
 * or leaves. The server writes down how far it got, so it goes on from there, here or in another browser.
 */
export function useImport({
  unfinished,
  shown,
  nextPage,
  onEnd,
}: {
  /** The import that the server has as unfinished, as this page was drawn. */
  unfinished: ImportRun | null;
  /** Whether someone looks at the import now: what comes of others' waits until they don't. */
  shown: boolean;
  /** Has the server import the next page of `run`. */
  nextPage: (run: ImportRun) => Promise<ImportAnswer>;
  /**
   * It's finished, cancelled or someone else's by now, so the page needs to be drawn again. Any other problem leaves the page
   * as it is: without a connection, drawing it again would lose it.
   */
  onEnd: () => void;
}) {
  const [run, setRun] = useState(unfinished);
  const [state, setState] = useState<"idle" | "running" | "stopping">("idle");
  const [problem, setProblem] = useState<string | null>(null);
  const stop = useRef(false);
  // Leaving the page stops it too.
  useEffect(() => () => void (stop.current = true), []);

  // The last import that's over here, which a page drawn before that still has as unfinished.
  const [over, setOver] = useState<string | null>(null);
  // Someone else can start one, bring it further or finish it, and the page comes again (#496).
  const theirs = unfinished?.id === over ? null : unfinished;
  const [seen, setSeen] = useState(theirs);
  if (!shown && (run?.id === over || !samePlace(seen, theirs))) {
    setSeen(theirs);
    setRun(theirs);
    setProblem(null);
  }

  async function go(begin: () => Promise<ImportAnswer>) {
    stop.current = false;
    setState("running");
    setProblem(null);
    const started = await begin();
    if ("problem" in started) {
      setProblem(started.problem);
    } else {
      setRun(started);
      const left = await runImport({ run: started, nextPage, stopped: () => stop.current, onProgress: setRun });
      const replaced = left.problem === IMPORT_REPLACED;
      setProblem(left.problem ?? null);
      if (replaced) setOver(left.run.id);
      if (replaced || left.problem === undefined) onEnd();
    }
    setState("idle");
  }

  return {
    /** The import as far as it is, also once it's finished; null before there's one. */
    run,
    /** "stopping" is after Cancel, while the last page is still on its way. */
    state,
    /** Why it stopped by itself, or didn't start. */
    problem,
    /** Starts one: `begin` has the server make it. */
    start: (begin: () => Promise<ImportAnswer>) => void go(begin),
    resume: () => {
      if (run) void go(async () => run);
    },
    cancel: () => {
      stop.current = true;
      setState("stopping");
    },
    /** Puts it away, for the next one. */
    clear: () => {
      setOver(run?.id ?? null);
      setRun(null);
      setProblem(null);
    },
  };
}
