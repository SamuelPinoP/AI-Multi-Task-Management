"use client";

import { loginReasonHref } from "@/lib/auth-links";
import { getSafeRedirectPath } from "@/lib/safe-redirect";

/** The log-in page for a session that ended, which says so (#618) and comes back to this page. */
export function logInAgainHref() {
  return loginReasonHref("session-ended", getSafeRedirectPath(`${window.location.pathname}${window.location.search}`));
}

/** What a save or send that failed because the session ended says, for a toast (#619). */
export function sessionEndedMessage(action: string) {
  return `Your session ended. What you typed is kept in this browser: log in again to ${action}.`;
}

/** The same for a change with nothing typed in it, such as a task's status. */
export const SESSION_ENDED_CHANGE = "Your session ended. Log in again to save the change.";

/** The toast's button for either: the log-in page, which comes back here. */
export const logInAgainAction = { label: "Log in again", onClick: () => window.location.assign(logInAgainHref()) };

/**
 * The same words in a page or a pop-up, instead of "Authentication required" (#619): what was typed stays in
 * this browser (@/lib/local-drafts), and the link logs in again and comes back here to `action` it.
 */
export function SessionEndedText({ action }: { action: string }) {
  return (
    <>
      Your session ended. What you typed is kept in this browser:{" "}
      <a href={logInAgainHref()} className="font-semibold underline">
        log in again
      </a>{" "}
      to {action}.
    </>
  );
}
