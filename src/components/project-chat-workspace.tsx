"use client";

import { ArrowDown, ChevronLeft, MessagesSquare, SendHorizontal } from "lucide-react";
import { ChangeEvent, DragEvent, Fragment, KeyboardEvent, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { AiDockSlot } from "@/components/ai/ai-dock";
import { useChatSearch } from "@/components/chats/chat-search";
import { ChatSearchPanel, Highlighted } from "@/components/chats/chat-search-panel";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { ComposerAttachmentTray, MessageAttachments } from "@/components/project-chat-files";
import { uiButtonClass, uiPrimaryButtonClass } from "@/components/ui";
import { GrowingTextarea } from "@/components/ui/growing-textarea";
import { keepToastsAbove } from "@/components/ui/toaster";
import { useUserTimeZone } from "@/components/user-time-zone";
import { formatFileSize } from "@/lib/attachments/display";
import {
  chatVersionOf,
  createChatChecks,
  sameChatMessages,
  type ChatCheckResult,
  type ChatMessageStamp,
} from "@/lib/chat-checks-core";
import { searchChat } from "@/lib/chat-search";
import { formatUnreadCount, messageWasEdited } from "@/lib/chats";
import { cn } from "@/lib/cn";
import { useLiveConnected } from "@/lib/live-updates";
import { ACCEPTED_FILE_TYPES, attachmentSizeLimit, MAX_FILES_PER_MESSAGE } from "@/lib/project-chat-attachment-validation";
import { CHAT_UPLOAD_KEEP_SECONDS } from "@/lib/project-chat-quota";
import { sendWithProgress } from "@/lib/send-with-progress";
import { sendsChatMessage } from "@/lib/shortcuts";
import { isPageIdle, onReturnRefresh } from "@/lib/use-page-activity";
import { formatInstant } from "@/lib/user-time";

type ProjectCommentAttachment = {
  id: string;
  fileName: string;
  originalName: string;
  fileType: string;
  fileSize: number;
  url: string;
  createdAt: string;
  /** Object URL of the local file while the message is still sending. */
  localUrl?: string;
};

type ProjectComment = {
  id: string;
  message: string;
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
  author: { name: string | null; email: string };
  attachments: ProjectCommentAttachment[];
};

type CurrentUser = {
  name: string | null;
  email: string;
};

type SelectedAttachment = {
  id: string;
  file: File;
  previewUrl: string;
};

type DirectUploadPlan = {
  clientId: string;
  strategy: "direct-s3";
  uploadId: string;
  uploadUrl: string;
  uploadMethod: "PUT";
  uploadHeaders: Record<string, string>;
  expiresAt: string;
};

type AttachmentUploadPlan = { clientId: string; strategy: "multipart"; provider: string } | DirectUploadPlan;

/** A file on its way straight to storage, or there. Its message can bring it along by this ID until `keptUntil`. */
type AttachmentUpload = { id: string; keptUntil: number; arrived: boolean; arrival: Promise<void> };

/** What became of a message: it's sent, or why not, with the uploads that the server can't use any more. */
type SendResult = { sent: ProjectComment } | { sent: null; error: string; unusableUploadIds: string[] };

// The message box grows with its text, like WhatsApp's (GrowingTextarea): up to 6 lines on a phone
// and 10 on wider screens, never past 40% of the screen's height, then it scrolls. Phones get 16px
// text, so iOS doesn't zoom in when the box is tapped. One line is as tall as the round buttons
// beside it: 24px + 12px on a phone, 20px + 12px from sm.
const COMPOSER_TEXT_CLASS =
  "max-h-[min(calc(6lh+0.75rem),40dvh)] px-1 py-1.5 text-base sm:max-h-[min(calc(10lh+0.75rem),40dvh)] sm:text-sm";
// From this width (in rem) search's results sit beside the chat; a narrower chat shows them in its place (#409).
const WIDE_SEARCH_REM = 52;
// While the AI floats over the thread, above the message box (AiDockSlot), the thread keeps room at its
// end, so the latest message never sits under the ✦ or the AI bar, and the button back to the latest
// message waits above the ✦, on its line. Both grow as the bar does with a long message (--ai-bar-grow, #569).
const ROOM_FOR_AI_CLASS =
  "group-has-[[data-ai-slot]>*]/chat:pb-[calc(6rem+var(--ai-bar-grow,0px))] group-has-[[data-ai-slot]>*]/chat:scroll-pb-[calc(6rem+var(--ai-bar-grow,0px))]";
const ABOVE_AI_CLASS =
  "group-has-[[data-ai-slot]>*]/chat:mb-[calc(5.75rem+var(--ai-bar-grow,0px))] group-has-[[data-ai-slot]>*]/chat:mr-5 lg:group-has-[[data-ai-slot]>*]/chat:mr-8";

function prefersReducedMotion() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Scrolls the thread so a message sits in its middle, without moving the page around it. */
function scrollMessageIntoThread(thread: HTMLElement | null, id: string, smooth: boolean) {
  const element = document.getElementById(`comment-${id}`);
  if (!thread || !element) return;
  const offset = element.getBoundingClientRect().top - thread.getBoundingClientRect().top;
  const top = thread.scrollTop + offset - Math.max(16, (thread.clientHeight - element.offsetHeight) / 2);
  thread.scrollTo({ top: Math.max(0, top), behavior: smooth && !prefersReducedMotion() ? "smooth" : "auto" });
}

/** "Oct 29, 5:13 PM" in the reader's zone, short enough for a phone; the full date and time show on hover. */
function formatMessageTime(iso: string, timeZone: string | null) {
  return formatInstant(iso, timeZone, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

/** Whether a key press in a message box sends the message or saves the edit (#303). */
function sendsOnKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
  return sendsChatMessage(event.nativeEvent, window.matchMedia("(pointer: coarse)").matches);
}

function PinIcon({
  filled = false,
  className = "h-3.5 w-3.5",
}: {
  filled?: boolean;
  className?: string;
}) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 20 20"
      fill={filled ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth="1.7"
      className={className}
    >
      <path
        d="M6.75 3.25h6.5l-1.1 5.1 2.35 2.35v1.05H10.8L10 17l-.8-5.25H5.5V10.7l2.35-2.35-1.1-5.1Z"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function PaperclipIcon({ className = "h-5 w-5" }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      className={className}
    >
      <path
        d="m7.25 10.75 4.7-4.7a2.35 2.35 0 0 1 3.32 3.32l-5.55 5.55a4 4 0 0 1-5.66-5.66l5.75-5.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function ProjectChatWorkspace({
  projectId,
  apiBase = `/api/projects/${projectId}`,
  allowAttachments = true,
  placeholder = "Type here",
  emptyText = { title: "Start the project conversation.", description: "Post a kickoff update, decision, blocker, or handoff." },
  composerNotice,
  initialComments,
  currentUser,
  attachmentsDisabledMessage,
  newSince,
  framed = true,
}: {
  /** The project whose chat this is; its files load through it. A direct chat has none. */
  projectId?: string;
  /** Where the chat's messages live: the project's by default, /api/direct-chats/<userId> for a direct chat (#387). */
  apiBase?: string;
  /** Direct chats are text only (#387): no attach button, and dropped files are ignored. */
  allowAttachments?: boolean;
  placeholder?: string;
  /** What an empty chat says (#421): a project's by default; a direct chat says who can read it. */
  emptyText?: { title: string; description: string };
  /** Shown in place of the message box when nothing can be sent here, such as a direct chat with someone you no longer share a project with. */
  composerNotice?: string;
  initialComments: ProjectComment[];
  currentUser: CurrentUser;
  /** Shown instead of accepting files when this user can't upload. */
  attachmentsDisabledMessage?: string;
  /** When the user last read this chat: a "New messages" line goes above the first later message from someone else. */
  newSince?: string;
  /** A card frame from sm up, for a chat on its own page; off where a pane already frames it (the Chats page). */
  framed?: boolean;
}) {
  const [comments, setComments] = useState(initialComments);
  const currentUserEmail = currentUser.email;
  const timeZone = useUserTimeZone();
  // Fixed when the chat opens, so the line stays put while the user replies.
  const [firstNewCommentId] = useState(() => {
    if (!newSince) return null;
    const since = Date.parse(newSince);
    return (
      initialComments.find(
        (comment) => Date.parse(comment.createdAt) > since && comment.author.email !== currentUser.email,
      )?.id ?? null
    );
  });
  const [message, setMessage] = useState("");
  const [selectedAttachments, setSelectedAttachments] = useState<
    SelectedAttachment[]
  >([]);
  const [error, setError] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [editingCommentId, setEditingCommentId] = useState<string | null>(null);
  const [editMessage, setEditMessage] = useState("");
  const [deleteTargetId, setDeleteTargetId] = useState<string | null>(null);
  const [mutatingCommentId, setMutatingCommentId] = useState<string | null>(
    null,
  );
  // Upload progress (0 to 1) of the message being sent, by pending attachment id.
  const [uploadProgress, setUploadProgress] = useState<Record<string, number>>(
    {},
  );
  const threadRef = useRef<HTMLDivElement | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  // The uploads of the files in the message box, by attachment id. A message that couldn't be sent is back in the box, and
  // its next try brings these along instead of uploading every file again (#764).
  const uploadsRef = useRef(new Map<string, AttachmentUpload>());
  // Whether the reader is at the bottom of the thread; only then do new messages scroll it.
  const nearBottomRef = useRef(true);
  // The thread's position at its last scroll, to tell the reader scrolling up from the thread getting shorter.
  const lastScrollTopRef = useRef(0);
  // The server's version for the messages its last answer described, sent while they're still what's shown.
  const syncedRef = useRef<{ version: string; messages: ChatMessageStamp[] } | null>(null);
  // The checks for teammates' messages: typing and sending bring the next one closer (#287).
  const checksRef = useRef<ReturnType<typeof createChatChecks> | null>(null);
  // While the browser's live-updates socket is connected (#496), teammates' changes come as hints, which refresh
  // the page and check this chat through `onReturnRefresh` below, so the timed checks stop.
  const live = useLiveConnected();
  const liveRef = useRef(live);
  const busyRef = useRef(false);
  const commentsRef = useRef(comments);
  const rootRef = useRef<HTMLDivElement | null>(null);

  // Scrolled up the thread: a button back to the latest message, counting what others wrote meanwhile.
  const awayRef = useRef(false);
  const [awayFromLatest, setAwayFromLatest] = useState(false);
  const [unseen, setUnseen] = useState(0);

  // Search inside this chat (#409): the header's button opens it. Results come newest first.
  const search = useChatSearch();
  const searchOpen = Boolean(search?.open);
  const [query, setQuery] = useState("");
  const searchedQuery = useDeferredValue(query);
  const results = useMemo(() => (searchOpen ? searchChat(comments, searchedQuery) : []), [comments, searchOpen, searchedQuery]);
  const resultById = useMemo(() => new Map(results.map((result) => [result.id, result])), [results]);
  const commentById = useMemo(() => new Map(comments.map((comment) => [comment.id, comment])), [comments]);
  // The result picked for this query: at first the newest match, the one closest to the bottom.
  // It stays put when later messages match too.
  const [picked, setPicked] = useState<{ query: string; id: string | null }>({ query: "", id: null });
  if (searchOpen && picked.query !== searchedQuery) setPicked({ query: searchedQuery, id: results[0]?.id ?? null });
  const activeId = picked.id && resultById.has(picked.id) ? picked.id : (results[0]?.id ?? null);
  // A wide chat shows the results beside it; a narrow one shows them in its place, then the chat at the one picked.
  const [wide, setWide] = useState(false);
  const [narrowView, setNarrowView] = useState<"results" | "chat">("results");
  const [searchWasOpen, setSearchWasOpen] = useState(searchOpen);
  if (searchWasOpen !== searchOpen) {
    setSearchWasOpen(searchOpen);
    setNarrowView("results");
    if (!searchOpen) setQuery("");
  }
  const resultsCoverChat = searchOpen && !wide && narrowView === "results";
  const chatShowsResult = searchOpen && (wide || narrowView === "chat");

  useEffect(() => {
    busyRef.current = isSubmitting || mutatingCommentId !== null;
  }, [isSubmitting, mutatingCommentId]);

  useEffect(() => {
    commentsRef.current = comments;
  }, [comments]);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const observer = new ResizeObserver(([entry]) => {
      const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      setWide(entry.contentRect.width >= WIDE_SEARCH_REM * rem);
    });
    observer.observe(root);
    return () => observer.disconnect();
  }, []);

  // The picked result's message, in the middle of the thread. A narrow chat jumps there when it comes back.
  useEffect(() => {
    if (chatShowsResult && activeId) scrollMessageIntoThread(threadRef.current, activeId, wide);
  }, [activeId, chatShowsResult, wide]);

  useEffect(() => {
    const ownMessageSending = comments.at(-1)?.id.startsWith("pending-");
    if (nearBottomRef.current || ownMessageSending) {
      messagesEndRef.current?.scrollIntoView({ block: "end" });
    }
  }, [comments]);

  // The thread gets shorter as the message box grows; a reader at the bottom stays at the latest message.
  useEffect(() => {
    const thread = threadRef.current;
    if (!thread) return;
    const observer = new ResizeObserver(() => {
      if (nearBottomRef.current) thread.scrollTop = thread.scrollHeight;
    });
    observer.observe(thread);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    liveRef.current = live;
    checksRef.current?.setLive(live);
  }, [live]);

  // Picks up teammates' messages, edits, deletes and pins while the chat is open: every 7 seconds while
  // something happens, then less often while it's quiet, down to every 30 (#287). Each check calls a Vercel
  // function, whose CPU time Hobby caps, and wakes the database. While the live-updates socket is connected,
  // a hint brings the check instead (#496).
  useEffect(() => {
    let stopped = false;

    async function check(): Promise<ChatCheckResult> {
      // Nobody reading for ten minutes: skip the checks, so the database can sleep. Coming back checks at once
      // when the app shell's one question finds anything changed meanwhile, and at the usual pace otherwise.
      if (document.visibilityState !== "visible" || busyRef.current || isPageIdle()) return "skipped";
      const shown = commentsRef.current.filter((comment) => !comment.id.startsWith("pending-"));
      // While the version matches the server's, the answer is a few bytes instead of every message. It's
      // worked out here for what the page brought and what the reader just sent, so neither needs a download.
      const synced = syncedRef.current;
      const version = synced && sameChatMessages(synced.messages, shown) ? synced.version : chatVersionOf(shown);
      const res = await fetch(`${apiBase}/comments?version=${encodeURIComponent(version)}`, { cache: "no-store" });
      if (stopped) return "skipped";
      if (!res.ok) return "quiet";
      const data = (await res.json()) as { version: string; changed: boolean; comments?: ProjectComment[] };
      // Skip the update if a send or edit started meanwhile; the next check catches up.
      if (stopped || busyRef.current) return "skipped";
      const fresh = data.changed ? data.comments : undefined;
      syncedRef.current = { version: data.version, messages: fresh ?? shown };
      if (!fresh || sameChatMessages(shown, fresh)) return "quiet";
      if (!nearBottomRef.current) {
        const known = new Set(commentsRef.current.map((comment) => comment.id));
        const arrived = fresh.filter((comment) => !known.has(comment.id) && comment.author.email !== currentUserEmail).length;
        if (arrived) setUnseen((count) => count + arrived);
      }
      setComments((prev) => [...fresh, ...prev.filter((comment) => comment.id.startsWith("pending-"))]);
      // The reader is looking at the chat, so what just arrived counts as read (SIDE-03).
      void fetch(`${apiBase}/chat-read`, { method: "POST" }).catch(() => undefined);
      return "new";
    }

    const checks = createChatChecks(check, {
      now: () => Date.now(),
      setTimeout: (callback, ms) => window.setTimeout(callback, ms),
      clearTimeout: (handle) => window.clearTimeout(handle as number),
    });
    checksRef.current = checks;
    checks.start();
    checks.setLive(liveRef.current);
    const stopListening = onReturnRefresh(() => checks.checkNow());
    return () => {
      stopped = true;
      checks.stop();
      if (checksRef.current === checks) checksRef.current = null;
      stopListening();
    };
  }, [apiBase, currentUserEmail]);

  function addFiles(fileList: FileList | File[]) {
    if (!allowAttachments) return;
    const nextFiles = Array.from(fileList).filter((file) => file.size > 0);
    if (nextFiles.length === 0) return;

    if (attachmentsDisabledMessage) {
      setError(attachmentsDisabledMessage);
      return;
    }

    const availableSlots = MAX_FILES_PER_MESSAGE - selectedAttachments.length;
    if (availableSlots <= 0) {
      setError(
        `You can attach up to ${MAX_FILES_PER_MESSAGE} files per message.`,
      );
      return;
    }

    const oversized = nextFiles.find((file) => file.size > attachmentSizeLimit(file));
    if (oversized) {
      setError(
        `${oversized.name} is ${formatFileSize(oversized.size)} and exceeds the ${formatFileSize(attachmentSizeLimit(oversized))} limit for this file type.`,
      );
      return;
    }

    setError("");
    setSelectedAttachments((prev) => [
      ...prev,
      ...nextFiles.slice(0, availableSlots).map((file) => ({
        id: `${file.name}-${file.lastModified}-${crypto.randomUUID()}`,
        file,
        previewUrl: URL.createObjectURL(file),
      })),
    ]);

    if (nextFiles.length > availableSlots) {
      setError(
        `Only ${availableSlots} more file${availableSlots === 1 ? "" : "s"} could be added.`,
      );
    }
  }

  function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    if (event.target.files) addFiles(event.target.files);
    event.target.value = "";
  }

  function removeSelectedAttachment(id: string) {
    setSelectedAttachments((prev) => {
      const attachment = prev.find((item) => item.id === id);
      if (attachment) URL.revokeObjectURL(attachment.previewUrl);
      return prev.filter((item) => item.id !== id);
    });
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setIsDragging(false);
    if (event.dataTransfer.files.length > 0) addFiles(event.dataTransfer.files);
  }

  async function prepareAttachmentUploads(attachments: SelectedAttachment[]) {
    if (attachments.length === 0) return new Map<string, AttachmentUploadPlan>();

    const res = await fetch(`${apiBase}/attachments/uploads`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        files: attachments.map((attachment) => ({
          clientId: attachment.id,
          name: attachment.file.name,
          type: attachment.file.type,
          size: attachment.file.size,
        })),
      }),
    });

    if (!res.ok) {
      const data = (await res.json().catch(() => null)) as {
        error?: string;
      } | null;
      throw new Error(data?.error || "Could not prepare attachment upload.");
    }

    const data = (await res.json()) as { files?: AttachmentUploadPlan[] };
    return new Map((data.files || []).map((plan) => [plan.clientId, plan]));
  }

  function reportProgress(attachments: SelectedAttachment[], fraction: number) {
    setUploadProgress((prev) => {
      const next = { ...prev };
      for (const attachment of attachments) next[`pending-${attachment.id}`] = fraction;
      return next;
    });
  }

  /** Uploads a file straight to storage, and remembers it for the next try at its message, unless it fails. */
  function startUpload(attachment: SelectedAttachment, plan: DirectUploadPlan, keptUntil: number) {
    const uploads = uploadsRef.current;
    const arrival = sendWithProgress(
      plan.uploadUrl,
      { method: plan.uploadMethod, headers: plan.uploadHeaders, body: attachment.file },
      (fraction) => reportProgress([attachment], fraction),
    ).then((res) => {
      if (!res.ok) throw new Error(`Could not upload ${attachment.file.name}. Try again in a moment.`);
    });
    const upload: AttachmentUpload = { id: plan.uploadId, keptUntil, arrived: false, arrival };
    uploads.set(attachment.id, upload);
    void arrival.then(
      () => {
        upload.arrived = true;
        reportProgress([attachment], 1);
      },
      () => {
        if (uploads.get(attachment.id) === upload) uploads.delete(attachment.id);
      },
    );
    return upload;
  }

  /**
   * Uploads the files that go straight to storage. Answers their uploads' IDs, and the files that go with the message
   * instead. A file that an earlier try uploaded isn't uploaded again, and one it's still uploading is waited for.
   */
  async function uploadAttachments(attachments: SelectedAttachment[]) {
    const now = Date.now();
    // A copy: one from an earlier try that fails from here on is forgotten, but it has to stop this try too, or the message
    // would go without its file.
    const uploads = new Map([...uploadsRef.current].filter(([, upload]) => upload.keptUntil > now));
    reportProgress(attachments.filter(({ id }) => uploads.get(id)?.arrived), 1);

    const missing = attachments.filter(({ id }) => !uploads.has(id));
    const plans = await prepareAttachmentUploads(missing);
    const direct: { attachment: SelectedAttachment; plan: DirectUploadPlan }[] = [];
    const withMessage: SelectedAttachment[] = [];
    for (const attachment of missing) {
      const plan = plans.get(attachment.id);
      if (!plan) throw new Error("Could not prepare attachment upload.");
      if (plan.strategy === "direct-s3") direct.push({ attachment, plan });
      else withMessage.push(attachment);
    }
    // All files at once.
    for (const { attachment, plan } of direct) {
      uploads.set(attachment.id, startUpload(attachment, plan, now + CHAT_UPLOAD_KEEP_SECONDS * 1000));
    }

    const ofMessage = attachments.flatMap(({ id }) => uploads.get(id) ?? []);
    await Promise.all(ofMessage.map(({ arrival }) => arrival));
    return { uploadIds: ofMessage.map(({ id }) => id), withMessage };
  }

  /** One try at a message: its files, then the message. It forgets the uploads that the server can't use any more. */
  async function trySending(text: string, attachments: SelectedAttachment[]): Promise<SendResult> {
    const { uploadIds, withMessage } = await uploadAttachments(attachments);

    let res: Response;
    if (withMessage.length > 0) {
      const formData = new FormData();
      formData.append("message", text);
      if (uploadIds.length > 0) {
        formData.append("preparedAttachmentIds", JSON.stringify(uploadIds));
      }
      withMessage.forEach((attachment) => formData.append("attachments", attachment.file));
      res = await sendWithProgress(
        `${apiBase}/comments`,
        { method: "POST", body: formData },
        (fraction) => reportProgress(withMessage, fraction),
      );
    } else {
      res = await fetch(`${apiBase}/comments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: text, preparedAttachmentIds: uploadIds }),
      });
    }
    if (res.ok) return { sent: (await res.json()) as ProjectComment };

    const data = (await res.json().catch(() => null)) as { error?: string; unusableUploadIds?: string[] } | null;
    const unusableUploadIds = data?.unusableUploadIds ?? [];
    for (const [attachmentId, { id }] of uploadsRef.current) {
      if (unusableUploadIds.includes(id)) uploadsRef.current.delete(attachmentId);
    }
    return { sent: null, error: data?.error || "Could not send message.", unusableUploadIds };
  }

  async function sendMessage() {
    const trimmed = message.trim();
    if (!trimmed && selectedAttachments.length === 0) {
      setError(allowAttachments ? "Add a message or attach at least one file." : "Write a message first.");
      return;
    }

    const now = new Date().toISOString();
    const optimisticAttachments: ProjectCommentAttachment[] =
      selectedAttachments.map((attachment) => ({
        id: `pending-${attachment.id}`,
        fileName: attachment.file.name,
        originalName: attachment.file.name,
        fileType: attachment.file.type || "application/octet-stream",
        fileSize: attachment.file.size,
        url: attachment.previewUrl,
        localUrl: attachment.previewUrl,
        createdAt: now,
      }));

    const optimisticComment: ProjectComment = {
      id: `pending-${Date.now()}`,
      message: trimmed,
      createdAt: now,
      pinned: false,
      updatedAt: now,
      author: currentUser,
      attachments: optimisticAttachments,
    };

    const attachmentsToSend = [...selectedAttachments];

    checksRef.current?.activity();
    setIsSubmitting(true);
    setError("");
    setMessage("");
    setSelectedAttachments([]);
    setUploadProgress({});
    setComments((prev) => [...prev, optimisticComment]);

    try {
      const uploadedBefore = new Set([...uploadsRef.current.values()].filter(({ arrived }) => arrived).map(({ id }) => id));
      let result = await trySending(trimmed, attachmentsToSend);
      // The server can't use uploads from an earlier try any more, for example after their hour: upload those files again and
      // send the message after all. Not when one is from this try, though: it took too long, and would again.
      if (!result.sent && result.unusableUploadIds.length > 0 && result.unusableUploadIds.every((id) => uploadedBefore.has(id))) {
        result = await trySending(trimmed, attachmentsToSend);
      }
      if (!result.sent) throw new Error(result.error);

      const created = result.sent;
      setComments((prev) =>
        prev.map((comment) =>
          comment.id === optimisticComment.id ? created : comment,
        ),
      );
      attachmentsToSend.forEach((attachment) => {
        uploadsRef.current.delete(attachment.id);
        URL.revokeObjectURL(attachment.previewUrl);
      });
    } catch (error) {
      setComments((prev) =>
        prev.filter((comment) => comment.id !== optimisticComment.id),
      );
      setMessage(trimmed);
      setSelectedAttachments(attachmentsToSend);
      setError(error instanceof Error ? error.message : "Could not send message.");
    } finally {
      setIsSubmitting(false);
      setUploadProgress({});
    }
  }

  function startEditing(comment: ProjectComment) {
    setEditingCommentId(comment.id);
    setEditMessage(comment.message);
    setError("");
  }

  function cancelEditing() {
    setEditingCommentId(null);
    setEditMessage("");
  }

  async function saveEditedMessage(comment: ProjectComment) {
    const trimmed = editMessage.trim();
    if (!trimmed && comment.attachments.length === 0) {
      setError("Edited message cannot be empty unless it has attachments.");
      return;
    }

    const previousComments = comments;
    const optimisticUpdatedAt = new Date().toISOString();
    setMutatingCommentId(comment.id);
    setError("");
    setEditingCommentId(null);
    setComments((prev) =>
      prev.map((item) =>
        item.id === comment.id
          ? { ...item, message: trimmed, updatedAt: optimisticUpdatedAt }
          : item,
      ),
    );

    try {
      const res = await fetch(
        `${apiBase}/comments/${comment.id}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message: trimmed }),
        },
      );

      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        setComments(previousComments);
        setEditingCommentId(comment.id);
        setEditMessage(comment.message);
        setError(data?.error || "Could not edit message.");
        return;
      }

      const updated = (await res.json()) as ProjectComment;
      setComments((prev) =>
        prev.map((item) => (item.id === updated.id ? updated : item)),
      );
      setEditMessage("");
    } finally {
      setMutatingCommentId(null);
    }
  }

  async function deleteMessage() {
    if (!deleteTargetId) return;
    const commentId = deleteTargetId;
    const previousComments = comments;

    setMutatingCommentId(commentId);
    setDeleteTargetId(null);
    setError("");
    setComments((prev) => prev.filter((comment) => comment.id !== commentId));

    try {
      const res = await fetch(
        `${apiBase}/comments/${commentId}`,
        { method: "DELETE" },
      );

      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        setComments(previousComments);
        setError(data?.error || "Could not delete message.");
      }
    } finally {
      setMutatingCommentId(null);
    }
  }

  const pinnedComments = comments
    .filter((comment) => comment.pinned && !comment.id.startsWith("pending-"))
    .sort(
      (a, b) =>
        new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
    )
    .slice(0, 3);

  function jumpToComment(commentId: string) {
    scrollMessageIntoThread(threadRef.current, commentId, true);
  }

  function jumpToLatest() {
    const thread = threadRef.current;
    if (!thread) return;
    // From here new messages keep the thread at the bottom, as they do for a reader who's there.
    nearBottomRef.current = true;
    setUnseen(0);
    thread.scrollTo({ top: thread.scrollHeight, behavior: prefersReducedMotion() ? "auto" : "smooth" });
  }

  function moveSearchSelection(step: 1 | -1) {
    if (!results.length) return;
    const index = Math.max(0, results.findIndex((result) => result.id === activeId));
    const next = results[Math.min(results.length - 1, Math.max(0, index + step))];
    setPicked({ query: searchedQuery, id: next.id });
  }

  function pickSearchResult(id: string) {
    setPicked({ query: searchedQuery, id });
    if (!wide) {
      setNarrowView("chat");
      // On a phone the keyboard goes away, so the chat gets the whole screen.
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    } else if (id === activeId) {
      // Picking the selected result again brings its message back into view.
      scrollMessageIntoThread(threadRef.current, id, true);
    }
  }

  async function togglePinned(comment: ProjectComment) {
    const previousComments = comments;
    const nextPinned = !comment.pinned;

    setMutatingCommentId(comment.id);
    setError("");
    setComments((prev) =>
      prev.map((item) =>
        item.id === comment.id ? { ...item, pinned: nextPinned } : item,
      ),
    );

    try {
      const res = await fetch(
        `${apiBase}/comments/${comment.id}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ pinned: nextPinned }),
        },
      );

      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        setComments(previousComments);
        setError(data?.error || "Could not update pinned message.");
        return;
      }

      const updated = (await res.json()) as ProjectComment;
      setComments((prev) =>
        prev.map((item) => (item.id === updated.id ? updated : item)),
      );
    } finally {
      setMutatingCommentId(null);
    }
  }

  // Send turns teal once there's text or a file to send (#419).
  const canSend = message.trim().length > 0 || selectedAttachments.length > 0;

  return (
    <>
      {/* On phones the chat runs edge to edge; the card frame starts at sm. Rows: pinned messages,
          the thread, the message box; search's results take a second column on a wide chat (#409).
          On a narrow one they cover the chat, which stays laid out (keeping its place) but out of reach. */}
      <div
        ref={rootRef}
        className={cn(
          "group/chat relative grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_auto] grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden border-zinc-200 bg-white shadow-zinc-200/70 dark:border-zinc-800 dark:bg-zinc-950 dark:shadow-none",
          framed && "sm:rounded-2xl sm:border sm:shadow-xl",
        )}
      >
        {pinnedComments.length > 0 ? (
          <section
            inert={resultsCoverChat}
            className="col-start-1 row-start-1 bg-white/95 px-3 py-2 dark:bg-zinc-950 sm:px-6 sm:py-3"
            aria-label="Pinned messages"
          >
            <div className="mx-auto max-w-5xl rounded-2xl bg-amber-50/80 p-2.5 ring-1 ring-amber-200/70 dark:bg-amber-950/20 dark:ring-amber-900/60 sm:p-3">
              <div className="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.16em] text-amber-700 dark:text-amber-300">
                <PinIcon filled className="h-3.5 w-3.5" />
                Pinned messages
              </div>
              {/* One row on phones that scrolls sideways, instead of three stacked cards. */}
              <div className="flex gap-2 overflow-x-auto md:grid md:grid-cols-3 md:overflow-visible">
                {pinnedComments.map((comment) => (
                  <button
                    key={comment.id}
                    type="button"
                    onClick={() => jumpToComment(comment.id)}
                    className="w-56 min-w-0 shrink-0 rounded-xl bg-white/85 px-3 py-2 text-left text-sm shadow-sm transition hover:-translate-y-0.5 hover:bg-white dark:bg-zinc-900/80 dark:hover:bg-zinc-900 md:w-auto"
                  >
                    <span className="block truncate font-medium text-zinc-900 dark:text-zinc-100">
                      {comment.author.name || comment.author.email}
                    </span>
                    <span className="mt-1 block truncate text-xs text-zinc-600 dark:text-zinc-300">
                      {comment.message ||
                        `${comment.attachments.length} attachment${comment.attachments.length === 1 ? "" : "s"}`}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          </section>
        ) : null}

        <div
          ref={threadRef}
          inert={resultsCoverChat}
          className={cn("col-start-1 row-start-2 min-h-0 overflow-y-auto bg-zinc-100/60 px-3 py-3 dark:bg-zinc-950 sm:px-6 sm:py-4 lg:px-8", ROOM_FOR_AI_CLASS)}
          onScroll={(event) => {
            const element = event.currentTarget;
            const distance = element.scrollHeight - element.scrollTop - element.clientHeight;
            const nearBottom = distance < 120;
            // Only scrolling up leaves the bottom. Browsers report a scroll in the next frame, before the
            // observer above runs, so a report can measure a thread that the message box has just made
            // shorter and that the observer hasn't scrolled yet (#377).
            if (nearBottom || element.scrollTop < lastScrollTopRef.current) nearBottomRef.current = nearBottom;
            lastScrollTopRef.current = element.scrollTop;
            // Half a screen or more up, the jump-to-latest button shows (#409).
            const away = distance > Math.max(240, element.clientHeight / 2);
            if (away !== awayRef.current) {
              awayRef.current = away;
              setAwayFromLatest(away);
            }
            if (!away && unseen) setUnseen(0);
          }}
        >
          {/* An empty chat centers its hint in the space instead of hanging it from the top. */}
          <div className={cn("mx-auto flex max-w-5xl flex-col gap-3 sm:gap-4", comments.length === 0 && "min-h-full justify-center")}>
            {comments.length === 0 ? (
              // No card (#421, design 2B): a chat icon that floats, the same teal tile as "Pick a chat" on
              // the Chats page, with a ring that grows from it and fades, then one line on what goes here.
              <div className="grid justify-items-center text-center">
                <span aria-hidden="true" className="relative mb-3.5 h-12 w-12 sm:h-13 sm:w-13">
                  <span className="absolute inset-0 animate-[chat-empty-ring_3.2s_ease-out_infinite] rounded-[0.875rem] border-2 border-accent motion-reduce:hidden motion-reduce:animate-none" />
                  <span className="absolute inset-0 grid animate-[chat-empty-float_3.2s_ease-in-out_infinite] place-items-center rounded-[0.875rem] bg-accent-soft text-accent motion-reduce:animate-none">
                    <MessagesSquare className="h-5.5 w-5.5" />
                  </span>
                </span>
                <p className="text-base font-bold text-ink">{emptyText.title}</p>
                <p className="mt-0.5 max-w-[17rem] text-balance text-sm text-muted sm:max-w-[22.5rem]">{emptyText.description}</p>
              </div>
            ) : (
              comments.map((comment) => {
                const isPending = comment.id.startsWith("pending-");
                const isOwnMessage =
                  comment.author.email === currentUser.email && !isPending;
                const isEditing = editingCommentId === comment.id;
                const isMutating = mutatingCommentId === comment.id;
                // Search (#409): every match is marked; the picked result's message is outlined too.
                const match = resultById.get(comment.id);
                const isSearchPick = searchOpen && comment.id === activeId;

                return (
                  <Fragment key={comment.id}>
                  {comment.id === firstNewCommentId ? (
                    <div role="separator" aria-label="New messages" className="flex items-center gap-3 text-xs font-bold text-accent">
                      <span aria-hidden="true" className="h-px flex-1 bg-accent" />
                      New messages
                      <span aria-hidden="true" className="h-px flex-1 bg-accent" />
                    </div>
                  ) : null}
                  <article
                    id={`comment-${comment.id}`}
                    aria-current={isSearchPick ? "true" : undefined}
                    className={cn(
                      "rounded-2xl bg-white/95 p-3 text-sm shadow-sm shadow-zinc-200/60 ring-1 transition dark:bg-zinc-900/80 dark:shadow-none sm:p-4",
                      isPending
                        ? "opacity-80 ring-zinc-300 dark:ring-zinc-700"
                        : comment.pinned
                          ? "ring-amber-200 dark:ring-amber-900/70"
                          : "ring-zinc-200/70 dark:ring-zinc-800/70",
                      isSearchPick && "animate-[chat-message-flash_900ms_ease-out] ring-2 ring-accent dark:ring-accent",
                    )}
                  >
                    <div className="flex items-start gap-2.5">
                      <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-zinc-900 text-xs font-semibold uppercase text-white dark:bg-zinc-100 dark:text-zinc-900">
                        {(comment.author.name || comment.author.email).slice(
                          0,
                          1,
                        )}
                      </span>
                      {/* The name, then the time and badges: two short lines, where a phone used to stack four. */}
                      <div className="min-w-0 flex-1">
                        <p className="flex min-w-0 items-center gap-1.5">
                          <span className="truncate font-semibold text-zinc-900 dark:text-zinc-100">
                            {comment.author.name || comment.author.email}
                          </span>
                          {isOwnMessage ? (
                            <span className="shrink-0 text-2xs font-medium uppercase tracking-wide text-zinc-500">
                              You
                            </span>
                          ) : null}
                        </p>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-zinc-500">
                          <time
                            dateTime={comment.createdAt}
                            title={formatInstant(comment.createdAt, timeZone, { dateStyle: "medium", timeStyle: "short" })}
                            className="font-mono tabular-nums"
                          >
                            {formatMessageTime(comment.createdAt, timeZone)}
                          </time>
                          {comment.pinned ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 font-medium text-amber-700 dark:bg-amber-950/50 dark:text-amber-300">
                              <PinIcon filled />
                              Pinned
                            </span>
                          ) : null}
                          {isPending ? (
                            <span className="rounded-full bg-amber-100 px-2 py-0.5 font-medium text-amber-700 dark:bg-amber-950/50 dark:text-amber-300">
                              Sending
                            </span>
                          ) : null}
                          {isMutating ? (
                            <span className="rounded-full bg-zinc-100 px-2 py-0.5 font-medium text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                              Saving
                            </span>
                          ) : null}
                          {messageWasEdited(comment) ? (
                            <span className="rounded-full bg-zinc-100 px-2 py-0.5 font-medium text-zinc-500 dark:bg-zinc-800 dark:text-zinc-300">
                              Edited
                            </span>
                          ) : null}
                        </div>
                      </div>
                      {/* Icons only on phones; the words come back from sm. */}
                      {isOwnMessage ? (
                        <span className="flex shrink-0 items-center gap-0.5 text-xs">
                          <button
                            type="button"
                            onClick={() => void togglePinned(comment)}
                            disabled={isMutating}
                            className={`inline-flex items-center gap-1 rounded-full p-1.5 font-medium transition disabled:opacity-50 sm:px-2 sm:py-1 ${
                              comment.pinned
                                ? "bg-amber-100 text-amber-700 hover:bg-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:hover:bg-amber-950"
                                : "text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                            }`}
                            aria-label={
                              comment.pinned ? "Unpin message" : "Pin message"
                            }
                            title={
                              comment.pinned ? "Unpin message" : "Pin message"
                            }
                          >
                            <PinIcon filled={comment.pinned} />
                            <span className="sr-only sm:not-sr-only">{comment.pinned ? "Unpin" : "Pin"}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => startEditing(comment)}
                            disabled={isMutating}
                            className="inline-flex items-center gap-1 rounded-full p-1.5 font-medium text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-50 dark:hover:bg-zinc-800 dark:hover:text-zinc-100 sm:px-2 sm:py-1"
                          >
                            <svg
                              aria-hidden="true"
                              viewBox="0 0 20 20"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="1.7"
                              className="h-3.5 w-3.5"
                            >
                              <path
                                d="m4 14.5-.5 2 2-.5 9.25-9.25a1.4 1.4 0 0 0-2-2L4 14.5Z"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                              />
                            </svg>
                            <span className="sr-only sm:not-sr-only">Edit</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeleteTargetId(comment.id)}
                            disabled={isMutating}
                            className="inline-flex items-center gap-1 rounded-full p-1.5 font-medium text-red-600 transition hover:bg-red-50 hover:text-red-700 disabled:opacity-50 dark:text-red-400 dark:hover:bg-red-950/40 dark:hover:text-red-300 sm:px-2 sm:py-1"
                            aria-label="Delete message"
                          >
                            <svg
                              aria-hidden="true"
                              viewBox="0 0 20 20"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="1.7"
                              className="h-3.5 w-3.5"
                            >
                              <path
                                d="M7 5V3.75A1.25 1.25 0 0 1 8.25 2.5h3.5A1.25 1.25 0 0 1 13 3.75V5m3 0H4m1.25 0 .6 10.4A1.75 1.75 0 0 0 7.6 17h4.8a1.75 1.75 0 0 0 1.75-1.6L14.75 5"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                              />
                            </svg>
                            <span className="sr-only sm:not-sr-only">Delete</span>
                          </button>
                        </span>
                      ) : null}
                    </div>
                    {isEditing ? (
                      <div className="mt-3 rounded-2xl border border-zinc-200 bg-zinc-50 p-3 dark:border-zinc-800 dark:bg-zinc-950">
                        <label
                          htmlFor={`edit-${comment.id}`}
                          className="sr-only"
                        >
                          Edit message
                        </label>
                        <textarea
                          id={`edit-${comment.id}`}
                          value={editMessage}
                          onChange={(event) => {
                            setEditMessage(event.target.value);
                            checksRef.current?.activity();
                          }}
                          onKeyDown={(event) => {
                            if (event.key === "Escape" && !event.nativeEvent.isComposing) {
                              cancelEditing();
                            } else if (sendsOnKeyDown(event)) {
                              event.preventDefault();
                              void saveEditedMessage(comment);
                            }
                          }}
                          rows={3}
                          className="w-full resize-none rounded-xl border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-900 outline-none focus:border-zinc-400 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                        />
                        <div className="mt-3 flex justify-end gap-2">
                          <button
                            type="button"
                            className={`${uiButtonClass} px-3 py-1.5 text-xs`}
                            onClick={cancelEditing}
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            className={`${uiPrimaryButtonClass} px-3 py-1.5 text-xs`}
                            onClick={() => void saveEditedMessage(comment)}
                          >
                            Save edit
                          </button>
                        </div>
                      </div>
                    ) : comment.message ? (
                      // A link or word too long for a line breaks inside the bubble, instead of running out of
                      // it and letting the thread scroll sideways (#552).
                      <p className="mt-2 whitespace-pre-wrap leading-6 text-zinc-800 wrap-anywhere dark:text-zinc-200 sm:mt-3">
                        {match?.ranges.length ? <Highlighted text={comment.message} ranges={match.ranges} strong={isSearchPick} /> : comment.message}
                      </p>
                    ) : null}
                    {comment.attachments.length > 0 ? (
                      <MessageAttachments
                        projectId={projectId ?? ""}
                        attachments={
                          isPending
                            ? comment.attachments.map((attachment) => ({
                                ...attachment,
                                progress: uploadProgress[attachment.id],
                              }))
                            : comment.attachments
                        }
                      />
                    ) : null}
                  </article>
                  </Fragment>
                );
              })
            )}
            <div ref={messagesEndRef} />
          </div>
        </div>
        {/* These two float over the thread: they share its grid cell. */}
        {/* A narrow chat showing a search result: back to the list of results. */}
        {searchOpen && !wide && narrowView === "chat" ? (
          <button
            type="button"
            onClick={() => setNarrowView("results")}
            aria-label={`Back to ${results.length === 1 ? "1 result" : `${results.length} results`}`}
            className="z-10 col-start-1 row-start-2 mt-3 inline-flex h-9 items-center gap-1 self-start justify-self-center rounded-full border border-line bg-raised pl-2 pr-3.5 text-sm font-semibold text-ink shadow-raised hover:bg-surface-hover"
          >
            <ChevronLeft aria-hidden="true" className="h-4 w-4" />
            {results.length === 1 ? "1 result" : `${results.length} results`}
          </button>
        ) : null}
        {awayFromLatest ? (
          <button
            type="button"
            onClick={jumpToLatest}
            aria-label={unseen ? `Jump to the latest message, ${formatUnreadCount(unseen)} new` : "Jump to the latest message"}
            title="Jump to the latest message"
            className={cn(
              "relative z-10 col-start-1 row-start-2 m-3 grid h-10 w-10 animate-[ui-pop-in_120ms_ease-out] place-items-center self-end justify-self-end rounded-full border border-line bg-raised text-ink shadow-raised transition-colors hover:bg-surface-hover sm:m-4 sm:mr-6 lg:mr-8",
              ABOVE_AI_CLASS,
            )}
          >
            <ArrowDown aria-hidden="true" className="h-4 w-4" />
            {unseen ? (
              <span className="absolute -right-1 -top-1 inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-accent px-1 font-mono text-2xs font-bold tabular-nums text-accent-ink">
                {formatUnreadCount(unseen)}
              </span>
            ) : null}
          </button>
        ) : null}
        {/* The AI bar's place here (#308): over the thread, ending where the message box begins. */}
        <AiDockSlot inert={resultsCoverChat} className="col-start-1 row-start-2" />

        {/* Toasts appear above the box, not over Send, once the AI is hidden too (#597). */}
        <form
          ref={keepToastsAbove}
          inert={resultsCoverChat}
          className="col-start-1 row-start-3 border-t border-zinc-200 bg-white px-3 py-2 shadow-[0_-12px_35px_rgba(24,24,27,0.08)] dark:border-zinc-800 dark:bg-zinc-950 sm:px-5 lg:px-7"
          onSubmit={(event) => {
            event.preventDefault();
            void sendMessage();
          }}
        >
          <div className="mx-auto max-w-5xl">
            <label htmlFor="project-chat-message" className="sr-only">
              Message
            </label>
            {allowAttachments ? (
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept={ACCEPTED_FILE_TYPES}
                className="hidden"
                onChange={handleFileChange}
              />
            ) : null}
            {composerNotice ? <p className="py-2 text-center text-sm text-muted">{composerNotice}</p> : null}
            {/* One box at every size (#419, design 1A): the paperclip, the text and send share its background
                and border, as in Linear and Slack. Files to send show at its top, the buttons stay beside the
                last line as the text grows, and dropping files anywhere on it attaches them. */}
            <div
              className={cn(
                "rounded-[1.375rem] border bg-canvas p-[0.1875rem] transition-[border-color,background-color,box-shadow] duration-150 motion-reduce:transition-none",
                "focus-within:border-accent focus-within:bg-surface focus-within:ring-3 focus-within:ring-accent/15",
                isDragging ? "border-accent bg-surface ring-4 ring-accent/25" : "border-line",
                composerNotice && "hidden",
              )}
              onDragEnter={(event) => {
                if (!allowAttachments) return;
                event.preventDefault();
                setIsDragging(true);
              }}
              onDragOver={(event) => {
                if (!allowAttachments) return;
                event.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={handleDrop}
            >
              {selectedAttachments.length > 0 ? (
                <ComposerAttachmentTray
                  attachments={selectedAttachments}
                  onRemove={removeSelectedAttachment}
                  className="px-2 pb-1 pt-2"
                />
              ) : null}
              <div className="flex items-end gap-0.5">
                {allowAttachments ? (
                  <button
                    type="button"
                    className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-muted transition-colors hover:bg-surface-hover hover:text-ink disabled:opacity-50 sm:h-8 sm:w-8"
                    onClick={() => {
                      if (attachmentsDisabledMessage) setError(attachmentsDisabledMessage);
                      else fileInputRef.current?.click();
                    }}
                    disabled={isSubmitting}
                    aria-label="Attach files"
                    title="Attach files"
                  >
                    <PaperclipIcon className="h-5 w-5 sm:h-[1.125rem] sm:w-[1.125rem]" />
                  </button>
                ) : null}

                {/* Without the paperclip (direct messages), the text starts a little further in. */}
                <GrowingTextarea
                  id="project-chat-message"
                  value={message}
                  onChange={(e) => {
                    setMessage(e.target.value);
                    if (error) setError("");
                    // Someone typing is in a conversation: check for the answer every 7 seconds again.
                    checksRef.current?.activity();
                  }}
                  onKeyDown={(event) => {
                    if (!sendsOnKeyDown(event)) return;
                    event.preventDefault();
                    // Enter in an empty box, or while a message is still sending, does nothing.
                    if (!isSubmitting && canSend) void sendMessage();
                  }}
                  placeholder={placeholder}
                  wrapperClassName={cn("flex-1", !allowAttachments && "pl-2")}
                  textClassName={COMPOSER_TEXT_CLASS}
                  className="min-h-[calc(1lh+0.75rem)] border-0 bg-transparent text-ink outline-none placeholder:text-muted"
                />

                {/* Grey until there's something to send, then teal; its name is "Send message" either way.
                    The message itself shows "Sending" while it uploads. */}
                <button
                  type="submit"
                  title="Send"
                  className={cn(
                    "grid h-9 w-9 shrink-0 place-items-center rounded-full transition-colors duration-150 disabled:opacity-60 motion-reduce:transition-none sm:h-8 sm:w-8",
                    canSend ? "bg-accent text-accent-ink hover:bg-accent-hover" : "bg-surface-hover text-muted",
                  )}
                  disabled={isSubmitting}
                >
                  <SendHorizontal aria-hidden="true" className="h-4 w-4" />
                  <span className="sr-only">Send message</span>
                </button>
              </div>
            </div>
            {error ? (
              <div className="mt-2">
                <p className="text-sm font-medium text-red-600 dark:text-red-400">
                  {error}
                </p>
              </div>
            ) : null}
          </div>
        </form>

        {searchOpen && search ? (
          <ChatSearchPanel
            query={query}
            onQueryChange={setQuery}
            results={results}
            messages={commentById}
            activeId={activeId}
            onPick={pickSearchResult}
            onMove={moveSearchSelection}
            onEnter={() => (wide ? moveSearchSelection(1) : activeId && pickSearchResult(activeId))}
            onClose={search.closeSearch}
            focusRequest={search.focusRequest}
            currentUserEmail={currentUserEmail}
            formatTime={(iso) => formatMessageTime(iso, timeZone)}
            layout={wide ? "side" : "full"}
            hidden={!wide && narrowView === "chat"}
          />
        ) : null}
      </div>

      <ConfirmDialog
        open={Boolean(deleteTargetId)}
        title="Delete message?"
        message="This removes your message and hides its attachments from the project chat. This cannot be undone."
        confirmLabel="Delete message"
        loading={Boolean(
          deleteTargetId && mutatingCommentId === deleteTargetId,
        )}
        onCancel={() => setDeleteTargetId(null)}
        onConfirm={() => void deleteMessage()}
      />
    </>
  );
}
