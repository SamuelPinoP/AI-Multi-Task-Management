"use client";

import { useEffect, useState } from "react";
import { toast } from "@/components/ui/toaster";
import { extractNoteLinks } from "@/lib/note-links";
import type { NoteView } from "@/lib/note-saver";
import { getPageUserId } from "@/lib/page-user";
import type { NoteProject } from "./use-note-editor";

export type NoteTask = { id: string; title: string; status: "TODO" | "IN_PROGRESS" | "DONE"; dueDate: string | null; project: NoteProject | null };
export type NoteEvent = { id: string; title: string; startTime: string };

/** What a note is connected to (SMART-05), as /api/notes/[id]/links answers. */
export type NoteLinks = {
  /** Made from the note. */
  tasks: NoteTask[];
  event: NoteEvent | null;
  /** The events it could be for. */
  events: NoteEvent[];
  /** The notes it links to with [[title]]. No note has the title yet when `note` is null. */
  links: Array<{ title: string; note: { id: string; title: string } | null }>;
  /** The notes that link to it. */
  backlinks: Array<{ id: string; title: string }>;
};

/** The last links of each note opened here, by account, so a note that's opened again shows them at once. */
const lastLinks = new Map<string, NoteLinks>();
const linksKey = (id: string) => `${getPageUserId()}:${id}`;

export type NoteConnections = {
  /** Null until they're there. */
  links: NoteLinks | null;
  /** Whether the event is being changed. */
  busy: boolean;
  setEvent: (eventId: string | null) => Promise<void>;
  /** Shows a task's new status. */
  setTaskStatus: (taskId: string, status: NoteTask["status"]) => void;
  /** Asks for the links again: a task was made from the note. */
  reload: () => void;
};

/** The links on screen, of which note, and what they were asked for with: "" for an earlier visit's. */
type Loaded = { id: string; links: NoteLinks | null; wanted: string };

/**
 * What the open note is connected to: asked for as it opens, and again once a save changed what that depends on, the title,
 * the project or the [[links]]. `brought` is what the note's own page came with. Nothing is asked for while `stored` is
 * false.
 */
export function useNoteLinks(id: string, { stored, saved }: Pick<NoteView, "stored" | "saved">, brought: NoteLinks | null = null): NoteConnections {
  const [round, setRound] = useState(0);
  const [busy, setBusy] = useState(false);
  const wanted = JSON.stringify([round, saved.title.trim(), saved.projectId, extractNoteLinks(saved.content)]);
  const [loaded, setLoaded] = useState<Loaded>(() => (brought ? { id, links: brought, wanted } : { id, links: lastLinks.get(linksKey(id)) ?? null, wanted: "" }));
  if (loaded.id !== id) setLoaded({ id, links: lastLinks.get(linksKey(id)) ?? null, wanted: "" });
  const ask = stored && loaded.wanted !== wanted;

  useEffect(() => {
    if (!ask) return;
    let current = true;
    async function load() {
      try {
        const response = await fetch(`/api/notes/${id}/links`);
        if (!response.ok) return;
        const links = (await response.json()) as NoteLinks;
        lastLinks.set(linksKey(id), links);
        if (current) setLoaded({ id, links, wanted });
      } catch {
        // They stay as they were; the note itself still works.
      }
    }
    void load();
    return () => {
      current = false;
    };
  }, [ask, id, wanted]);

  function change(next: (links: NoteLinks) => NoteLinks) {
    setLoaded((current) => (current.id === id && current.links ? { ...current, links: next(current.links) } : current));
  }

  async function setEvent(eventId: string | null) {
    setBusy(true);
    try {
      const response = await fetch(`/api/notes/${id}/event`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ eventId }),
      });
      const body = (await response.json().catch(() => null)) as { error?: string } | null;
      if (!response.ok) throw new Error(body?.error ?? "Could not change the event.");
      change((current) => ({ ...current, event: current.events.find((event) => event.id === eventId) ?? null }));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not change the event.");
    } finally {
      setBusy(false);
    }
  }

  return {
    links: loaded.links,
    busy,
    setEvent,
    setTaskStatus: (taskId, status) => change((current) => ({ ...current, tasks: current.tasks.map((task) => (task.id === taskId ? { ...task, status } : task)) })),
    reload: () => setRound((value) => value + 1),
  };
}
