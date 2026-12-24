"use client";

import { Settings } from "lucide-react";
import type { ComponentProps } from "react";
import { Tooltip, TooltipDetail } from "@/components/ui/tooltip";
import { accountName } from "@/lib/account-name";
import { cn } from "@/lib/cn";
import { initials } from "@/lib/direct-chats-core";
import { avatarColor } from "@/lib/project-color";

/** Who the app shell is drawn for. */
export type ShellUser = {
  id: string;
  name: string | null;
  username: string | null;
  email: string;
  isGuest: boolean;
  /** Listed in ADMIN_EMAILS, so owner-only pages such as Free-tier usage open (#286). Decided on the server. */
  isAppAdmin: boolean;
};

/** What the shell calls them. A guest has no name, and their email address is made up. */
export function shellUserName(user: ShellUser) {
  return user.isGuest ? "Guest" : accountName(user);
}

/**
 * Whoever is signed in, as their initial on their color: the one they have in Chats and members lists, dark
 * enough for white text. Decorative: their name is beside it, or in the name of the button that holds it.
 */
export function AccountPicture({ user, className }: { user: ShellUser; className?: string }) {
  const name = shellUserName(user);
  // A name without a letter or digit, such as an emoji, stands for itself.
  const [initial] = initials(name) || name;
  return (
    <span
      aria-hidden="true"
      className={cn("grid shrink-0 place-items-center rounded-full font-bold text-white", className)}
      style={{ backgroundColor: avatarColor(user.id) }}
    >
      {initial}
    </span>
  );
}

/**
 * "Settings and theme" at the bottom of the sidebar (#404), which opens the account menu, and of the phone's menu,
 * which opens the account sheet (#779). The visible words are the button's name; `collapsed`, on the icon rail,
 * they stay for screen readers. A guest's profile has it as a gear beside the name (#458).
 */
export function AccountButton({
  user,
  collapsed = false,
  ...props
}: { user: ShellUser; collapsed?: boolean } & Omit<ComponentProps<"button">, "type" | "className" | "children">) {
  if (user.isGuest) {
    return (
      <Tooltip content="Settings and theme">
        <button
          type="button"
          aria-label="Settings and theme"
          {...props}
          className="grid h-7 w-7 shrink-0 place-items-center rounded-lg text-muted outline-none transition-colors hover:bg-surface-hover hover:text-ink focus-visible:ring-2 focus-visible:ring-accent data-[state=open]:bg-surface-hover max-lg:h-11 max-lg:w-11"
        >
          <Settings aria-hidden="true" className="h-4 w-4" />
        </button>
      </Tooltip>
    );
  }

  const name = shellUserName(user);
  const button = (
    <button
      type="button"
      {...props}
      className={cn(
        "flex min-w-0 items-center gap-2 rounded-lg p-1 text-left outline-none transition-colors hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-accent data-[state=open]:bg-surface-hover",
        !collapsed && "flex-1",
      )}
    >
      {/* On the rail it's a little smaller, like the logo (#415). */}
      <AccountPicture user={user} className={collapsed ? "h-7 w-7 text-2xs" : "h-8 w-8 text-xs"} />
      <span className={collapsed ? "sr-only" : "grid min-w-0"}>
        <span className="truncate text-sm font-semibold text-ink">{name}</span>{" "}
        <span className="truncate text-2xs text-muted">Settings and theme</span>
      </span>
    </button>
  );
  if (!collapsed) return button;
  return (
    <Tooltip
      content={
        <>
          {name} <TooltipDetail>Settings and theme</TooltipDetail>
        </>
      }
    >
      {button}
    </Tooltip>
  );
}
