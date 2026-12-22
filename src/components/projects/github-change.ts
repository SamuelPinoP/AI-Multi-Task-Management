import { logInAgainAction, SESSION_ENDED_CHANGE } from "@/components/session-ended-text";
import { toast } from "@/components/ui/toaster";
import { openGuestSignupFor } from "@/lib/workspace-events";

/**
 * Sends a change to a project's GitHub repository (#487), or to a task's links to it (#283). `{ error }` has the words to show. Null when the person has
 * been told already: a guest by the sign-up pop-up, and someone whose session ended by a toast.
 */
export async function changeGithub<Answer extends object>(
  url: string,
  method: "POST" | "PUT" | "PATCH" | "DELETE",
  body: Record<string, unknown>,
  fallback: string,
): Promise<{ answer: Answer } | { error: string; expired: boolean } | null> {
  const response = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
  const answer = (await response?.json().catch(() => null)) as (Answer & { error?: string; expired?: boolean }) | null | undefined;
  if (response?.status === 401) {
    toast.error(SESSION_ENDED_CHANGE, { action: logInAgainAction });
    return null;
  }
  if (openGuestSignupFor(answer)) return null;
  if (!response?.ok || !answer) return { error: answer?.error ?? fallback, expired: answer?.expired === true };
  return { answer };
}
