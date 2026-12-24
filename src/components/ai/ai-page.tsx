"use client";

import {
  ChevronDown,
  ChevronLeft,
  Ellipsis,
  EyeOff,
  History,
  Maximize2,
  Minimize2,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Search,
  SquarePen,
  Trash2,
  Undo2,
} from "lucide-react";
import dynamic from "next/dynamic";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { AiChatList, KEPT_CHATS_TEXT } from "@/components/ai/ai-chat-list";
import { useAiChat, useAiDock } from "@/components/ai/ai-chat-provider";
import { AiComposer, AiFooter } from "@/components/ai/ai-composer";
import { AiNotice } from "@/components/ai/ai-notice";
import { AiPageDraftProvider, type AiPageDraft, type OpenDraft } from "@/components/ai/ai-page-draft";
import { AiSpark } from "@/components/ai/ai-spark";
import { AI_SUGGESTIONS } from "@/components/ai/ai-suggestions";
import { AiThread, AiThreadLoading } from "@/components/ai/ai-thread";
import { useFollowEnd } from "@/components/ai/use-follow-end";
import { MobileMenuButton } from "@/components/mobile-menu";
import { uiPrimaryButtonClass } from "@/components/ui";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ResizeHandle } from "@/components/ui/resize-handle";
import { keepToastsAbove } from "@/components/ui/toaster";
import { Tooltip } from "@/components/ui/tooltip";
import type { AgentStatus } from "@/lib/ai/chat";
import { allowanceLine } from "@/lib/ai/chat-client";
import type { ChatSummary } from "@/lib/ai/chat-history-core";
import type { AiDock } from "@/lib/ai/dock";
import { cn } from "@/lib/cn";
import { tabsChanged } from "@/lib/kept-pages";
import { AI_CHAT_LIST_COLLAPSED_COOKIE, AI_CHAT_LIST_LIMITS, AI_CHAT_LIST_WIDTH_COOKIE, savePanelCookies, shownWidth, type PanelSize } from "@/lib/panel-resize";
import { isAskAiShortcut } from "@/lib/shortcuts";
import { useWideScreen } from "@/lib/use-wide-screen";
import { openGuestSignup } from "@/lib/workspace-events";

// A new task's draft as the page's column (#551), with its Markdown renderer, which the card loads
// as soon as it holds a draft.
const AiTicketDraftColumn = dynamic(() => import("@/components/ai/ai-ticket-draft").then((module) => module.AiTicketDraftColumn), { ssr: false });

/**
 * The AI page for a guest (#458): what the assistant answers, and the sign-up pop-up, which opens on
 * arrival as if the AI had been clicked. Any question opens it again.
 */
function GuestAiPage() {
  useEffect(() => {
    // After this commit: the page's effects run before the app shell's, which listens for the event.
    const timer = window.setTimeout(() => openGuestSignup("ai"), 0);
    return () => window.clearTimeout(timer);
  }, []);

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      <h1 className="sr-only">AI</h1>
      {/* Phones and tablets have no bar above this page; its menu button sits here (#420). */}
      <div className="flex h-14 shrink-0 items-center border-b border-line pl-1.5 pr-1 lg:hidden">
        <MobileMenuButton className="mr-1 max-lg:h-11 max-lg:w-11" />
        <p className="text-[0.9375rem] font-semibold">AI</p>
      </div>
      <div className="m-auto flex w-full flex-col items-center gap-4 px-4 py-6 text-center sm:px-6">
        <AiSpark className="h-10 w-10" />
        <p className="text-[1.625rem] font-semibold leading-tight tracking-[-0.02em]">Ask AI Multi about your work</p>
        <p className="max-w-[28rem] text-sm text-muted">It answers from your tasks, calendar and projects. It needs a free account.</p>
        <ul className="grid w-full max-w-[32.5rem] gap-1.5">
          {AI_SUGGESTIONS.map(({ text, icon: Icon }) => (
            <li key={text}>
              <button
                type="button"
                onClick={() => openGuestSignup("ai")}
                className="flex w-full items-center gap-2.5 rounded-xl border border-line bg-surface px-3 py-2.5 text-left text-[0.84375rem] text-ink transition-colors hover:bg-surface-hover max-lg:min-h-11"
              >
                <Icon aria-hidden="true" className="h-4 w-4 shrink-0 text-muted" />
                {text}
              </button>
            </li>
          ))}
        </ul>
        <button type="button" onClick={() => openGuestSignup("ai")} className={cn(uiPrimaryButtonClass, "shine mt-1 font-semibold max-lg:min-h-11")}>
          Sign up free to use the AI
        </button>
      </div>
    </div>
  );
}

