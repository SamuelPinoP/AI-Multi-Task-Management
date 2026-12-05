"use client";

import { ArrowLeft, X } from "lucide-react";
import { useId, useLayoutEffect, useMemo, useRef } from "react";
import { useAiChat } from "@/components/ai/ai-chat-provider";
import { TaskDescription } from "@/components/tasks/task-description";
import { uiPrimaryButtonClass } from "@/components/ui";
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { toast } from "@/components/ui/toaster";
import { OFFLINE_MESSAGE } from "@/lib/ai/chat-client";
import { proposalRows, type ProposalRow, type ProposalView } from "@/lib/ai/proposals";
import { cn } from "@/lib/cn";
import { formatTaskDayKey } from "@/lib/task-date-buckets";

const closeButtonClass =
  "grid h-9 w-9 shrink-0 place-items-center rounded-lg text-muted outline-none transition-colors hover:bg-surface-hover hover:text-ink focus-visible:ring-2 focus-visible:ring-accent max-sm:h-11 max-sm:w-11";

const titleClass = "text-xl font-semibold leading-7 tracking-[-0.01em] [overflow-wrap:anywhere]";
const factsClass = "mt-1 text-[0.8125rem] text-muted";
const CHANGES_GO_IN = "Your changes go in when you apply the card.";

/** Over the title: what the draft is, and that nothing exists yet. */
function kicker(row: ProposalRow) {
  return `${row.draft?.ticket ? "Draft ticket" : "Draft task"} · not created until you apply`;
}

/** Under the title, as on the card's row: "New task · Personal". */
function facts(row: ProposalRow) {
  return [row.verb, row.details].filter(Boolean).join(" · ");
}

/**
 * The draft's description (#433): every section, formatted, which the person can change, fold and
 * add to. Each change is saved with the proposal, so it's still there after a reload; nothing in
 * the workspace changes until Apply, which creates the task with the description as it is then.
 */
function DraftDescription({ proposal, row, onEditingChange }: { proposal: ProposalView; row: ProposalRow; onEditingChange?: (editing: boolean) => void }) {
  const { replaceProposal } = useAiChat();
  const introId = useId();
  const step = proposal.steps[row.index];
  const description = step?.kind === "create_task" ? (step.description ?? "") : "";

  async function save(next: string) {
    try {
      const response = await fetch(`/api/agent/proposals/${encodeURIComponent(proposal.id)}/draft`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ step: row.index, description: next }),
      });
      const body = (await response.json().catch(() => null)) as { proposal?: ProposalView | null; error?: string } | null;
      if (body?.proposal) replaceProposal(body.proposal, response.ok ? "Draft saved." : (body.error ?? ""));
      if (!response.ok) {
        toast.error(body?.error ?? "Could not save the draft. Try again in a moment.");
        return false;
      }
      return true;
    } catch {
      toast.error(OFFLINE_MESSAGE);
      return false;
    }
  }

  return (
    <TaskDescription
      description={description}
      canEdit
      onSave={save}
      variant="draft"
      headingLevel={3}
      introId={introId}
      onEditingChange={onEditingChange}
    />
  );
}

/**
 * A new task the AI proposed, as a draft over the page (#433): a ticket, or a task with the AI's
 * estimate (#434). From the AI bar's chat, and on the AI page below a computer's width, where it
 * isn't a column beside the chat (AiTicketDraftColumn). Full screen on a phone, with a back arrow.
 */
