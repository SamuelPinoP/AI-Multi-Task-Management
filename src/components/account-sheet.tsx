"use client";

import {
  ALargeSmall,
  ChevronRight,
  CircleUserRound,
  Download,
  Gauge,
  Keyboard,
  LogOut,
  MessageSquareText,
  Palette,
  SunMoon,
  UsersRound,
  X,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { useId, type ReactNode, type RefObject } from "react";
import { AccountPicture, type ShellUser } from "@/components/account-button";
import { promptInstall, useInstallPrompt } from "@/components/pwa";
import { useTheme } from "@/components/theme-provider";
import { IntentLink } from "@/components/ui/intent-link";
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { ACCENTS } from "@/lib/accent";
import { accountName } from "@/lib/account-name";
import { cn } from "@/lib/cn";
import { LEGAL_LINK_PREFETCH, PRIVACY_PATH, TERMS_PATH } from "@/lib/legal";
import { TEXT_SIZES, type TextSize } from "@/lib/text-size";

const rowClass =
  "flex min-h-13 w-full shrink-0 items-center gap-3.5 px-5 py-1.5 text-left text-[0.9375rem] leading-[1.3125rem] outline-none transition-colors hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent";

/** What a row does: its icon and words, and an arrow when it opens something. */
function RowContent({ icon: Icon, opens = false, children }: { icon: LucideIcon; opens?: boolean; children: ReactNode }) {
  return (
    <>
      <Icon aria-hidden="true" className="h-5 w-5 shrink-0 text-muted" />
      <span className="min-w-0 flex-1">{children}</span>
      {opens ? <ChevronRight aria-hidden="true" className="h-4.5 w-4.5 shrink-0 text-muted" /> : null}
    </>
  );
}

function Separator() {
  return <div aria-hidden="true" className="mx-5 my-1.5 h-px bg-line" />;
}

/** One setting and its choices, which go under its name where large text leaves a narrow phone no room beside it. */
function ChoiceRow({ icon: Icon, label, children }: { icon: LucideIcon; label: string; children: ReactNode }) {
  const labelId = useId();
  return (
    <div role="radiogroup" aria-labelledby={labelId} className="flex min-h-13 flex-wrap items-center gap-x-3.5 gap-y-2 px-5 py-1.5 text-[0.9375rem] leading-[1.3125rem]">
      <span className="flex items-center gap-3.5">
        <Icon aria-hidden="true" className="h-5 w-5 shrink-0 text-muted" />
        <span id={labelId}>{label}</span>
      </span>
      <span className="ml-auto">{children}</span>
    </div>
  );
}

/** A choice's radio button, unseen over what's drawn for it: 48 px tall for a finger, with the arrow keys and names of any radio. */
const choiceInputClass = "absolute left-0 w-full h-12 cursor-pointer appearance-none outline-none";

/** Choices side by side, the picked one raised. */
function Segments<Value extends string>({
  options,
  value,
  onChange,
}: {
  /** `name` is for screen readers, where the label alone says too little. */
  options: ReadonlyArray<{ value: Value; label: string; name?: string }>;
  value: Value;
  onChange: (value: Value) => void;
}) {
  const group = useId();
  return (
    <span className="grid grid-flow-col rounded-[0.625rem] bg-sunken p-[0.1875rem]">
      {options.map((option) => (
        <label
          key={option.value}
          className="relative grid h-8 place-items-center rounded-lg px-[0.6875rem] text-[0.8125rem] font-medium text-muted has-checked:bg-surface has-checked:font-semibold has-checked:text-ink has-checked:shadow-[0_0_0_1px_var(--line)] has-focus-visible:outline-2 has-focus-visible:outline-accent"
        >
          <input
            type="radio"
            name={group}
            value={option.value}
            checked={value === option.value}
            onChange={() => onChange(option.value)}
            aria-label={option.name}
            className={cn(choiceInputClass, "-top-2")}
          />
          {option.label}
        </label>
      ))}
    </span>
  );
}

/** The accent colors, the picked one ringed. */
function AccentSwatches() {
  const { accent, setAccent } = useTheme();
  const group = useId();
  return (
    // Each choice is as wide as the space between two colors, so the last color still ends where the rows do.
    <span className="-mr-[0.3125rem] flex">
      {ACCENTS.map((option) => (
        <label key={option.id} title={option.name} className="relative grid h-6 w-[2.125rem] place-items-center">
          <input
            type="radio"
            name={group}
            value={option.id}
            checked={accent === option.id}
            onChange={() => setAccent(option.id)}
            aria-label={option.name}
            className={cn(choiceInputClass, "peer -top-3")}
          />
          {/* data-accent gives the color its own palette, so bg-accent is that color. */}
          <span
            aria-hidden="true"
            data-accent={option.id}
            className="h-6 w-6 rounded-full bg-accent peer-checked:shadow-[0_0_0_2px_var(--raised),0_0_0_4px_var(--ink)] peer-focus-visible:outline-2 peer-focus-visible:outline-offset-6 peer-focus-visible:outline-accent"
          />
        </label>
      ))}
    </span>
  );
}

const THEMES = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
] as const;

const TEXT_SIZE_LETTERS: Record<TextSize, string> = { small: "S", default: "M", large: "L", larger: "XL" };

const TEXT_SIZE_OPTIONS = TEXT_SIZES.map(({ id, name }) => ({
  value: id,
  label: TEXT_SIZE_LETTERS[id],
  name: `${TEXT_SIZE_LETTERS[id]}, ${name}`,
}));

const legalLinkClass =
  "flex h-12 items-center rounded-lg px-[0.5625rem] text-[0.8125rem] text-muted outline-none transition-colors hover:text-ink focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent";