const iconButtonClass =
  "grid h-8 w-8 shrink-0 place-items-center rounded-lg text-muted transition-colors hover:bg-surface-hover hover:text-ink max-lg:h-11 max-lg:w-11";

// "AI bar: visible", "AI bar: minimized" or "AI bar: hidden" (Samuel, November 21), each with a line on where that leaves it.
const DOCK_TEXT: Record<AiDock, { label: string; about: string }> = {
  open: { label: "AI bar: visible", about: "The AI bar is at the bottom of every page." },
  minimized: { label: "AI bar: minimized", about: "The AI bar is a ✦ button at the bottom right of every page." },
  hidden: { label: "AI bar: hidden", about: "The AI bar is hidden from your pages." },
};

/**
 * Where the AI bar is (#308, round 3): a pill in the header that says so, with a gray ✦ while it's
 * hidden, and a menu to show it on every page again, minimize it or hide it. An icon on phones.
 */
function AiBarMenu({ compact = false }: { compact?: boolean }) {
  const { dock, setDock } = useAiDock();
  const text = DOCK_TEXT[dock];
  const hidden = dock === "hidden";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={compact ? text.label : undefined}
        title={compact ? text.label : undefined}
        className={cn(
          "outline-none focus-visible:ring-2 focus-visible:ring-accent data-[state=open]:bg-surface-hover",
          compact
            ? iconButtonClass
            : cn(
                "inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 text-[0.8125rem] font-medium transition-colors hover:bg-surface-hover",
                hidden ? "border-dashed border-line bg-canvas text-muted" : "border-line bg-surface text-ink",
              ),
        )}
      >
        <AiSpark muted={hidden} />
        {compact ? null : (
          <>
            {text.label}
            <ChevronDown aria-hidden="true" className="h-4 w-4 text-muted" />
          </>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuLabel className="whitespace-normal font-normal text-muted">{text.about}</DropdownMenuLabel>
        {hidden ? (
          <DropdownMenuItem onSelect={() => setDock("open")} className="font-semibold text-accent">
            <Undo2 />
            Show on every page
          </DropdownMenuItem>
        ) : (
          <>
            {dock === "minimized" ? (
              <DropdownMenuItem onSelect={() => setDock("open")}>
                <Maximize2 />
                Show the whole bar
              </DropdownMenuItem>
            ) : (
              <DropdownMenuItem onSelect={() => setDock("minimized")}>
                <Minimize2 />
                Minimize to a button
              </DropdownMenuItem>
            )}
            <DropdownMenuItem onSelect={() => setDock("hidden")}>
              <EyeOff />
              Hide from pages
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * A stored chat's ⋯ menu (#452; the round-2 canvas): Rename and Delete chat. Only for chats the
 * server has, and not while an answer is arriving.
 */
function ChatOptions() {
  const { current, busy, renameChat, deleteChat } = useAiChat();
  if (!current?.serverId) return null;
  const id = current.id;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label="Chat options"
        title="Chat options"
        disabled={busy}
        className={cn(iconButtonClass, "outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50 data-[state=open]:bg-surface-hover")}
      >
        <Ellipsis aria-hidden="true" className="h-4.5 w-4.5" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-48">
        <DropdownMenuItem onSelect={() => renameChat(id)}>
          <Pencil />
          Rename
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => deleteChat(id)} className="text-danger [&_svg]:text-danger">
          <Trash2 />
          Delete chat
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const railButtonClass =
  "grid h-9 w-9 shrink-0 place-items-center rounded-lg text-muted outline-none transition-colors hover:bg-surface-hover hover:text-ink focus-visible:ring-2 focus-visible:ring-accent";

/**
 * The AI page (#308, the classic layout picked on the round-3 canvas): the person's chats on the
 * left (their last 20, stored on the server, #452), in a list whose edge resizes from 220 to 360 px
 * like the sidebar's, or folds to a rail of icons (a click on the edge, its Collapse button, or a
 * drag past its narrowest), and the conversation in a 760 px column with one message box. A new
 * task's draft opens as a column beside the conversation, in the list's place, so the chat stays in
 * use (#551, design 2C). Phones show the conversation, the list full screen from the clock button,
 * and a draft full screen. The chat itself lives above the page (AiChatProvider in the root
 * layout), so a conversation stays while people look at the items it links to.
 */
export function AiPage({
  firstName,
  initialList,
  storedChats,
  initialStatus,
}: {
  firstName: string;
  initialList: PanelSize;
  storedChats: ChatSummary[];
  initialStatus: AgentStatus | null;
}) {
  const chat = useAiChat();
  const { enabled, chats, current, status, busy, opening, notice, announcement, listState, bring } = chat;
  const [list, setList] = useState<PanelSize>(initialList);
  const [showList, setShowList] = useState(false);
  const [query, setQuery] = useState("");
  const wide = useWideScreen();
  const [openDraft, setOpenDraft] = useState<OpenDraft | null>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const thread = useRef<HTMLDivElement>(null);
  // Whether the reader is at the end of the conversation, so new words keep it in view.
  const atEnd = useRef(true);

  // Before the page is painted, so its first frame has them (#777).
  useLayoutEffect(() => {
    if (initialStatus) bring(storedChats, initialStatus);
  }, [bring, storedChats, initialStatus]);

  // Ctrl J (Cmd J), which opens the AI bar's chat on other pages, puts the cursor in this page's box.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isAskAiShortcut(event) || document.querySelector('[role="dialog"][aria-modal="true"], [role="alertdialog"]')) return;
      event.preventDefault();
      composer.current?.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // New words, and the card of changes under an answer, keep the conversation scrolled to its end,
  // unless the reader has scrolled up (#536). The effect covers a chat swapped for one as tall.
  const { attach: followThread, onScroll: onScrollThread } = useFollowEnd(thread, atEnd, busy);
  const turns = current?.turns;
  useEffect(() => {
    const element = thread.current;
    if (element && atEnd.current) element.scrollTop = element.scrollHeight;
  }, [turns, notice.open]);

  // The open draft's proposal, while this chat holds it and it waits to be applied: another chat,
  // Apply and Cancel close the draft.
  const draftProposal = openDraft ? current?.turns?.find((turn) => turn.answer.proposal?.id === openDraft.proposalId)?.answer.proposal : undefined;
  if (openDraft && draftProposal?.state !== "pending") setOpenDraft(null);
  const draftValue = useMemo<AiPageDraft>(() => ({ open: openDraft, setOpen: setOpenDraft, column: wide }), [openDraft, wide]);
  // On a computer the page shows it, beside the conversation; below that, the card opens it as a sheet.
  const draftColumn =
    wide && openDraft && draftProposal?.state === "pending" && draftProposal.steps[openDraft.step]?.kind === "create_task"
      ? { proposal: draftProposal, step: openDraft.step }
      : null;

  const matches = query.trim() ? chats.filter((item) => item.title.toLowerCase().includes(query.trim().toLowerCase())) : chats;
  const allowance = allowanceLine(status);
  const title = current?.title ?? "New chat";
  const hasStoredChats = chats.some((item) => item.serverId);

  function startNewChat() {
    chat.newChat();
    setShowList(false);
    atEnd.current = true;
    composer.current?.focus();
  }

  // The edge, the Collapse button and the rail all land here; the server reads the cookies, so the
  // next visit starts the same way.
  function resizeList(next: PanelSize, done: boolean) {
    setList(next);
    if (!done) return;
    savePanelCookies(AI_CHAT_LIST_WIDTH_COOKIE, AI_CHAT_LIST_COLLAPSED_COOKIE, next);
    tabsChanged();
  }

  /** The rail's magnifier: the whole list again, with the cursor in its search. */
  function openListToSearch() {
    resizeList({ ...list, collapsed: false }, true);
    window.requestAnimationFrame(() => search.current?.focus());
  }

  const railed = list.collapsed;

  if (!enabled) return <GuestAiPage />;

  return (
    <div className="flex h-full min-h-0">
      <h1 className="sr-only">AI</h1>

      <section
        id="ai-chats"
        aria-labelledby="ai-chats-heading"
        className={cn(
          "relative min-h-0 w-full flex-col bg-canvas transition-[width] duration-200 data-[resizing]:transition-none lg:w-[var(--ai-chats-width)] lg:shrink-0 lg:border-r lg:border-line",
          // An open draft takes the list's place (design 2C); the list comes back as it was.
          draftColumn ? "hidden" : showList ? "flex" : "hidden lg:flex",
        )}
        style={{ "--ai-chats-width": `${shownWidth(list, AI_CHAT_LIST_LIMITS)}rem` } as CSSProperties}
      >
        <div className={cn("flex min-h-0 flex-1 flex-col overflow-hidden", railed && "lg:hidden")}>
          <div className="flex min-h-14 items-center gap-1.5 pb-2 pl-4 pr-2.5 pt-3 max-lg:pl-2">
            <button type="button" onClick={() => setShowList(false)} aria-label="Back to the chat" className={cn(iconButtonClass, "lg:hidden")}>
              <ChevronLeft aria-hidden="true" className="h-5 w-5" />
            </button>
            <h2 id="ai-chats-heading" className="min-w-0 flex-1 truncate text-[0.9375rem] font-semibold">
              Chats
            </h2>
            <button type="button" onClick={startNewChat} aria-label="New chat" title="New chat" className={iconButtonClass}>
              <SquarePen aria-hidden="true" className="h-4.5 w-4.5" />
            </button>
            {/* As the sidebar's Collapse by its logo: the list folds to its rail. Computers only. */}
            <button
              type="button"
              onClick={() => resizeList({ ...list, collapsed: true }, true)}
              aria-label="Collapse your chats"
              title="Collapse your chats"
              className={cn(iconButtonClass, "max-lg:hidden")}
            >
              <PanelLeftClose aria-hidden="true" className="h-4.5 w-4.5" />
            </button>
          </div>
          <label className="relative mx-2.5 mb-1 block">
            <span className="sr-only">Search chats</span>
            <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
            <input
              ref={search}
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search chats"
              className="w-full rounded-lg border border-line bg-surface py-1.5 pl-8 pr-3 text-[0.8125rem] leading-5 text-ink outline-none transition-colors placeholder:text-muted focus:border-accent focus:ring-2 focus:ring-accent/25 max-sm:text-base"
            />
          </label>
          <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3 pt-1">
            <AiChatList
              chats={matches}
              emptyText={chats.length ? "No chats match." : undefined}
              onOpen={(id) => {
                chat.openChat(id);
                setShowList(false);
                atEnd.current = true;
              }}
            />
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-2 pb-1 pt-3">
              <p className="text-xs text-muted">{KEPT_CHATS_TEXT}</p>
              {hasStoredChats && listState === "ready" ? (
                <button
                  type="button"
                  onClick={chat.deleteAllChats}
                  disabled={busy}
                  className="rounded-md text-xs font-semibold text-danger underline-offset-2 hover:underline disabled:opacity-50 max-lg:min-h-11"
                >
                  Delete all chats
                </button>
              ) : null}
            </div>
          </div>
        </div>

        {/* Folded on a computer: a 56 px rail like the sidebar's (ChatGPT and Claude fold their chats the same way). */}
        {railed ? (
          <div className="hidden min-h-0 flex-1 flex-col items-center gap-1 pt-3 lg:flex">
            <Tooltip content="Show your chats">
              <button type="button" onClick={() => resizeList({ ...list, collapsed: false }, true)} aria-label="Show your chats" className={cn(railButtonClass, "mb-1")}>
                <PanelLeftOpen aria-hidden="true" className="h-4.5 w-4.5" />
              </button>
            </Tooltip>
            <Tooltip content="New chat">
              <button type="button" onClick={startNewChat} aria-label="New chat" className={railButtonClass}>
                <SquarePen aria-hidden="true" className="h-4.5 w-4.5" />
              </button>
            </Tooltip>
            <Tooltip content="Search chats">
              <button type="button" onClick={openListToSearch} aria-label="Search chats" className={railButtonClass}>
                <Search aria-hidden="true" className="h-4.5 w-4.5" />
              </button>
            </Tooltip>
          </div>
        ) : null}

        <ResizeHandle
          label="Resize your chats"
          controls="ai-chats"
          size={list}
          limits={AI_CHAT_LIST_LIMITS}
          collapsedText="Icons only"
          onResize={resizeList}
          className="hidden lg:block"
        />
      </section>

      <section aria-label="Conversation" className={cn("min-w-0 flex-1 flex-col bg-surface", showList ? "hidden lg:flex" : "flex")}>
        <div className="flex h-14 shrink-0 items-center gap-0.5 border-b border-line pl-1.5 pr-1 sm:gap-2 lg:pl-5 lg:pr-3">
          {/* Phones and tablets have no bar above this page; its menu button sits here (#420). */}
          <MobileMenuButton className="mr-1 max-lg:h-11 max-lg:w-11 lg:hidden" />
          <p className="min-w-0 truncate text-[0.9375rem] font-semibold">
            <span className="lg:hidden">{current ? title : "AI"}</span>
            <span className="max-lg:hidden">{title}</span>
          </p>
          <ChatOptions />
          <span aria-hidden="true" className="flex-1" />
          <span className="max-lg:hidden">
            <AiBarMenu />
          </span>
          <span className="lg:hidden">
            <AiBarMenu compact />
          </span>
          <button type="button" onClick={() => setShowList(true)} aria-label="Your chats" title="Your chats" className={cn(iconButtonClass, "lg:hidden")}>
            <History aria-hidden="true" className="h-4.5 w-4.5" />
          </button>
          <button type="button" onClick={startNewChat} aria-label="New chat" title="New chat" className={cn(iconButtonClass, "lg:hidden")}>
            <SquarePen aria-hidden="true" className="h-4.5 w-4.5" />
          </button>
        </div>

        {/* relative: the conversation's hidden labels ("You:", "AI Multi:") are absolutely positioned, and
            they stay inside a scroller only if it's positioned. Otherwise they escaped it and stretched the
            main area below the screen: a second scrollbar beside this one, which scrolled the page away (#566). */}
        <div
          ref={followThread}
          data-follows-end=""
          data-ai-answers=""
          onScroll={onScrollThread}
          className="relative flex min-h-0 flex-1 flex-col overflow-y-auto"
        >
          {opening ? (
            <AiThreadLoading />
          ) : current?.turns?.length ? (
            <AiPageDraftProvider value={draftValue}>
              <AiThread turns={current.turns} busy={busy} onRetry={chat.retry} className="mx-auto w-full max-w-[47.5rem] px-4 pb-2 pt-6 sm:px-6" />
            </AiPageDraftProvider>
          ) : notice.open ? null : (
            <div className="m-auto flex w-full flex-col items-center gap-4 px-4 py-6 text-center sm:px-6">
              <AiSpark className="h-10 w-10" />
              <p className="text-[1.625rem] font-semibold leading-tight tracking-[-0.02em]">
                What do you want to get done<span className="max-lg:hidden">, {firstName}</span>?
              </p>
              <ul className="grid w-full max-w-[32.5rem] gap-1.5">
                {AI_SUGGESTIONS.map(({ text, icon: Icon }) => (
                  <li key={text}>
                    <button
                      type="button"
                      onClick={() => chat.ask(text)}
                      disabled={busy}
                      className="flex w-full items-center gap-2.5 rounded-xl border border-line bg-surface px-3 py-2.5 text-left text-[0.84375rem] text-ink transition-colors hover:bg-surface-hover disabled:opacity-60 max-lg:min-h-11"
                    >
                      <Icon aria-hidden="true" className="h-4 w-4 shrink-0 text-muted" />
                      {text}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {notice.open ? <AiNotice className={cn("mx-auto w-[calc(100%-2rem)] max-w-[44.5rem] sm:w-[calc(100%-3rem)]", current?.turns?.length ? "mb-3" : "my-auto")} /> : null}
        </div>

        {/* Toasts appear above the box and the line under it, not over Send (#597). */}
        <div ref={keepToastsAbove} className="mx-auto w-full max-w-[49rem] shrink-0 px-3 pt-1">
          <AiComposer ref={composer} />
          <AiFooter allowance={allowance} />
        </div>
      </section>

      {draftColumn ? (
        <AiTicketDraftColumn
          key={`${draftColumn.proposal.id}:${draftColumn.step}`}
          proposal={draftColumn.proposal}
          step={draftColumn.step}
          onClose={() => setOpenDraft(null)}
        />
      ) : null}

      {/* "Answering…", then the whole answer once it's in, rather than every streamed piece. */}
      <p role="status" className="sr-only">
        {announcement}
      </p>
    </div>
  );
}
