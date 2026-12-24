"use client";

import { useRef, useState } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { clearOfflineData } from "@/components/pwa";
import { dropAccountFiles, lostOnLogOut } from "@/lib/attachments/on-every-page";
import { dropAccountDrafts } from "@/lib/local-drafts";

/**
 * Logging out, for the sidebar's account menu and the phone's account sheet (#779). `logOut` goes ahead unless
 * something would be gone for good, and then asks first: attached files that are only in this browser (#743), or
 * a guest's workspace, which has no password to come back with (#458). The shell draws `logOutDialogs` once,
 * outside the menu and the sheet, so they outlast both.
 */
export function useLogOut(isGuest: boolean) {
  const form = useRef<HTMLFormElement>(null);
  const [leaving, setLeaving] = useState(false);
  /** The attached files that logging out would delete for good (#743), as words. */
  const [lost, setLost] = useState<string | null>(null);
  const [loggingOut, setLoggingOut] = useState(false);

  const endSession = async () => {
    // Saved offline copies, attached files, and text this account typed and didn't save (#619), go before the session does.
    setLoggingOut(true);
    dropAccountDrafts();
    await Promise.allSettled([clearOfflineData(), dropAccountFiles()]);
    form.current?.requestSubmit();
  };
  const logOut = async () => {
    if (isGuest) return setLeaving(true);
    const warning = await lostOnLogOut();
    if (warning) setLost(warning);
    else await endSession();
  };

  const logOutDialogs = (
    <>
      <form ref={form} action="/api/auth/logout" method="post" className="hidden" />
      <ConfirmDialog
        open={leaving}
        kind="confirm"
        title="Leave the guest workspace?"
        message="A guest workspace has no password, so you can't come back to it after you leave. Sign up free first to keep your work."
        confirmLabel="Leave"
        loading={loggingOut}
        onConfirm={() => void endSession()}
        onCancel={() => setLeaving(false)}
      />
      <ConfirmDialog
        open={Boolean(lost)}
        kind="confirm"
        title="Log out and delete files?"
        message={lost ?? ""}
        confirmLabel="Log out"
        loading={loggingOut}
        onConfirm={() => void endSession()}
        onCancel={() => setLost(null)}
      />
    </>
  );
  return { logOut, logOutDialogs };
}