export function AiTicketDraft({
  proposal,
  row,
  open,
  onOpenChange,
}: {
  proposal: ProposalView;
  row: ProposalRow;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const editing = useRef(false);

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        hideClose
        // Escape while a section is being edited cancels that edit, and keeps the draft open.
        onEscapeKeyDown={(event) => {
          if (editing.current) event.preventDefault();
        }}
        className="gap-0 overflow-hidden bg-surface p-0 sm:max-w-[32.5rem]"
      >
        <div className="flex h-14 shrink-0 items-center gap-1 border-b border-line pl-1.5 pr-2 sm:pl-5">
          <SheetClose className={cn(closeButtonClass, "sm:hidden")} aria-label="Back to the chat">
            <ArrowLeft aria-hidden="true" className="h-5 w-5" />
          </SheetClose>
          <p className="min-w-0 flex-1 truncate text-xs font-medium text-muted">{kicker(row)}</p>
          <SheetClose className={cn(closeButtonClass, "max-sm:hidden")} aria-label="Close the draft">
            <X aria-hidden="true" className="h-4 w-4" />
          </SheetClose>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-6 pt-4 sm:px-6">
          <SheetTitle className={titleClass}>{row.title}</SheetTitle>
          <SheetDescription className={factsClass}>{facts(row)}</SheetDescription>
          <div className="mt-4">
            <DraftDescription
              proposal={proposal}
              row={row}
              onEditingChange={(now) => {
                editing.current = now;
              }}
            />
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-3 border-t border-line px-4 py-3 sm:px-5">
          <SheetClose className={cn(uiPrimaryButtonClass, "h-11 py-0 max-sm:flex-1 sm:h-9")}>
            <span className="sm:hidden">Back to the chat</span>
            <span className="max-sm:hidden">Back to the card</span>
          </SheetClose>
          <p className="text-xs text-muted max-sm:hidden">{CHANGES_GO_IN}</p>
        </div>
      </SheetContent>
    </Sheet>
  );
}

/**
 * The draft on the AI page on a computer (#551, design 2C): a column beside the chat, in the list
 * of chats' place, so the conversation, its card and the message box stay in use while the draft is
 * open. The keyboard moves into it as it opens, unless the message box has it (#609), where the
 * person may go on typing. Esc in the column closes it, as in the sheet, and so do its buttons; the
 * keyboard then goes back to what had it, such as Open draft.
 */
export function AiTicketDraftColumn({ proposal, step, onClose }: { proposal: ProposalView; step: number; onClose: () => void }) {
  const titleId = useId();
  const column = useRef<HTMLElement>(null);
  // The person's own today, for "Due today"; the column only renders in the browser, once opened.
  const today = formatTaskDayKey(new Date());
  const row = useMemo(() => proposalRows(proposal.steps, today).find((each) => each.index === step), [proposal.steps, today, step]);

  // Before the page paints, and before React takes the column off the page, so the keyboard never
  // lands on nothing in between.
  useLayoutEffect(() => {
    const element = column.current;
    const opener = document.activeElement;
    if (!(opener instanceof HTMLTextAreaElement)) element?.focus({ preventScroll: true });
    return () => {
      if (element?.contains(document.activeElement) && opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);

  if (!row) return null;
  return (
    <aside
      ref={column}
      aria-labelledby={titleId}
      tabIndex={-1}
      onKeyDown={(event) => {
        // Escape that the section being edited used, to cancel the edit, leaves the draft open.
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.preventDefault();
        onClose();
      }}
      // As wide as the design's 520 px where there's room, and never more than half the page.
      className="flex w-[clamp(20rem,50%,32.5rem)] shrink-0 flex-col border-l border-line bg-surface outline-none"
    >
      <div className="flex h-14 shrink-0 items-center gap-1 border-b border-line pl-5 pr-2">
        <p className="min-w-0 flex-1 truncate text-xs font-medium text-muted">{kicker(row)}</p>
        <button type="button" onClick={onClose} aria-label="Close the draft" title="Close the draft" className={closeButtonClass}>
          <X aria-hidden="true" className="h-4 w-4" />
        </button>
      </div>
      {/* relative: keeps the sections' hidden labels inside this scroller (#566). data-ai-answers: its
          text can be highlighted to copy, as the conversation's can, though the message box keeps the
          keyboard (#609). */}
      <div data-ai-answers="" className="relative min-h-0 flex-1 overflow-y-auto px-6 pb-6 pt-4">
        <h2 id={titleId} className={titleClass}>
          {row.title}
        </h2>
        <p className={factsClass}>{facts(row)}</p>
        <div className="mt-4">
          <DraftDescription proposal={proposal} row={row} />
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-3 border-t border-line px-5 py-3">
        <button type="button" onClick={onClose} className={cn(uiPrimaryButtonClass, "h-9 shrink-0 py-0")}>
          Back to the card
        </button>
        <p className="text-xs text-muted">{CHANGES_GO_IN}</p>
      </div>
    </aside>
  );
}
