import assert from "node:assert/strict";
import test from "node:test";
import { AGENT_LIMITS } from "./agent-loop";
import { systemPrompt } from "./prompt";
import { AGENT_TOOLS } from "./tools";

const turns = AGENT_LIMITS.maxModelRequests;

test("the prompt dates today in the person's time zone, for the dates the model works out (#310)", () => {
  // 3:30 PM UTC on Thursday: Friday has begun in Tokyo, while it's Thursday morning in Los Angeles.
  const realNow = new Date("2026-11-19T15:30:00.000Z");
  assert.match(systemPrompt({ realNow, turns, timeZone: "Asia/Tokyo" }), /It is Friday, November 20, 2026.* \(2026-11-20\) in the person's time zone, Asia\/Tokyo\./);
  assert.match(systemPrompt({ realNow, turns, timeZone: "America/Los_Angeles" }), /It is Thursday, November 19, 2026.* \(2026-11-19\) in the person's time zone, America\/Los_Angeles\./);
  assert.match(systemPrompt({ realNow, turns, timeZone: null }), /\(2026-11-19\) in the person's time zone, UTC\./);
  assert.match(systemPrompt({ realNow, turns, timeZone: null }), /"tomorrow at 3" is tomorrow's date at 15:00/);
});

test("the prompt gives this week's and next week's dates, Monday to Sunday, in the person's time zone (#504)", () => {
  const weeks = (realNow: string, timeZone: string | null) => /Weeks run Monday to Sunday: this week is (.+?), and next week is (.+?)\. /.exec(systemPrompt({ turns, realNow: new Date(realNow), timeZone }))?.slice(1);
  // Thursday, November 19, 2026 in Los Angeles, the evaluations' day: next week isn't the next 7 days.
  assert.deepEqual(weeks("2026-11-19T17:20:00.000Z", "America/Los_Angeles"), ["2026-11-16 to 2026-11-22 (2026-W47)", "2026-11-23 to 2026-11-29 (2026-W48)"]);
  // Sunday evening in UTC is already Monday in Tokyo, where a new week has begun.
  assert.deepEqual(weeks("2026-11-22T20:00:00.000Z", null), ["2026-11-16 to 2026-11-22 (2026-W47)", "2026-11-23 to 2026-11-29 (2026-W48)"]);
  assert.deepEqual(weeks("2026-11-22T20:00:00.000Z", "Asia/Tokyo"), ["2026-11-23 to 2026-11-29 (2026-W48)", "2026-11-30 to 2026-12-06 (2026-W49)"]);
  // Across the year: 2026 ends in its week 53, and next week is 2027's first.
  assert.deepEqual(weeks("2026-12-31T12:00:00.000Z", "UTC"), ["2026-12-28 to 2027-01-03 (2026-W53)", "2027-01-04 to 2027-01-10 (2027-W01)"]);
});

test("the prompt says a task number such as AM-142 names a task, never a time or a date (#486)", () => {
  const prompt = systemPrompt({ turns, realNow: new Date("2026-11-19T15:30:00.000Z"), timeZone: "America/Los_Angeles" });
  assert.match(prompt, /AM-142 is task number 142, never a time or a date/);
  assert.match(prompt, /give it to the tools wherever they take a task/);
});

test("the prompt asks for independent lookups in one turn and says how many turns a message gets, the last only answering or proposing (#603)", () => {
  const prompt = systemPrompt({ realNow: new Date("2026-11-19T15:30:00.000Z"), timeZone: "America/Los_Angeles", turns: 3 });
  assert.match(prompt, /make lookups that don't depend on each other in the same turn: you get at most 3 turns per message, and in the last one you can only answer or propose changes\./);
});

test("the prompt makes a request for feature ideas a ticket for each feature described, proposed at once, with more ideas only suggested (#632)", () => {
  const prompt = systemPrompt({ turns, realNow: new Date("2026-11-19T15:30:00.000Z"), timeZone: "America/Los_Angeles" });
  assert.match(
    prompt,
    /When the person asks for ideas or features to add to something they work on, those are tickets too: in your first turn, without looking anything up, propose one with create_ticket for each feature they describe\./,
  );
  assert.match(prompt, /Name a project only when they say which of their projects the tickets go in/);
  assert.match(prompt, /suggest one or two more features in a sentence each and offer to write tickets for them; when they describe none, suggest up to three that way and ask which ones to write up\./);
});

test("only a request for ideas or features gets more features and tickets offered, and a page a feature goes in gets a ticket unless the person says it exists (#637)", () => {
  const prompt = systemPrompt({ turns, realNow: new Date("2026-11-19T15:30:00.000Z"), timeZone: "America/Los_Angeles" });
  // "In your answer, suggest…" read as a rule for every answer: ticket after ticket ended with offers of more.
  assert.doesNotMatch(prompt, /In your answer, suggest/);
  assert.match(prompt, /Only in the answer to a request for ideas or features, suggest one or two more features/);
  assert.match(prompt, /\n4\. [^\n]*Suggest other features or offer more tickets only when they asked for ideas or features\.\n/);
  // "the Git page that shows all open and closed PRs" read as a page that exists, so it got no ticket.
  assert.match(
    prompt,
    /Whenever a feature goes in a page they describe by what it shows, such as .+, propose a ticket for that page too, unless they say it exists: they can untick it\./,
  );
  assert.match(prompt, /Name a project only when they say which of their projects the tickets go in; the app or page they're about isn't one\./);
  const ticketTool = AGENT_TOOLS.find((tool) => tool.name === "create_ticket");
  assert.match(ticketTool?.description ?? "", /one ticket for each feature they describe, and one for a page a feature goes in that they describe by what it shows, unless they say it exists;/);
});

test("the prompt makes an idea, said as what should change, a ticket proposed right away, but not a change to the person's own task (#603)", () => {
  const prompt = systemPrompt({ turns, realNow: new Date("2026-11-19T15:30:00.000Z"), timeZone: "America/Los_Angeles" });
  assert.match(prompt, /When the person only says what should change or what doesn't work in something they work on, .+, that is a request for a ticket too: propose one right away\./);
  assert.match(prompt, /create_ticket finds a project or a parent task by its name itself, so look nothing up first\./);
  assert.match(prompt, /When what should change is one of their own tasks, .+, propose that change to the task instead\./);
});

test("the prompt proposes a new note only when the person asks for one, never with a card number, and still can't change or delete notes (#635)", () => {
  const prompt = systemPrompt({ turns, realNow: new Date("2026-11-19T15:30:00.000Z"), timeZone: "America/Los_Angeles" });
  assert.match(prompt, /new calendar events such as a meeting or a deadline, new notes, and moving tasks to the Trash\./);
  assert.match(
    prompt,
    /Propose a new note with create_note only when the person asks for a note or to write something down, such as .+, and never with a password or a card or ID number in it; anything else they want done is a task or a ticket, as above\./,
  );
  assert.match(prompt, /You can't change or delete events, notes, goals or projects, or add to a note that exists; if asked to, say so/);
});

test("a deadline the person gives for work also gets an all-day event that day, beside the task's due date; a task only said to be due on a day gets none (#635)", () => {
  const prompt = systemPrompt({ turns, realNow: new Date("2026-11-19T15:30:00.000Z"), timeZone: "America/Los_Angeles" });
  assert.match(
    prompt,
    /A deadline the person gives for work they want done, such as .+, also gets an all-day event that day with create_event, such as .+, beside the task with that due date; a task only said to be due on a day, such as .+, gets no event./,
  );
});

test("the prompt writes the ticket for what the person wants, never its opposite: what they say people can, could or will do is what it lets them do (#634)", () => {
  const prompt = systemPrompt({ turns, realNow: new Date("2026-11-19T15:30:00.000Z"), timeZone: "America/Los_Angeles" });
  assert.match(prompt, /Write the ticket for what the person wants, never its opposite\./);
  assert.match(prompt, /What they say people can, could or will be able to do, such as .+, is what the ticket lets them do; what they say goes wrong, such as .+, is what it fixes\./);
  assert.match(prompt, /A ticket blocks, restricts or removes what people can do only when the person says it shouldn't be possible\./);
});

test("the prompt writes a ticket for each feature the person might add or asks the cost of, at once and without lookups, never asks whether to, and writes the tickets it offered once they're accepted, in any words (#643)", () => {
  const prompt = systemPrompt({ turns, realNow: new Date("2026-11-19T15:30:00.000Z"), timeZone: "America/Los_Angeles" });
  assert.match(
    prompt,
    /When the person says they might add a feature to something they work on, or asks whether one would be doable, hard or costly to build, such as .+, propose one with create_ticket for each feature in your first turn, without looking anything up, even when they ask you to search or check: their tasks, notes and projects don't say what building it takes\. Then answer their question in a sentence or two from your estimates\./,
  );
  assert.match(prompt, /Never ask whether to write a ticket a message calls for: write it, since the person reviews it before anything changes\./);
  assert.match(prompt, /When they accept tickets you offered, in any words, such as "yes", "write them up" or "create a task", propose each one with create_ticket right away, from what they said earlier in the chat, and give describedIn\./);
});
