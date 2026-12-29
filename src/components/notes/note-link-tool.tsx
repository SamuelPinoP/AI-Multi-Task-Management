"use client";

import { NotebookPen, Plus } from "lucide-react";
import { useRef, useState, type ReactNode, type RefObject } from "react";
import { Command, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { noteLinkKey, noteLinkTo } from "@/lib/note-links";
import { matchPickerOption } from "@/lib/picker-match";
import { typeInto } from "@/lib/text-box";

/** So many notes show at once. Typing finds the rest. */
const SHOWN = 50;

/** The notes that can be linked and match what's typed, the best ones first. */
function bestMatches<Item extends { title: string }>(notes: readonly Item[], typed: string) {
  return notes
    .filter((note) => noteLinkTo(note.title))
    .map((note) => ({ note, score: matchPickerOption(typed, [note.title]) }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, SHOWN)
    .map(({ note }) => note);
}

/**
 * Links a note to another one (#782): it searches the notes by title, and writes `[[title]]` in the text, over the words
 * that are marked. A title that no note has yet can be linked too, and the note made later from the list of links.
 */
export function NoteLinkTool({
  notes,
  box,
  children,
}: {
  /** The notes that can be linked. */
  notes: readonly { id: string; title: string }[];
  /** The note's text. */
  box: RefObject<HTMLTextAreaElement | null>;
  /** The trigger button. */
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  /** Whether closing gives the keyboard back to the text, which had it. Without a link, a phone's doesn't come up for nothing. */
  const backToText = useRef(false);
  const title = query.trim().replace(/\s+/g, " ");
  const found = open ? bestMatches(notes, title) : [];
  const isNew = Boolean(noteLinkTo(title)) && !notes.some((note) => noteLinkKey(note.title) === noteLinkKey(title));
  const nothing = !found.length && !isNew;

  function change(next: boolean) {
    if (next) backToText.current = box.current !== null && document.activeElement === box.current;
    else setQuery("");
    setOpen(next);
  }

  function link(to: string) {
    const text = noteLinkTo(to);
    backToText.current = true;
    change(false);
    if (box.current && text) typeInto(box.current, text);
  }

  return (
    <Popover open={open} onOpenChange={change}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent
        className="flex max-h-[var(--radix-popover-content-available-height)] w-72 flex-col p-0"
        onCloseAutoFocus={(event) => {
          if (!backToText.current) return;
          event.preventDefault();
          box.current?.focus({ preventScroll: true });
        }}
      >
        <Command loop label="Link a note" shouldFilter={false}>
          <CommandInput value={query} onValueChange={setQuery} placeholder="Link a note…" className="h-10" />
          {/* Not in the list, which only holds what can be chosen. */}
          {nothing ? <p className="px-3 py-4 text-center text-sm text-muted">{title ? "No note has that name." : "There are no other notes to link yet."}</p> : null}
          <CommandList className={nothing ? undefined : "max-h-64 p-1"}>
            {found.map((note) => (
              <CommandItem key={note.id} value={note.id} onSelect={() => link(note.title)} className="gap-2.5 py-1.5">
                <NotebookPen aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate">{note.title}</span>
              </CommandItem>
            ))}
            {isNew ? (
              <CommandItem value="new" onSelect={() => link(title)} className="gap-2.5 py-1.5">
                <Plus aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate">Link a new note, “{title}”</span>
              </CommandItem>
            ) : null}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
