import assert from "node:assert/strict";
import test from "node:test";
import { plannerAnswer } from "./ai/fallback";
import type { PlannerSuggestion } from "./smart-planner";
import { dayDiff, eventSuggestion, plannerEventOccurrences, type PlannerEvent } from "./smart-planner-core";
import { getLocalDateOnly } from "./task-date-buckets";

// 6 AM on Thursday, December 3, on the person's wall clock; event times are wall-clock values stored as UTC.
const now = new Date(2026, 11, 3, 6, 0);
const todayStart = getLocalDateOnly(now);
const soonEnd = new Date(2026, 11, 11);

function suggestions(events: PlannerEvent[]): PlannerSuggestion[] {
  return plannerEventOccurrences(events, todayStart, soonEnd)
    .slice(0, 10)
    .map((event) => eventSuggestion(event, now));
}

const upcoming = (items: PlannerSuggestion[]) => ({ sections: [{ key: "upcoming" as const, title: "Upcoming", description: "", suggestions: items }] });

test("days away count wall-clock days", () => {
  assert.equal(dayDiff(new Date(2026, 11, 3, 23, 59), now), 0);
  assert.equal(dayDiff(new Date(2026, 11, 4, 0, 1), now), 1);
  assert.equal(dayDiff(new Date(2026, 11, 2, 12, 0), now), -1);
});

test("each day of a repeating event is a suggestion, linked to the event itself, so the AI's fallback lists it once (#632)", () => {
  const daily: PlannerEvent = { id: "e1", title: "Morning run", startTime: "2026-11-20T07:00:00.000Z", endTime: null, recurrence: "DAILY" };
  const found = suggestions([daily]);
  assert.equal(found.length, 8, "today and the next 7 days");
  assert.deepEqual(
    found.slice(0, 3).map((item) => item.reason),
    ["Happening today; protect time around this event.", "Upcoming event in 1 day.", "Upcoming event in 2 days."],
  );
  assert.equal(new Set(found.map((item) => item.id)).size, 8, "each day keeps its own suggestion");
  for (const item of found) {
    assert.deepEqual(item.related, { type: "EVENT", id: "e1", label: "Event" });
    assert.equal(item.actionHref, "/events?event=e1", "the Events page opens stored events by their id");
  }

  assert.deepEqual(plannerAnswer(upcoming(found)), {
    text: "- Morning run: Happening today; protect time around this event.",
    sources: [{ kind: "event", id: "e1", title: "Morning run", href: "/events?event=e1" }],
  });
});

test("an event that doesn't repeat keeps its own id", () => {
  const once: PlannerEvent = { id: "e2", title: "Dentist", startTime: "2026-12-04T15:00:00.000Z", endTime: "2026-12-04T16:00:00.000Z", recurrence: "NONE" };
  const [only, ...rest] = suggestions([once]);
  assert.deepEqual(rest, []);
  assert.equal(only.reason, "Upcoming event in 1 day.");
  assert.deepEqual(only.related, { type: "EVENT", id: "e2", label: "Event" });
  assert.equal(only.actionHref, "/events?event=e2");
});
