import { useEffect, useState } from "react";

/** How long typing pauses before the server is asked. */
const PAUSE_MS = 200;

const NONE: ReadonlySet<string> = new Set();

/**
 * Finds the tasks with `query` anywhere in their description, for a list that has only the start of each, or none of it
 * (#768). The list filters by what it has at once, and adds `ids` when they come. `searching` is true until then, and
 * `failed` when they can't be had. New `tasks` look again, since their descriptions may have changed. `query` is trimmed,
 * and "" looks for nothing; `due` looks only at tasks with a due date.
 */
export function useDescriptionSearch(query: string, tasks: readonly unknown[], { due = false } = {}) {
  const [answer, setAnswer] = useState({ query: "", ids: NONE, failed: false });

  useEffect(() => {
    if (!query) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const response = await fetch(`/api/search/descriptions?q=${encodeURIComponent(query)}${due ? "&due=1" : ""}`, { signal: controller.signal });
        if (!response.ok) throw new Error();
        const { ids } = (await response.json()) as { ids: string[] };
        setAnswer({ query, ids: new Set(ids), failed: false });
      } catch {
        // A newer search took over, or what it found before still stands.
        if (!controller.signal.aborted) setAnswer((last) => (last.query === query && !last.failed ? last : { query, ids: NONE, failed: true }));
      }
    }, PAUSE_MS);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query, tasks, due]);

  const answered = answer.query === query;
  return { ids: answered ? answer.ids : NONE, searching: Boolean(query) && !answered, failed: Boolean(query) && answered && answer.failed };
}
