import { logInAgainAction, SESSION_ENDED_CHANGE } from "@/components/session-ended-text";
import { toast } from "@/components/ui/toaster";
import { type AwayReason, RequestProblem } from "@/lib/attachments/client";
import { fileProblem, problemText } from "@/lib/attachments/problems";
import { openGuestSignupFor } from "@/lib/workspace-events";

/** What's said on a file that isn't on this device. Tapping it asks for it again, whatever it says. */
export const AWAY_TEXT: Record<AwayReason | "removed", string> = {
  waiting: "Waiting for a device that has this file",
  gone: "This file is gone: no device has it any more",
  wifi: "Downloads on Wi-Fi. Tap to get it now",
  full: "No room in this browser. Tap to try again",
  unreached: "Couldn't reach AI Multi. Tap to try again",
  unsupported: "This browser can't keep files. Update it, or use another",
  removed: "Removed from this device. Tap to get it again",
};

/** Says why something didn't work out with an attached file. */
export function sayWhyNot(error: unknown, name: string) {
  if (error instanceof RequestProblem) {
    if (error.status === 401) toast.error(SESSION_ENDED_CHANGE, { action: logInAgainAction });
    else if (!openGuestSignupFor(error.answer)) toast.error(error.message);
    return;
  }
  const { reason } = fileProblem(error);
  if (reason === "unknown") console.error("An attached file's change failed:", error);
  toast.error(problemText(reason, name));
}
