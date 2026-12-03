// The Smart Planner's parts that need no database, so they're unit tested on
// their own (smart-planner-core.test.ts): how many days away a date is, and the
// suggestions for coming events.
import { eventWallTime } from "@/lib/event-time";
import { expandRecurringEventsForRange, type RecurringEventBase } from "@/lib/recurrence";
import type { PlannerSuggestion } from "@/lib/smart-planner";
import { getLocalDateOnly } from "@/lib/task-date-buckets";

const DAY_MS = 86_400_000;

/** Days from `now`'s day to `target`'s on the wall clock: 0 today, 1 tomorrow, -1 yesterday. */
export function dayDiff(target: Date, now: Date) {
  return Math.round((getLocalDateOnly(target).getTime() - getLocalDateOnly(now).getTime()) / DAY_MS);
}

export function eventHref(id: string) {
  return `/events?event=${encodeURIComponent(id)}`;
}

/** An event as the planner reads it: stored times as ISO strings, its repeat normalized. */
export type PlannerEvent = RecurringEventBase & { title: string };

/**
 * The events' occurrences between two local dates (see expandRecurringEventsForRange), each with its
 * event's own id as `seriesId`: an occurrence's `id` adds its start, and names no stored event.
 */
export function plannerEventOccurrences<T extends PlannerEvent>(events: T[], localRangeStart: Date, localRangeEnd: Date) {
  return expandRecurringEventsForRange(
    events.map((event) => ({ ...event, seriesId: event.id })),
    localRangeStart,
    localRangeEnd,
  );
}

/**
 * A suggestion to protect time around one occurrence of an event. It points at the event itself
 * (#632): the AI's fallback lists each item once by that id, where a daily event had come once a
 * day, and the Events page opens stored events, not occurrences.
 */
export function eventSuggestion(event: { id: string; seriesId: string; title: string; startTime: string }, now: Date): PlannerSuggestion {
  const starts = eventWallTime(event.startTime);
  const diff = dayDiff(starts, now);
  return {
    id: `event-${event.id}-${starts.toISOString()}`,
    title: event.title,
    reason: diff === 0 ? "Happening today; protect time around this event." : `Upcoming event in ${diff} day${diff === 1 ? "" : "s"}.`,
    priority: diff === 0 ? "HIGH" : "MEDIUM",
    kind: "EVENT",
    related: { type: "EVENT", id: event.seriesId, label: "Event" },
    actionHref: eventHref(event.seriesId),
    canCreateTask: true,
    suggestedTaskTitle: `Prepare for ${event.title}`,
    suggestedTaskDescription: "Created from Smart Planner event preparation suggestion.",
  };
}
