import { Compass } from "lucide-react";
import { HomeSearchButton } from "@/components/home/home-search-button";
import { uiButtonClass } from "@/components/ui";
import { IntentLink } from "@/components/ui/intent-link";
import { cn } from "@/lib/cn";
import { greetingFor, taskSummary } from "@/lib/home-summary";

/**
 * The top of Home. Computers have a greeting, with the date above it, a search button and Plan my day (#410).
 *
 * Phones and tablets have a bar with AI Multi's name and search above the page (#779), so there Home starts with the
 * day, in one row: the Android app's own (#780, SamuelPinoP/Multi#898), at its sizes. The row is 48 px, 4 px under the
 * bar, and the first card 14 px under it. A message about Home goes after the row.
 *
 * In that row the words come first. A long summary, "3 tasks due today and 12 overdue.", leaves a narrow phone too
 * little room for all of Plan my day, so the button says Plan there, and Plan my day to screen readers. Only when even
 * that doesn't fit, on a 320 px screen or with large text, do the words take a second line.
 */
export function HomeHeader({ now, firstName, dueToday, overdue }: {
  /** The person's wall clock. */
  now: Date;
  /** None for a guest. */
  firstName: string | null;
  dueToday: number;
  overdue: number;
}) {
  const greeting = `${greetingFor(now.getHours())}${firstName ? `, ${firstName}` : ""}`;
  const date = (month: "long" | "short") => new Intl.DateTimeFormat("en-US", { weekday: "long", month, day: "numeric" }).format(now);
  const summary = taskSummary(dueToday, overdue);

  return (
    <header className="flex flex-wrap items-end justify-between gap-3 max-lg:-mb-0.5 max-lg:min-h-12 max-lg:flex-nowrap max-lg:items-center max-lg:gap-2.5">
      {/* 5.5rem is the room "Plan" needs, with the gap before it. */}
      <div className="min-w-0 max-lg:max-w-[calc(100%-5.5rem)] max-lg:text-balance">
        <p className="text-xs text-muted max-lg:hidden">{date("long")}</p>
        <h1 className="text-day lg:mt-0.5 lg:text-title">
          <span className="lg:hidden">{date("short")}</span>
          <span className="max-lg:hidden">{greeting}</span>
        </h1>
        <p className="text-sm text-muted lg:mt-0.5">
          {summary.before}
          {summary.overdue ? <span className="max-lg:font-semibold max-lg:text-danger">{summary.overdue}</span> : null}
          {summary.after}
        </p>
      </div>
      {/* Search sits left of Plan my day (#410): no page has a search bar any more. */}
      <div className="flex items-center gap-2 max-lg:@container max-lg:min-w-0 max-lg:flex-1 max-lg:justify-end">
        <HomeSearchButton />
        {/* On a phone, drawn 36 px tall, its border included, and 48 px to a finger. All of its words need just under 8rem. */}
        <IntentLink
          href="/planner"
          className={cn(
            uiButtonClass,
            "px-3 py-1.5 max-lg:relative max-lg:h-9 max-lg:gap-1.5 max-lg:rounded-xl max-lg:text-[0.84375rem] max-lg:leading-5.5 max-lg:font-semibold max-lg:whitespace-nowrap max-lg:after:absolute max-lg:after:inset-x-0 max-lg:after:-inset-y-1.75",
          )}
        >
          <Compass aria-hidden="true" className="h-4 w-4 lg:text-accent" />
          <span>
            Plan<span className="@max-[8rem]:sr-only"> my day</span>
          </span>
        </IntentLink>
      </div>
    </header>
  );
}