/**
 * Who is signed in and how the app looks, on phones and tablets (#779): what the sidebar's account menu has on a
 * computer, as the sheet that the Android app has too (SamuelPinoP/Multi#900). It opens from the picture in the
 * bar and from "Settings and theme" in the menu. The name and email stay in place while the rest scrolls.
 */
export function AccountSheet({
  user,
  open,
  onOpenChange,
  onSendFeedback,
  onShowShortcuts,
  onLogOut,
  returnFocusTo,
}: {
  user: ShellUser;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSendFeedback: () => void;
  onShowShortcuts: () => void;
  onLogOut: () => void;
  /** Gets the focus back: the button in the bar, as one in the menu went with the menu. */
  returnFocusTo: RefObject<HTMLElement | null>;
}) {
  const { theme, setTheme, textSize, setTextSize } = useTheme();
  const installPrompt = useInstallPrompt();
  const close = () => onOpenChange(false);

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="bottom"
        hideClose
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          // What it opened, such as Send feedback, has the focus already.
          if (document.activeElement === document.body) returnFocusTo.current?.focus();
        }}
        // On tablets no wider than the app's sheet.
        className="mx-auto max-w-[40rem] gap-0 overflow-hidden rounded-t-3xl border-0 p-0"
      >
        <span aria-hidden="true" className="mx-auto mb-0.5 mt-2 h-1 w-10 shrink-0 rounded-full bg-line" />
        <div className="flex shrink-0 items-center gap-3.5 pb-3.5 pl-5 pr-2 pt-2">
          <AccountPicture user={user} className="h-12 w-12 text-xl font-[650]" />
          {/* A name has no limit: past half the screen it scrolls by itself, so the rows below stay in reach. */}
          <div className="max-h-[50dvh] min-w-0 flex-1 overflow-y-auto">
            <SheetTitle className="text-[1.0625rem] font-[650] leading-[1.4375rem] tracking-[-0.01em] [overflow-wrap:anywhere]">
              {user.isGuest ? (
                "Guest workspace"
              ) : (
                <>
                  <span className="sr-only">Account: </span>
                  {accountName(user)}
                </>
              )}
            </SheetTitle>
            <SheetDescription className="text-[0.84375rem] leading-[1.1875rem] [overflow-wrap:anywhere]">
              {user.isGuest ? "Saved on this browser for 30 days after your last visit." : user.email}
            </SheetDescription>
          </div>
          <SheetClose
            aria-label="Close"
            className="grid h-12 w-12 shrink-0 place-items-center rounded-xl text-muted outline-none transition-colors hover:bg-surface-hover hover:text-ink focus-visible:ring-2 focus-visible:ring-accent"
          >
            <X aria-hidden="true" className="h-5 w-5" />
          </SheetClose>
        </div>

        <div className="relative min-h-0 overflow-y-auto pb-[max(1.3125rem,env(safe-area-inset-bottom))]">
          {user.isGuest ? null : (
            <>
              <IntentLink href="/account" onClick={close} className={rowClass}>
                <RowContent icon={CircleUserRound} opens>
                  Account settings
                </RowContent>
              </IntentLink>
              {/* Send feedback (#430). Guests can't send. */}
              <button type="button" onClick={onSendFeedback} className={rowClass}>
                <RowContent icon={MessageSquareText} opens>
                  Send feedback
                </RowContent>
              </button>
              {/* Only for the accounts in ADMIN_EMAILS; for everyone else the pages are a 404 (#286). */}
              {user.isAppAdmin ? (
                <>
                  <IntentLink href="/usage" onClick={close} className={rowClass}>
                    <RowContent icon={Gauge} opens>
                      Free-tier usage
                    </RowContent>
                  </IntentLink>
                  <IntentLink href="/users" onClick={close} className={rowClass}>
                    <RowContent icon={UsersRound} opens>
                      Users
                    </RowContent>
                  </IntentLink>
                </>
              ) : null}
              <Separator />
            </>
          )}

          <ChoiceRow icon={SunMoon} label="Theme">
            <Segments options={THEMES} value={theme} onChange={setTheme} />
          </ChoiceRow>
          <ChoiceRow icon={Palette} label="Accent">
            <AccentSwatches />
          </ChoiceRow>
          <ChoiceRow icon={ALargeSmall} label="Text size">
            <Segments options={TEXT_SIZE_OPTIONS} value={textSize} onChange={setTextSize} />
          </ChoiceRow>
          <Separator />

          {/* For whoever has a keyboard: a narrow window on a computer, not a phone. */}
          <button type="button" onClick={onShowShortcuts} className={cn(rowClass, "hidden pointer-fine:flex")}>
            <RowContent icon={Keyboard}>Keyboard shortcuts</RowContent>
          </button>
          {installPrompt ? (
            <button
              type="button"
              onClick={() => {
                close();
                void promptInstall(installPrompt);
              }}
              className={rowClass}
            >
              <RowContent icon={Download}>Install app</RowContent>
            </button>
          ) : null}
          {/* The sheet stays under the question that logging out may ask, so Cancel comes back to it. */}
          <button type="button" onClick={onLogOut} className={rowClass}>
            <RowContent icon={LogOut}>{user.isGuest ? "Leave guest workspace" : "Log out"}</RowContent>
          </button>
          {/* The legal documents (#545), small and last, like the links at the foot of a page. */}
          <div role="group" aria-label="Legal" className="-mt-[0.3125rem] flex justify-center">
            <Link href={PRIVACY_PATH} prefetch={LEGAL_LINK_PREFETCH} onClick={close} aria-label="Privacy Policy" className={legalLinkClass}>
              Privacy
            </Link>
            <Link href={TERMS_PATH} prefetch={LEGAL_LINK_PREFETCH} onClick={close} aria-label="Terms of Service" className={legalLinkClass}>
              Terms
            </Link>
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}
