"use client";

import { Menu, Search } from "lucide-react";
import { usePathname, useSearchParams } from "next/navigation";
import type { RefObject } from "react";
import { AccountPicture, shellUserName, type ShellUser } from "@/components/account-button";
import { LogoMark } from "@/components/brand/logo-mark";
import { IntentLink } from "@/components/ui/intent-link";
import { isOpenChat } from "@/lib/app-nav";
import { authPageHref } from "@/lib/auth-links";
import { cn } from "@/lib/cn";
import { openSearch } from "@/lib/workspace-events";

/** 48 px, as in the Android app. Where large text leaves a narrow phone too little room they give way, but never under 44 px. */
export const barButtonClass =
  "grid h-12 w-12 min-w-[44px] place-items-center rounded-xl text-ink outline-none transition-colors hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-accent";

/**
 * The bar above the page on phones and tablets (#779), the Android app's own (SamuelPinoP/Multi#895): the menu
 * button, the logo and the name, which open Home, search, and at the right who is signed in. Their picture opens
 * the account sheet; a guest has Sign up there, which keeps their work. It's the same on every page and nothing in
 * it moves: the page's own heading says where you are, and a long name is only in the sheet. An open chat has a
 * bar of its own instead, with a back arrow (#420). Computers have none (#410): the sidebar holds all of this.
 */
export function TopBar({
  user,
  news,
  accountOpen,
  onOpenMenu,
  onOpenAccount,
  accountOpener,
}: {
  user: ShellUser;
  /** New notifications and invitations: a dot on the menu button, as the bell is inside the menu (#404). */
  news: number;
  accountOpen: boolean;
  onOpenMenu: () => void;
  onOpenAccount: () => void;
  /** The button that the account sheet gives the focus back to: the picture, or for a guest, who opens it in the menu, the menu button. */
  accountOpener: RefObject<HTMLButtonElement | null>;
}) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  if (isOpenChat(pathname, searchParams)) return null;

  return (
    <header className="@container relative z-30 shrink-0 bg-canvas lg:hidden">
      {/* Under 19rem, which is a 320 px phone with large text, the space between things goes first, so every word stays whole. */}
      <div className="flex h-14 items-center gap-0.5 px-1 @max-[19rem]:gap-0">
        <button
          ref={user.isGuest ? accountOpener : undefined}
          type="button"
          onClick={onOpenMenu}
          aria-label={news ? `Open navigation, ${news} new notification${news === 1 ? "" : "s"}` : "Open navigation"}
          className={barButtonClass}
        >
          <span className="relative">
            <Menu aria-hidden="true" className="h-5.5 w-5.5" />
            {news ? <span aria-hidden="true" className="absolute -top-px right-0 h-2 w-2 rounded-full bg-project-3 ring-2 ring-canvas" /> : null}
          </span>
        </button>
        <IntentLink
          href="/"
          className="ml-0.5 flex h-12 shrink-0 items-center gap-[0.5625rem] rounded-xl text-[1.0625rem] font-[650] leading-[1.375rem] tracking-[-0.01em] outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          <LogoMark size={28} className="shrink-0" />
          AI Multi
        </IntentLink>
        <span aria-hidden="true" className="flex-1" />
        <button type="button" onClick={openSearch} aria-label="Search" className={barButtonClass}>
          <Search aria-hidden="true" className="h-5.25 w-5.25" />
        </button>
        {user.isGuest ? (
          // Drawn 36 px tall, and 48 px to a finger.
          <IntentLink
            href={authPageHref("signup", { next: pathname })}
            className="relative mr-2 flex h-9 shrink-0 items-center rounded-full bg-accent-soft px-3.5 text-sm font-semibold text-accent outline-none after:absolute after:inset-x-0 after:-inset-y-1.5 focus-visible:ring-2 focus-visible:ring-accent @max-[19rem]:mr-1 @max-[19rem]:px-2.5"
          >
            Sign up
          </IntentLink>
        ) : (
          <button
            ref={accountOpener}
            type="button"
            onClick={onOpenAccount}
            aria-label={`Account: ${shellUserName(user)}`}
            aria-haspopup="dialog"
            aria-expanded={accountOpen}
            className={cn(barButtonClass, "rounded-full")}
          >
            <AccountPicture user={user} className="h-8 w-8 text-sm font-[650]" />
          </button>
        )}
      </div>
    </header>
  );
}
