"use client";

import { useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { heardFrom, noteInAddress, wentTo, type Place } from "@/lib/note-page";

/** How long the router takes, at most, to say where the page went itself. */
const HEARD_WITHIN_MS = 1_000;

/** On a history entry of an open note: whether the list it closes to is the entry before it. */
type Entry = { overList?: boolean } | null;

const queryOf = (address: string) => new URLSearchParams(address.split("?")[1] ?? "").toString();

/** Whether there's a page to go back to. Browsers without the Navigation API (before Safari 26.2) only know how long the tab's history is. */
export function canGoBack() {
  const { navigation } = window as Window & { navigation?: { canGoBack: boolean } };
  return navigation ? navigation.canGoBack : window.history.length > 1;
}

/**
 * The note that the Notes page's address opens (`openNotePath`), and what opens and closes one. The page changes its
 * address without asking the server for anything, and follows Back, Forward and links that go to another note.
 */
export function useNoteAddress() {
  const said = useSearchParams().toString();
  const [place, setPlace] = useState<Place>({ address: said, heard: said, ahead: [] });
  if (said !== place.heard) setPlace(heardFrom(place, said));

  useEffect(() => {
    // Back and Forward show at once: the router says them as slowly as the rest.
    const onPopState = () => {
      if (window.location.pathname === "/notes") setPlace((current) => wentTo(current, queryOf(window.location.href)));
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  // What it skipped, as when a note opens and closes before it could say the first, isn't waited for.
  useEffect(() => {
    if (!place.ahead.length) return;
    const timer = window.setTimeout(() => setPlace((current) => ({ ...current, ahead: [] })), HEARD_WITHIN_MS);
    return () => window.clearTimeout(timer);
  }, [place.ahead]);

  const open = useMemo(() => noteInAddress(place.address), [place.address]);

  /**
   * Shows the note at `path`. With "push", Back closes it again: a phone's note covers the whole screen, so that's how
   * people leave it. "replace" is for the side sheet, and for a note that's open already.
   */
  function show(path: string, how: "push" | "replace") {
    const entry = window.history.state as Entry;
    setPlace((current) => wentTo(current, queryOf(path)));
    if (how === "push") window.history.pushState({ overList: true }, "", path);
    else window.history.replaceState({ overList: open ? entry?.overList : false }, "", path);
  }

  /** Closes the note. On a phone (`back`) it goes back to where the note was opened, the list or another page. */
  function close(back: boolean) {
    const entry = window.history.state as Entry;
    if (back && (entry?.overList ?? canGoBack())) {
      window.history.back();
      return;
    }
    setPlace((current) => wentTo(current, ""));
    window.history.replaceState(null, "", "/notes");
  }

  return { open, show, close };
}
