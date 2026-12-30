import { guestRefusalReason, type GuestSignupReason } from "@/lib/guest-limits-core";

/**
 * Window events that keep the app shell's sidebar counts in sync with changes
 * made on a page (the shell refetches /api/workspace-nav when they fire).
 */
export const WORKSPACE_CHANGED_EVENT = "workspace:changed";

/** Fired by the shell's New task dialog, so the Tasks page can refetch. */
export const TASK_CREATED_EVENT = "workspace:task-created";

/** What the New task pop-up can start with: the project it's added from, and its section (#652). */
export type NewTaskDraft = {
  projectId?: string;
  /** A section of `projectId` (#650); it counts only with that project. */
  sectionId?: string;
};

/** Asks the shell to open its New task pop-up (#362), optionally with a draft: `detail: NewTaskDraft`. */
export const OPEN_NEW_TASK_EVENT = "workspace:open-new-task";

export function openNewTask(draft: NewTaskDraft = {}) {
  window.dispatchEvent(new CustomEvent(OPEN_NEW_TASK_EVENT, { detail: draft }));
}

/** Asks the shell to open its New project form (#650): the Tasks page's New project button does. */
export const OPEN_NEW_PROJECT_EVENT = "workspace:open-new-project";

export function openNewProject() {
  window.dispatchEvent(new Event(OPEN_NEW_PROJECT_EVENT));
}

/** Below 640px the Tasks page is laid out for phones (#521, design 2A), as Tailwind's `max-sm:`. */
export const PHONE_LAYOUT_QUERY = "(width < 40rem)";

/** Asks the shell to open search, the Ctrl+K pop-up (#410): Home's search button does. */
export const OPEN_SEARCH_EVENT = "workspace:open-search";

export function openSearch() {
  window.dispatchEvent(new Event(OPEN_SEARCH_EVENT));
}

/** Asks the shell to open the guest's sign-up pop-up (#458), saying why: `detail` is a GuestSignupReason. */
export const OPEN_GUEST_SIGNUP_EVENT = "workspace:open-guest-signup";

export function openGuestSignup(reason: GuestSignupReason = "signup") {
  window.dispatchEvent(new CustomEvent<GuestSignupReason>(OPEN_GUEST_SIGNUP_EVENT, { detail: reason }));
}

/** Asks the shell to open the guest's log-in pop-up (#543): the guest profile's Log in does. */
export const OPEN_GUEST_LOGIN_EVENT = "workspace:open-guest-login";

export function openGuestLogin() {
  window.dispatchEvent(new Event(OPEN_GUEST_LOGIN_EVENT));
}

/**
 * When an API answer says a guest reached a limit or needs an account, opens the sign-up pop-up
 * instead of an error message, and says so; false for any other answer.
 */
export function openGuestSignupFor(body: unknown) {
  const reason = guestRefusalReason(body);
  if (!reason) return false;
  openGuestSignup(reason);
  return true;
}

/** openGuestSignupFor for a failed fetch, read from a copy so the caller can still read the answer. */
export async function openGuestSignupForResponse(response: Response) {
  if (response.status !== 403) return false;
  return openGuestSignupFor(await response.clone().json().catch(() => null));
}

/** Call after creating, completing, deleting or restoring a task or project. */
export function notifyWorkspaceChanged() {
  window.dispatchEvent(new Event(WORKSPACE_CHANGED_EVENT));
}

/** A voice note to make (#784). */
export type NewVoiceNote = {
  /** The open note it's for, with the recordings that note has. Null makes a new note. */
  note: { id: string; recordings: readonly { name: string }[] } | null;
  /** What was said already, in the AI's listening panel. */
  words: string;
  /**
   * The recording page closed, and no other note opened: whoever opened it takes the keyboard back. `byKeyboard`: its button
   * was pressed with a key.
   */
  onClosed: (byKeyboard: boolean) => void;
};

/** Asks the shell to open the recording page: `detail` is a NewVoiceNote. */
export const OPEN_VOICE_NOTE_EVENT = "workspace:open-voice-note";

export function openVoiceNote(voiceNote: NewVoiceNote) {
  window.dispatchEvent(new CustomEvent<NewVoiceNote>(OPEN_VOICE_NOTE_EVENT, { detail: voiceNote }));
}

/** Asks the AI's chat to close where it covers the page, on phones and tablets: something opens under it. */
export const UNCOVER_PAGE_EVENT = "workspace:uncover-page";

export function uncoverPage() {
  window.dispatchEvent(new Event(UNCOVER_PAGE_EVENT));
}

/** Asks the shell to draw the page on the screen again: something it shows was sent to AI Multi, and the page doesn't know. */
export const REFRESH_PAGE_EVENT = "workspace:refresh-page";

export function refreshPage() {
  window.dispatchEvent(new Event(REFRESH_PAGE_EVENT));
}
