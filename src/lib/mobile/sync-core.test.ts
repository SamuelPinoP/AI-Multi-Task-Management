// Sync with the Android app (#688) without the database: the request, the cursor and its pages, the items as
// the phone sees them, and the rules a change has to meet. The database's part is in tests/e2e/mobile-sync.spec.ts.
import assert from "node:assert/strict";
import test from "node:test";
import {
  KNOWS_NOTHING,
  NOT_IN_PROJECT,
  RECORDS,
  SYNC_KINDS,
  SYNC_LAG_MS,
  SYNC_MAX_CHANGES,
  SYNC_RECORD_DAYS,
  UNREADABLE,
  changedWithIt,
  changesOwnerFields,
  checkParent,
  circularBlockers,
  createdAtFrom,
  decodeCursor,
  encodeCursor,
  eventFields,
  eventValues,
  gotAssigneesUntold,
  isCursorExpired,
  knowsToo,
  labelFields,
  labelValues,
  mayGoBack,
  memberName,
  mergeStreams,
  nextCursor,
  noteFields,
  noteValues,
  parseDay,
  parseSyncRequest,
  projectFields,
  projectValues,
  savedDifferently,
  sentBlockers,
  sentId,
  sentParent,
  startCursor,
  syncItem,
  taskAssignee,
  taskDetailValues,
  taskFields,
  taskLabelIds,
  taskNote,
  taskValues,
  trashedAt,
  versionOf,
  withoutAssignee,
  withoutPreviews,
  type ItemRecord,
  type Knows,
  type StreamEntry,
  type StreamKey,
  type SyncCursor,
} from "./sync-core";

const NOW = new Date("2026-12-20T12:00:00.000Z");
const UUID = "0b7e9a52-3c1d-4f6e-8a9b-1c2d3e4f5a6b";
const DAY = 86_400_000;
/** What a version of the app with subtasks and assignees (#742) says it knows. */
const KNOWS_BOTH: Knows = { ...KNOWS_NOTHING, subtasks: true, assignees: true };
/** The same with files (#748), and then with recordings too (#783). */
const KNOWS_FILES: Knows = { ...KNOWS_BOTH, attachments: true };
const KNOWS_RECORDINGS: Knows = { ...KNOWS_FILES, recordings: true };
/** And then with the rest of a task (#787). */
const KNOWS_DETAILS: Knows = { ...KNOWS_RECORDINGS, taskDetails: true };

// ---- The request

test("a request has an account, a cursor and changes, each checked on its own", () => {
  const parsed = parseSyncRequest({
    account: "person",
    cursor: null,
    push: "phone-address",
    changes: [
      { kind: "task", id: UUID, version: null, deletedAt: null, fields: { title: "Call Ana" } },
      { kind: "note", id: "cjld2cjxh0000qzrmn831i7rn", version: "abc", deletedAt: "2026-12-19T08:00:00.000Z", fields: {} },
      { kind: "goal", id: UUID, version: null, deletedAt: null, fields: {} },
      { kind: "task", id: "not a uuid", version: null, deletedAt: null, fields: {} },
      { kind: "project", id: "cjld2cjxh0000qzrmn831i7rn", version: null, deletedAt: null, fields: {} },
      { kind: "event", id: UUID, version: null, deletedAt: "yesterday", fields: {} },
    ],
  });
  assert.ok(parsed.ok);
  const { account, cursor, changes, push } = parsed.request;
  assert.equal(account, "person");
  assert.equal(cursor, null);
  // Where the phone's push messages go (#689), kept with its connection.
  assert.equal(push, "phone-address");
  assert.deepEqual(changes[0], { ok: true, change: { kind: "task", id: UUID, version: null, deletedAt: null, fields: { title: "Call Ana" } } });
  assert.ok(changes[1].ok && changes[1].change.deletedAt?.toISOString() === "2026-12-19T08:00:00.000Z");
  assert.deepEqual(changes[2], { ok: false, kind: "goal", id: UUID, reason: "AI Multi doesn't sync this kind of item." });
  // A new project's ID is the phone's UUID; any other ID is one AI Multi gave out, so a change to it has a version.
  assert.deepEqual(changes.slice(3).map((change) => change.ok || change.reason), [UNREADABLE, UNREADABLE, UNREADABLE]);
});

test("a new item has an ID the phone made, and a task, note or event can also have the one AI Multi gave it (#750)", () => {
  const readsNew = (id: string) => {
    const parsed = parseSyncRequest({ changes: SYNC_KINDS.map((kind) => ({ kind, id, version: null, fields: { title: "Call Ana" } })) });
    assert.ok(parsed.ok);
    return Object.fromEntries(parsed.request.changes.map((change, index) => [SYNC_KINDS[index], change.ok || change.reason]));
  };
  assert.deepEqual(readsNew(UUID), { project: true, label: true, task: true, note: true, event: true });
  // Deleted for good here while the phone changed it, it goes back. Projects and labels have no trash, so they never do.
  assert.deepEqual(readsNew("cjld2cjxh0000qzrmn831i7rn"), { project: UNREADABLE, label: UNREADABLE, task: true, note: true, event: true });
  assert.deepEqual(readsNew("not an id"), Object.fromEntries(SYNC_KINDS.map((kind) => [kind, UNREADABLE])));
});

test("an item deleted for good goes back only for those who could see it by its last record (#750)", () => {
  const records: ItemRecord[] = [
    { itemId: "own", userId: "ana", projectId: null },
    { itemId: "own-in-a-project-ana-left", userId: "ana", projectId: "old" },
    { itemId: "a-teammate's", userId: "ben", projectId: "shared" },
    { itemId: "a-former-teammate's", userId: "ben", projectId: "old" },
    { itemId: "a-stranger's", userId: "eva", projectId: null },
    // Ben moved it out of the project they share, where Ana saw it, and deleted it later.
    { itemId: "moved-out", userId: "ben", projectId: "shared" },
    { itemId: "moved-out", userId: "ben", projectId: null },
    // And the other way round.
    { itemId: "moved-in", userId: "ben", projectId: "old" },
    { itemId: "moved-in", userId: "ben", projectId: "shared" },
    // Its owner's account was deleted, and this may be from long before that.
    { itemId: "a-deleted-account's", userId: "dan", projectId: "shared" },
  ];
  const owners = new Set(["ana", "ben", "eva"]);
  const back = (userId: string, ...projects: string[]) => [...mayGoBack(records, owners, { userId, projects: new Set(projects) })];
  assert.deepEqual(back("ana", "shared"), ["own", "own-in-a-project-ana-left", "a-teammate's", "moved-in"]);
  assert.deepEqual(back("ana"), ["own", "own-in-a-project-ana-left"]);
  assert.deepEqual(back("eva"), ["a-stranger's"]);
  assert.deepEqual(back("someone-new"), []);
  // Nothing recorded: an ID AI Multi never gave out, or an item deleted longer ago than it keeps records.
  assert.deepEqual([...mayGoBack([], owners, { userId: "ana", projects: new Set(["shared"]) })], []);
});

test("a request that isn't one is refused whole", () => {
  const empty = parseSyncRequest({});
  assert.ok(empty.ok, "everything may be left out");
  assert.deepEqual(empty.request, { account: null, cursor: null, changes: [], push: null, knows: KNOWS_NOTHING });
  for (const body of [null, [], "sync", { account: 7 }, { cursor: {} }, { changes: {} }, { changes: [{ id: "x" }] }, { push: true }, { knows: "subtasks" }, { knows: [1] }]) {
    assert.equal(parseSyncRequest(body).ok, false, JSON.stringify(body));
  }
  const tooMany = Array.from({ length: SYNC_MAX_CHANGES + 1 }, () => ({ kind: "task", id: UUID, version: null, fields: {} }));
  assert.deepEqual(parseSyncRequest({ changes: tooMany }), { ok: false, error: "A request has at most 100 changes." });
});

test("an app says what it knows, one thing at a time, and AI Multi passes over what it doesn't have itself", () => {
  const knows = (value: unknown) => {
    const parsed = parseSyncRequest({ knows: value });
    return parsed.ok && parsed.request.knows;
  };
  for (const value of [undefined, null, [], ["sections"]]) assert.deepEqual(knows(value), KNOWS_NOTHING, JSON.stringify(value));
  assert.deepEqual(knows(["subtasks", "assignees"]), KNOWS_BOTH);
  assert.deepEqual(knows(["assignees", "sections"]), { ...KNOWS_NOTHING, assignees: true });
  assert.deepEqual(knows(["attachments"]), { ...KNOWS_NOTHING, attachments: true });
  assert.deepEqual(knows(["subtasks", "assignees", "attachments", "recordings"]), KNOWS_RECORDINGS);
  assert.deepEqual(knows(["subtasks", "assignees", "attachments", "startTimes", "recordings", "taskDetails"]), KNOWS_DETAILS);
});

test("the answer names what AI Multi knows too, and says nothing of it to an app that named nothing (#754)", () => {
  assert.deepEqual(knowsToo(KNOWS_BOTH), { knows: ["subtasks", "assignees"] });
  assert.deepEqual(knowsToo({ ...KNOWS_NOTHING, subtasks: true }), { knows: ["subtasks"] });
  assert.deepEqual(knowsToo({ ...KNOWS_NOTHING, assignees: true }), { knows: ["assignees"] });
  assert.deepEqual(knowsToo(KNOWS_FILES), { knows: ["subtasks", "assignees", "attachments"] });
  assert.deepEqual(knowsToo(KNOWS_RECORDINGS), { knows: ["subtasks", "assignees", "attachments", "recordings"] });
  assert.deepEqual(knowsToo(KNOWS_DETAILS), { knows: ["subtasks", "assignees", "attachments", "recordings", "taskDetails"] });
  const answer = { account: "u1", push: false };
  assert.equal(JSON.stringify({ ...answer, ...knowsToo(KNOWS_NOTHING) }), JSON.stringify(answer));
});

test("days are yyyy-MM-dd and real", () => {
  assert.equal(parseDay("2026-02-28")?.toISOString(), "2026-02-28T00:00:00.000Z");
  for (const value of ["2026-02-30", "2026-2-3", "28/02/2026", "", null, 20260228]) assert.equal(parseDay(value), null, String(value));
});

// ---- The cursor

const cursor = (overrides: Partial<SyncCursor> = {}): SyncCursor => ({ p: { t: NOW.getTime() - 60_000, k: 2, i: "task-a" }, b: NOW.getTime() - DAY, a: 1, r: null, ...overrides });

test("a cursor comes back as it went out, and anything else is no cursor", () => {
  for (const value of [cursor(), cursor({ r: NOW.getTime() - 5_000 }), cursor({ p: { t: 5, k: RECORDS, i: "123" } }), startCursor(NOW.getTime(), 0)]) {
    assert.deepEqual(decodeCursor(encodeCursor(value)), value);
  }
  const forged = (parts: unknown[]) => `1.${Buffer.from(JSON.stringify(parts)).toString("base64url")}`;
  for (const value of ["", "1.", "2.W10", "1.not-base64!", forged([1, 2, "a", 3, 4]), forged([-1, 2, "a", 3, 4, null]), forged([1, 9, "a", 3, 4, null]), forged([1, RECORDS, "x", 3, 4, null]), "1." + "A".repeat(600)]) {
    assert.equal(decodeCursor(value), null, value);
  }
});

test("a cursor goes on only for an app that knows the same: one updated since reads everything again (#742)", () => {
  const known: Knows[] = [KNOWS_NOTHING, { ...KNOWS_NOTHING, subtasks: true }, { ...KNOWS_NOTHING, assignees: true }, KNOWS_BOTH, KNOWS_FILES, KNOWS_RECORDINGS, KNOWS_DETAILS];
  for (const [from, had] of known.entries()) {
    for (const [to, has] of known.entries()) {
      assert.deepEqual(decodeCursor(encodeCursor(cursor(), had), has), from === to ? cursor() : null, `${JSON.stringify(had)} to ${JSON.stringify(has)}`);
    }
  }
});

test("a cursor from before the answer said what AI Multi knows is told apart, if its app got assignees with it (#754)", () => {
  // As it went out then to an app that named both.
  const both = "1.WzE3OTc3Njc5NDAwMDAsMiwidGFzay1hIiwxNzk3NjgxNjAwMDAwLDEsbnVsbCxbInN1YnRhc2tzIiwiYXNzaWduZWVzIl1d";
  assert.equal(gotAssigneesUntold(both), true);
  assert.equal(decodeCursor(both, KNOWS_BOTH), null);
  for (const value of [encodeCursor(cursor()), encodeCursor(cursor(), KNOWS_BOTH), encodeCursor(cursor(), { ...KNOWS_NOTHING, assignees: true }), "", "1.", "1.not-base64!", "1.bnVsbA"]) {
    assert.equal(gotAssigneesUntold(value), false, value);
  }
  const subtasks = `1.${Buffer.from(JSON.stringify([5, 2, "task-a", 3, 1, null, ["subtasks"]])).toString("base64url")}`;
  assert.equal(gotAssigneesUntold(subtasks), false, "a subtask was new to the phone, so nothing of it is missing there");
});

test("a cursor expires once the records it needs may be gone", () => {
  const now = NOW.getTime();
  assert.equal(isCursorExpired(cursor({ b: now - (SYNC_RECORD_DAYS - 1) * DAY }), now), false);
  assert.equal(isCursorExpired(cursor({ b: now - (SYNC_RECORD_DAYS + 1) * DAY }), now), true);
  // One from a clock far ahead of this one can't be trusted either.
  assert.equal(isCursorExpired(cursor({ p: { t: now + 2 * DAY, k: 0, i: "" } }), now), true);
});

test("a page with more after it goes on from its last entry, and the last page goes back to what may still come", () => {
  const now = NOW.getTime();
  const safe = now - SYNC_LAG_MS;
  const from = cursor({ p: { t: safe - 120_000, k: 1, i: "label" }, b: safe - 120_000 });

  // Everything on the page is settled: nothing can still turn up behind it.
  const settled = nextCursor(from, { t: safe - 60_000, k: 2, i: "task-b" }, true, now, []);
  assert.deepEqual(settled, { ...from, p: { t: safe - 60_000, k: 2, i: "task-b" } });

  // A page that reaches into the last SYNC_LAG_MS remembers from when a change may still turn up.
  const recent = nextCursor(from, { t: now - 1_000, k: 3, i: "note" }, true, now, []);
  assert.equal(recent.r, safe);
  const later = nextCursor(recent, { t: now, k: 4, i: "event" }, true, now + 10_000, []);
  assert.equal(later.r, safe, "it keeps the earliest");

  // Read to the end, it starts again from there, and counts the changes of access it has seen.
  const end = nextCursor(later, { t: now, k: 4, i: "event-2" }, false, now + 10_000, [safe - 1, safe + 1, now]);
  assert.deepEqual(end, { p: { t: safe, k: -1, i: "" }, b: safe, a: 2, r: null });

  // An empty page moves the cursor up to what is settled.
  const idle = nextCursor(end, null, false, now + 3_600_000, []);
  assert.deepEqual(idle.p, { t: now + 3_600_000 - SYNC_LAG_MS, k: -1, i: "" });
});

test("sources are merged by time, then kind, and say when more is left", () => {
  const entry = (t: number, k: number, i: string): StreamEntry<string> => ({ key: { t, k, i }, value: `${t}/${k}/${i}` });
  const sources = [[entry(1, 0, "p"), entry(5, 0, "q")], [entry(1, 2, "a"), entry(2, 2, "b"), entry(5, 2, "c")], [entry(1, RECORDS, "9")]];
  assert.deepEqual(mergeStreams(sources, 10), { entries: sources.flat().sort((x, y) => x.key.t - y.key.t || x.key.k - y.key.k), more: false });
  const page = mergeStreams(sources, 4);
  assert.deepEqual(page.entries.map((e) => e.value), ["1/0/p", "1/2/a", "1/5/9", "2/2/b"]);
  assert.equal(page.more, true);
});

/** A stand-in for the database: entries become visible when their transaction commits, up to SYNC_LAG_MS after their time. */
function simulate(seed: number) {
  let state = seed;
  const random = () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
  const start = NOW.getTime();
  const all: { key: StreamKey; commit: number }[] = [];
  for (let n = 0; n < 400; n += 1) {
    const t = start - 600_000 + Math.floor(random() * 1_200_000);
    // Some share a time, as a statement that changes many rows does.
    const time = random() < 0.2 && all.length ? all[all.length - 1].key.t : t;
    const k = random() < 0.3 ? RECORDS : Math.floor(random() * 5);
    all.push({ key: { t: time, k, i: k === RECORDS ? String(1000 + n) : `id-${String(n).padStart(4, "0")}` }, commit: time + Math.floor(random() * SYNC_LAG_MS) });
  }
  const after = (a: StreamKey, b: StreamKey) => a.t !== b.t ? a.t > b.t : a.k !== b.k ? a.k > b.k : a.k === RECORDS ? Number(a.i) > Number(b.i) : a.i > b.i;
  const byKey = (a: StreamKey, b: StreamKey) => (after(a, b) ? 1 : after(b, a) ? -1 : 0);

  const delivered = new Map<string, number>();
  const firstSeen = new Map<string, number>();
  let cursorNow: SyncCursor | null = null;
  const pageSize = 7;
  // The phone syncs every 20 seconds, reading pages until there are no more.
  const syncs: number[] = [];
  for (let readAt = start - 600_000; readAt <= start + 700_000; readAt += 20_000) {
    syncs.push(readAt);
    let from: SyncCursor = cursorNow ?? startCursor(readAt, 0);
    for (let guard = 0; guard < 500; guard += 1) {
      const sources = [0, 1, 2, 3, 4, RECORDS].map((k) =>
        all
          .filter((entry) => entry.key.k === k && entry.commit <= readAt && after(entry.key, from.p) && (k !== RECORDS || entry.key.t >= from.b))
          .map((entry) => ({ key: entry.key, value: entry }))
          .sort((a, b) => byKey(a.key, b.key))
          .slice(0, pageSize + 1),
      );
      const { entries, more } = mergeStreams(sources, pageSize);
      for (const entry of entries) {
        const id = `${entry.key.k}/${entry.key.i}`;
        delivered.set(id, (delivered.get(id) ?? 0) + 1);
        if (!firstSeen.has(id)) firstSeen.set(id, readAt);
      }
      from = nextCursor(from, entries.at(-1)?.key ?? null, more, readAt, []);
      assert.deepEqual(decodeCursor(encodeCursor(from)), from);
      if (!more) break;
    }
    cursorNow = from;
  }
  return { all, delivered, firstSeen, syncs };
}

test("the cursor never skips a change, even one that commits late or shares its time with others", () => {
  for (const seed of [1, 7, 42, 2026, 99_991]) {
    const { all, delivered, firstSeen, syncs } = simulate(seed);
    // Rows from before the phone's first sync come with the first read; records from before it aren't needed.
    const needed = all.filter((entry) => entry.key.k !== RECORDS || entry.key.t >= NOW.getTime() - 600_000 - SYNC_LAG_MS);
    // Each comes with the first sync after its transaction committed, never later.
    const late = needed.filter((entry) => firstSeen.get(`${entry.key.k}/${entry.key.i}`) !== syncs.find((readAt) => readAt >= entry.commit));
    assert.deepEqual(late, [], `seed ${seed}`);
    const repeats = [...delivered.values()].filter((count) => count > 3).length;
    assert.ok(repeats < needed.length / 4, `seed ${seed}: most changes come once or twice (${repeats} came more often)`);
  }
});

// ---- Items as the phone sees them

test("each kind's fields are the phone's names, with days as yyyy-MM-dd and empty texts as null", () => {
  const createdAt = new Date("2026-11-01T09:30:00.000Z");
  assert.deepEqual(projectFields({ name: "Launch", description: "", color: null, status: "ACTIVE", priority: "HIGH", createdAt }), {
    name: "Launch",
    description: null,
    color: null,
    status: "ACTIVE",
    priority: "HIGH",
    createdAt: "2026-11-01T09:30:00.000Z",
  });
  assert.deepEqual(labelFields({ name: "Bug", color: "#e11d48", projectId: "p1", createdAt }), { name: "Bug", color: "#e11d48", projectId: "p1", createdAt: "2026-11-01T09:30:00.000Z" });
  const task = taskFields(
    {
      title: "Ship it",
      description: null,
      status: "DONE",
      completedAt: new Date("2026-12-01T10:00:00.000Z"),
      priority: "NONE",
      // Stored at midnight UTC, as on Vercel, and at local midnight elsewhere: the same day either way.
      dueDate: new Date("2026-12-24T00:00:00.000Z"),
      projectId: null,
      createdAt,
    },
    ["l2", "l1"],
  );
  assert.equal(task.dueDate, "2026-12-24");
  assert.deepEqual(task.labelIds, ["l1", "l2"]);
  assert.equal(task.completedAt, "2026-12-01T10:00:00.000Z");
  assert.deepEqual(noteFields({ title: "", content: "Milk", createdAt }), { title: null, content: "Milk", createdAt: "2026-11-01T09:30:00.000Z" });
});

const PROJECT = { name: "Launch", description: "Spring", color: "#2563eb", status: "ACTIVE", priority: "HIGH", createdAt: new Date("2026-11-01T09:30:00.000Z") };
const TASK = {
  title: "Ship it",
  description: null,
  status: "DONE",
  completedAt: new Date("2026-12-01T10:00:00.000Z"),
  priority: "NONE",
  dueDate: new Date("2026-12-24T00:00:00.000Z"),
  projectId: "p1",
  createdAt: new Date("2026-11-01T09:30:00.000Z"),
  parentId: "t0",
  assigneeId: "m1",
};

test("an app that says nothing gets, to the letter, what it got before subtasks and assignees synced (#742)", () => {
  // Written down from the code as it was then. Installed versions have these versions and cursors on the phone: a
  // new field here would make every item they hold look changed.
  const project = projectFields(PROJECT);
  assert.equal(JSON.stringify(project), '{"name":"Launch","description":"Spring","color":"#2563eb","status":"ACTIVE","priority":"HIGH","createdAt":"2026-11-01T09:30:00.000Z"}');
  assert.equal(versionOf(project, null), "talKCzljYieTrJLijN17Bg");
  assert.equal(
    JSON.stringify(syncItem("task", "t1", taskFields(TASK, ["l2", "l1"]), NOW, null)),
    '{"kind":"task","id":"t1","version":"JQx1RwwA7N7QRBrhWBTRM-","updatedAt":"2026-12-20T12:00:00.000Z","deletedAt":null,"fields":{"title":"Ship it","description":null,' +
      '"status":"DONE","completedAt":"2026-12-01T10:00:00.000Z","priority":"NONE","dueDate":"2026-12-24","projectId":"p1","labelIds":["l1","l2"],"createdAt":"2026-11-01T09:30:00.000Z"}}',
  );
  assert.equal(encodeCursor(cursor()), "1.WzE3OTc3Njc5NDAwMDAsMiwidGFzay1hIiwxNzk3NjgxNjAwMDAwLDEsbnVsbF0");
  assert.deepEqual(decodeCursor("1.WzE3OTc3Njc5NDAwMDAsMiwidGFzay1hIiwxNzk3NjgxNjAwMDAwLDEsbnVsbF0"), cursor());
});

test("an app that knows them gets a task's parent and assignee, and a project's people", () => {
  const today = taskFields(TASK, []);
  assert.deepEqual(taskFields(TASK, [], KNOWS_BOTH), { ...today, parentId: "t0", assigneeId: "m1" });
  assert.deepEqual(taskFields({ ...TASK, parentId: null, assigneeId: null }, [], KNOWS_BOTH), { ...today, parentId: null, assigneeId: null });
  assert.deepEqual(taskFields(TASK, [], { ...KNOWS_NOTHING, subtasks: true }), { ...today, parentId: "t0" });
  assert.deepEqual(taskFields(TASK, [], { ...KNOWS_NOTHING, assignees: true }), { ...today, assigneeId: "m1" });

  // Nothing but an ID and a name goes to the phone, whatever else the row has.
  const people = [{ id: "m1", name: "Ana Torres", email: "ana@example.com" }, { id: "m2", name: "bea@example.com", role: "EDITOR" }];
  const project = projectFields(PROJECT, people);
  assert.deepEqual(project, { ...projectFields(PROJECT), members: [{ id: "m1", name: "Ana Torres" }, { id: "m2", name: "bea" }] });
  assert.deepEqual(projectFields(PROJECT, []).members, []);
  assert.notEqual(versionOf(project, null), versionOf(projectFields(PROJECT, people.slice(1)), null), "someone leaving changes the project's version");
});

test("a task without its assignee has a version that no task has, so the phone takes the task again as it is (#754)", () => {
  const task = syncItem("task", "t1", taskFields({ ...TASK, description: "Long" }, ["l1"], KNOWS_BOTH), NOW, null);
  const { description, ...rest } = task.fields!;
  assert.equal(description, "Long");
  assert.deepEqual(withoutAssignee(task), { ...task, version: "unassigned", fields: { ...rest, assigneeId: null } });
  // Also a task that nobody has here: someone may have it on the phone, which looks at it again only for another version.
  const nobodys = syncItem("task", "t1", taskFields({ ...TASK, assigneeId: null }, ["l1"], KNOWS_BOTH), NOW, NOW);
  assert.notEqual(withoutAssignee(nobodys).version, nobodys.version);
  assert.equal(withoutAssignee(nobodys).deletedAt, NOW.toISOString());
});

test("an app that knows them gets the files on a task and a note, with their small pictures (#748)", () => {
  // Nothing but these goes to the phone, whatever else the row has.
  const rest = { userId: "m1", createdAt: NOW, recordingSeconds: null, recordingWords: null };
  const photo = { id: "f1", name: "Receipt.jpg", type: "image/jpeg", size: 2_048, checksum: "ab".repeat(32), previewType: "image/webp", preview: Buffer.from("small"), ...rest };
  const plan = { id: "f2", name: "Plan.pdf", type: "application/pdf", size: 9, checksum: "cd".repeat(32), previewType: null, preview: null, ...rest };
  const [onPhone, planOnPhone] = [
    { id: "f1", name: "Receipt.jpg", type: "image/jpeg", size: 2_048, checksum: "ab".repeat(32), previewType: "image/webp", preview: "c21hbGw=" },
    { id: "f2", name: "Plan.pdf", type: "application/pdf", size: 9, checksum: "cd".repeat(32), previewType: null, preview: null },
  ];
  const knows: Knows = { ...KNOWS_NOTHING, attachments: true };
  const note = { title: "Trip", content: "Milk", createdAt: TASK.createdAt };
  assert.deepEqual(noteFields({ ...note, attachments: [photo, plan] }, knows), { ...noteFields(note), attachments: [onPhone, planOnPhone] });
  assert.deepEqual(noteFields(note, knows), { ...noteFields(note), attachments: [] }, "none is said too");
  assert.deepEqual(taskFields({ ...TASK, attachments: [photo] }, [], knows), { ...taskFields(TASK, []), attachments: [onPhone] });

  // Everyone else's answers stay to the letter as they were, files or not.
  assert.equal(JSON.stringify(noteFields({ ...note, attachments: [photo] })), '{"title":"Trip","content":"Milk","createdAt":"2026-11-01T09:30:00.000Z"}');
  assert.deepEqual(noteFields({ ...note, attachments: [photo] }, KNOWS_BOTH), noteFields(note));
  assert.deepEqual(taskFields({ ...TASK, attachments: [photo] }, [], KNOWS_BOTH), taskFields(TASK, [], KNOWS_BOTH));

  // A file added or deleted is a new version of its item. The phone only reads them here: it attaches with a request of its own.
  const had = noteFields({ ...note, attachments: [photo] }, knows);
  const has = noteFields({ ...note, attachments: [photo, plan] }, knows);
  assert.notEqual(versionOf(had, null), versionOf(has, null));
  assert.deepEqual(savedDifferently({ attachments: [] }, had), { attachments: [onPhone] });
  assert.deepEqual(changedWithIt(had, { title: "Trip" }, had), {});

  // An answer that would get too big leaves out the pictures, and nothing else: it's the same version of the item.
  const item = syncItem("note", "n1", has, NOW, null);
  assert.deepEqual(withoutPreviews(item), { ...item, fields: { ...has, attachments: [{ ...onPhone, preview: null }, planOnPhone] } });
  const older = syncItem("note", "n1", noteFields(note), NOW, null);
  assert.deepEqual([withoutPreviews(older), withoutPreviews(syncItem("note", "n1", null, NOW, null)).fields], [older, null]);
});

/** A note with a recording (#783) and a photo, as the database has them. */
const VOICE_NOTE = {
  title: "Trip",
  content: "Milk",
  createdAt: new Date("2026-11-01T09:30:00.000Z"),
  attachments: [
    {
      id: "r1",
      name: "Recording.m4a",
      type: "audio/mp4",
      size: 144_000,
      checksum: "ef".repeat(32),
      previewType: null,
      preview: null,
      createdAt: new Date("2026-12-18T15:15:00.000Z"),
      recordingSeconds: 36,
      recordingWords: "PENDING" as const,
    },
    {
      id: "f1",
      name: "Receipt.jpg",
      type: "image/jpeg",
      size: 2_048,
      checksum: "ab".repeat(32),
      previewType: "image/webp",
      preview: Buffer.from("small"),
      createdAt: new Date("2026-12-19T08:00:00.000Z"),
      recordingSeconds: null,
      recordingWords: null,
    },
  ],
};
/** The same once another device wrote the recording's words. */
const WRITTEN_NOTE = { ...VOICE_NOTE, attachments: VOICE_NOTE.attachments.map((each) => (each.recordingWords ? { ...each, recordingWords: "WRITTEN" as const } : each)) };

test("an app that knows recordings gets when each was made, how long it is and what became of its words (#783)", () => {
  const { attachments } = noteFields(VOICE_NOTE, KNOWS_RECORDINGS);
  assert.deepEqual(attachments, [
    { ...VOICE_NOTE.attachments[0], createdAt: "2026-12-18T15:15:00.000Z" },
    { ...VOICE_NOTE.attachments[1], preview: "c21hbGw=", createdAt: "2026-12-19T08:00:00.000Z" },
  ]);
  // They come with the files, so an app that names only recordings gets neither.
  assert.deepEqual(noteFields(VOICE_NOTE, { ...KNOWS_NOTHING, recordings: true }), noteFields(VOICE_NOTE));

  // Words written elsewhere are a new version of the note, which is how the phone hears of them.
  const [had, has] = [noteFields(VOICE_NOTE, KNOWS_RECORDINGS), noteFields(WRITTEN_NOTE, KNOWS_RECORDINGS)];
  assert.notEqual(versionOf(had, null), versionOf(has, null));
  // Also when that happened while the phone's own change to the note was being saved: the answer to it says so.
  assert.deepEqual(changedWithIt(had, { title: "Trip" }, has), { attachments: has.attachments });
  assert.deepEqual(changedWithIt(had, { title: "Trip" }, had), {});
});

test("an app from before recordings gets one as a file, and to the letter what it got before (#783)", () => {
  // Written down from the code as it was then, with a sound file on the note.
  const older = { ...VOICE_NOTE, attachments: VOICE_NOTE.attachments.slice(0, 1) };
  assert.equal(
    JSON.stringify(syncItem("note", "n1", noteFields(older, KNOWS_FILES), NOW, null)),
    '{"kind":"note","id":"n1","version":"vnGMRchC7-UY2rZj_8wgW3","updatedAt":"2026-12-20T12:00:00.000Z","deletedAt":null,"fields":{"title":"Trip","content":"Milk","createdAt":"2026-11-01T09:30:00.000Z",' +
      `"attachments":[{"id":"r1","name":"Recording.m4a","type":"audio/mp4","size":144000,"checksum":"${"ef".repeat(32)}","previewType":null,"preview":null}]}}`,
  );
  const files = "2.WzE3OTc3Njc5NDAwMDAsMiwidGFzay1hIiwxNzk3NjgxNjAwMDAwLDEsbnVsbCxbInN1YnRhc2tzIiwiYXNzaWduZWVzIiwiYXR0YWNobWVudHMiXV0";
  assert.equal(encodeCursor(cursor(), KNOWS_FILES), files);
  assert.deepEqual(decodeCursor(files, KNOWS_FILES), cursor());
  // Nothing it can see changes when the words are written, so its copy of the note stays right.
  assert.equal(versionOf(noteFields(VOICE_NOTE, KNOWS_FILES), null), versionOf(noteFields(WRITTEN_NOTE, KNOWS_FILES), null));
  assert.deepEqual(noteFields(VOICE_NOTE, KNOWS_BOTH), noteFields(WRITTEN_NOTE));
});

/** The rest of a task (#787), as the database has it, with what blocks it as the person sees it. */
const DETAILED_TASK = { ...TASK, number: 142, recurrence: "WEEKLY", sectionId: "s1", blockedBy: ["t9", "t2"], goalId: "g1", noteId: "n1" };

test("an app that knows the rest of a task gets its number, repeat, section, blockers, goal and note (#787)", () => {
  const before = taskFields(TASK, ["l1"], KNOWS_RECORDINGS);
  const details = { number: 142, recurrence: "WEEKLY", sectionId: "s1", blockedBy: ["t2", "t9"], goalId: "g1", noteId: "n1" };
  assert.deepEqual(taskFields(DETAILED_TASK, ["l1"], KNOWS_DETAILS), { ...before, ...details });
  assert.deepEqual(taskFields(DETAILED_TASK, ["l1"], { ...KNOWS_NOTHING, taskDetails: true }), { ...taskFields(TASK, ["l1"]), ...details });
  // When it was made and finished went to every version already.
  assert.deepEqual([before.createdAt, before.completedAt], ["2026-11-01T09:30:00.000Z", "2026-12-01T10:00:00.000Z"]);
  const plain = { ...TASK, number: 7, recurrence: "NONE", sectionId: null, blockedBy: [], goalId: null, noteId: null };
  assert.deepEqual(taskFields(plain, [], KNOWS_DETAILS), { ...taskFields(TASK, [], KNOWS_RECORDINGS), number: 7, recurrence: "NONE", sectionId: null, blockedBy: [], goalId: null, noteId: null });

  // Each is part of the version, so a change to one on the web reaches the phone. The order of the blockers isn't.
  const version = (task: Partial<typeof DETAILED_TASK> = {}) => versionOf(taskFields({ ...DETAILED_TASK, ...task }, ["l1"], KNOWS_DETAILS), null);
  for (const change of [{ recurrence: "DAILY" }, { sectionId: "s2" }, { blockedBy: ["t2"] }, { goalId: "g2" }, { noteId: "n2" }]) assert.notEqual(version(change), version(), JSON.stringify(change));
  assert.equal(version({ blockedBy: ["t2", "t9"] }), version());
});

test("an app from before the rest of a task gets to the letter what it got before (#787)", () => {
  // Written down from the code as it was then. None of this shows there, so no change to it makes the phone's copy old.
  for (const task of [DETAILED_TASK, { ...DETAILED_TASK, recurrence: "NONE", sectionId: null, blockedBy: [], goalId: null, noteId: null }]) {
    assert.equal(
      JSON.stringify(syncItem("task", "t1", taskFields(task, ["l2", "l1"], KNOWS_RECORDINGS), NOW, null)),
      '{"kind":"task","id":"t1","version":"U73jH8Saw3Y6SKCsSYcx1V","updatedAt":"2026-12-20T12:00:00.000Z","deletedAt":null,"fields":{"title":"Ship it","description":null,' +
        '"status":"DONE","completedAt":"2026-12-01T10:00:00.000Z","priority":"NONE","dueDate":"2026-12-24","projectId":"p1","labelIds":["l1","l2"],"createdAt":"2026-11-01T09:30:00.000Z",' +
        '"parentId":"t0","assigneeId":"m1","attachments":[]}}',
    );
    assert.equal(versionOf(taskFields(task, ["l2", "l1"]), null), "JQx1RwwA7N7QRBrhWBTRM-", "the first versions too");
  }
  const before = "2.WzE3OTc3Njc5NDAwMDAsMiwidGFzay1hIiwxNzk3NjgxNjAwMDAwLDEsbnVsbCxbInN1YnRhc2tzIiwiYXNzaWduZWVzIiwiYXR0YWNobWVudHMiLCJyZWNvcmRpbmdzIl1d";
  assert.equal(encodeCursor(cursor(), KNOWS_RECORDINGS), before);
  assert.deepEqual(decodeCursor(before, KNOWS_RECORDINGS), cursor());
  // Once it's updated, it reads everything once more, and then goes on from where that ended.
  assert.equal(decodeCursor(before, KNOWS_DETAILS), null);
  assert.deepEqual(decodeCursor(encodeCursor(cursor(), KNOWS_DETAILS), KNOWS_DETAILS), cursor());
});

test("a member's name never has an email address in it", () => {
  for (const [name, shown] of [
    ["Ana Torres", "Ana Torres"],
    ["ana.torres@example.com", "ana.torres"],
    ["Ana ana.torres@example.com", "Ana ana.torres"],
    ["@ana", "@ana"],
    ["Ana @ Design", "Ana @ Design"],
  ]) {
    assert.equal(memberName(name), shown);
  }
});

test("an event shows its day, its start time and its last day in wall-clock time", () => {
  const allDay = eventFields({ title: "Trip", description: null, location: null, startTime: new Date("2026-12-24T00:00:00.000Z"), endTime: new Date("2026-12-27T00:00:00.000Z"), hasStartTime: false, recurrence: "NONE" });
  assert.deepEqual(allDay, { title: "Trip", description: null, location: null, date: "2026-12-24", startTime: null, endDate: "2026-12-27", repeats: "NONE" });
  const meeting = eventFields({ title: "Standup", description: "Daily", location: "Room 2", startTime: new Date("2026-12-21T09:15:00.000Z"), endTime: new Date("2026-12-21T09:30:00.000Z"), hasStartTime: true, recurrence: "WEEKLY" });
  assert.deepEqual(meeting, { title: "Standup", description: "Daily", location: "Room 2", date: "2026-12-21", startTime: "09:15", endDate: null, repeats: "WEEKLY" });
});

test("a version changes with what the phone sees, and with nothing else", () => {
  const fields = { title: "A", labelIds: ["l1", "l2"], projectId: null };
  const version = versionOf(fields, null);
  assert.equal(versionOf({ projectId: null, labelIds: ["l1", "l2"], title: "A" }, null), version, "the order of fields doesn't count");
  assert.notEqual(versionOf({ ...fields, title: "B" }, null), version);
  assert.notEqual(versionOf({ ...fields, labelIds: ["l1"] }, null), version, "a label deleted elsewhere changes it");
  assert.notEqual(versionOf(fields, NOW), version, "so does the trash");
  assert.match(version, /^[A-Za-z0-9_-]{22}$/);
  const gone = syncItem("task", "t1", null, NOW, NOW);
  assert.deepEqual(gone, { kind: "task", id: "t1", version: null, updatedAt: NOW.toISOString(), deletedAt: null, fields: null });
});

test("saved returns only what AI Multi saved differently, sets compared as sets", () => {
  const saved = { title: "Call Ana", description: null, labelIds: ["l1", "l2"], projectId: null, status: "TODO" };
  assert.deepEqual(savedDifferently({ title: "Call Ana", labelIds: ["l2", "l1"], unknown: "x" }, saved), {});
  assert.deepEqual(savedDifferently({ title: " Call Ana ", description: "", labelIds: ["l1", "l3"], projectId: "gone" }, saved), {
    title: "Call Ana",
    description: null,
    labelIds: ["l1", "l2"],
    projectId: null,
  });
});

test("an app that knows more also hears what else a change brought along (#742)", () => {
  const had = { title: "Book it", labelIds: ["l1"], projectId: "p1", parentId: null, assigneeId: "m1" };
  // Moved to another project, it left its label and its assignee behind, which the phone didn't say.
  const moved = { ...had, labelIds: [], projectId: "p2", assigneeId: null };
  assert.deepEqual(changedWithIt(had, { projectId: "p2" }, moved), { labelIds: [], assigneeId: null });
  assert.deepEqual(savedDifferently({ projectId: "p2" }, moved), {}, "the first versions hear only of what they sent");
  assert.deepEqual(changedWithIt(had, { title: "Book it" }, had), {});
  // A new subtask went where its parent is; what the phone left out of a new item is told too, unless it's empty.
  assert.deepEqual(changedWithIt(null, { title: "Call", projectId: "p1", parentId: "t0" }, { title: "Call", projectId: "p2", parentId: "t0", assigneeId: null, status: "TODO" }), { projectId: "p2", status: "TODO" });

  const members = [{ id: "m1", name: "Ana" }, { id: "m2", name: "Bea" }];
  assert.deepEqual(changedWithIt({ name: "Launch", members }, { priority: "HIGH" }, { name: "Launch", priority: "HIGH", members }), {});
  assert.deepEqual(savedDifferently({ members: [] }, { members }), { members }, "a project's people are only for the phone to read");
  assert.deepEqual(savedDifferently({ members: [members[0], { id: "m2", name: "Beatriz" }] }, { members }), { members });
});

test("a new item keeps the phone's time unless it can't be right", () => {
  assert.equal(createdAtFrom({ createdAt: "2026-03-01T08:00:00Z" }, NOW).toISOString(), "2026-03-01T08:00:00.000Z");
  for (const createdAt of [undefined, "2027-01-01T00:00:00Z", "1970-01-01T00:00:00Z", "March"]) assert.equal(createdAtFrom({ createdAt }, NOW), NOW);
  assert.equal(trashedAt(new Date(NOW.getTime() + 1_000), NOW), NOW);
});

// ---- The rules a change has to meet

test("only a project's owner changes more than its priority", () => {
  const current = { name: "Launch", description: null, color: "#2563eb", status: "ACTIVE" as const, priority: "NONE" as const };
  const priority = projectValues({ priority: "HIGH" }, current);
  assert.ok(!("refused" in priority) && priority.priority === "HIGH" && !changesOwnerFields(priority, current));
  const renamed = projectValues({ name: "  Launch 2  ", status: "PAUSED", color: "blue" }, current);
  assert.deepEqual(renamed, { ...current, name: "Launch 2" }, "an unknown status or color stays as it was");
  assert.ok(!("refused" in renamed) && changesOwnerFields(renamed, current));
  assert.deepEqual(projectValues({ name: " " }, current), { refused: "A project needs a name." });
  assert.deepEqual(projectValues({ name: "New", color: "#ABCDEF" }, null), { name: "New", description: null, color: "#abcdef", status: "ACTIVE", priority: "NONE" });
});

test("a label needs a short name, and gets a palette color", () => {
  assert.deepEqual(labelValues({ name: "  Needs   review " }, null, "#2563eb"), { name: "Needs review", color: "#2563eb" });
  assert.deepEqual(labelValues({ name: "Bug", color: "#E11D48" }, null), { name: "Bug", color: "#e11d48" });
  assert.deepEqual(labelValues({ name: "x".repeat(41) }, null), { refused: "A label's name can have 40 characters." });
  assert.deepEqual(labelValues({ name: "" }, null), { refused: "A label needs a name." });
  assert.deepEqual(labelValues({ color: "pink" }, { name: "Bug", color: "#e11d48" }), { name: "Bug", color: "#e11d48" });
});

test("a task's values: a title, AI Multi's statuses, its completion time and a project the person has", () => {
  const projects = new Set(["p1"]);
  const created = taskValues({ title: " Call Ana ", status: "DONE", completedAt: "2026-12-20T11:00:00Z", dueDate: "2026-12-24", projectId: "p1", priority: "LOW" }, null, projects, NOW);
  assert.ok(!("refused" in created));
  assert.equal(created.title, "Call Ana");
  assert.equal(created.completedAt?.toISOString(), "2026-12-20T11:00:00.000Z");
  assert.equal(taskFields({ ...created, createdAt: NOW }, []).dueDate, "2026-12-24");
  assert.equal(created.projectId, "p1");

  const current = { title: "Call Ana", description: null, status: "DONE" as const, completedAt: new Date("2026-12-19T00:00:00Z"), priority: "NONE" as const, dueDate: null, projectId: "p1" };
  const edited = taskValues({ projectId: "elsewhere", dueDate: "someday", status: "WAITING" }, current, projects, NOW);
  assert.deepEqual(edited, current, "what AI Multi can't use stays as it was");
  const reopened = taskValues({ status: "TODO" }, current, projects, NOW);
  assert.ok(!("refused" in reopened) && reopened.completedAt === null);
  const doneAgain = taskValues({ status: "DONE", completedAt: "2030-01-01T00:00:00Z" }, { ...current, status: "TODO", completedAt: null }, projects, NOW);
  assert.ok(!("refused" in doneAgain) && doneAgain.completedAt === NOW, "never done in the future");
  assert.ok(!("refused" in taskValues({ dueDate: null, projectId: null }, current, projects, NOW)));

  assert.deepEqual(taskValues({ title: "" }, null, projects, NOW), { refused: "A task needs a title." });
  assert.match((taskValues({ title: "x".repeat(2001) }, null, projects, NOW) as { refused: string }).refused, /under 2000 characters/);
});

test("a task's labels are its project's (or the person's own), at most 20", () => {
  const scope = new Set(Array.from({ length: 30 }, (_, n) => `l${n}`));
  assert.deepEqual(taskLabelIds(["l1", "other", "l1", 7], ["l9"], scope), ["l1"]);
  assert.deepEqual(taskLabelIds(undefined, ["l9", "old-project"], scope), ["l9"], "left out, it keeps those that still fit");
  assert.equal(taskLabelIds([...scope], [], scope).length, 20);
});

test("a subtask goes under a task the person sees and can change, one level deep", () => {
  assert.equal(sentParent({ parentId: "t0" }), "t0");
  for (const parentId of [undefined, null, "", 7]) assert.equal(sentParent({ parentId }), null);

  const projects = new Set(["p1"]);
  assert.equal(checkParent({ projectId: "p1", parentId: null }, projects), null);
  assert.equal(checkParent({ projectId: null, parentId: null }, projects), null, "a task of their own, without a project");
  assert.deepEqual(checkParent(undefined, projects), { refused: "Its parent task isn't on AI Multi." });
  assert.deepEqual(checkParent({ projectId: "p1", parentId: "t0" }, projects), { refused: "Subtasks can't have their own subtasks." });
  assert.deepEqual(checkParent({ projectId: "left", parentId: null }, projects), { refused: NOT_IN_PROJECT });
});

test("a task's assignee is someone in the project it's in, and stays behind when it moves", () => {
  const members = new Map([["m1", "p1"], ["m2", "p1"], ["n1", "p2"]]);
  const current = { projectId: "p1", assigneeId: "m1" };
  const elsewhere = { refused: "Only someone in the task's project can be assigned to it." };

  assert.deepEqual(taskAssignee({ title: "x" }, current, "p1", members), { assigneeId: "m1" }, "left out, it keeps its own");
  assert.deepEqual(taskAssignee({ assigneeId: "m2" }, current, "p1", members), { assigneeId: "m2" });
  for (const nobody of [null, ""]) assert.deepEqual(taskAssignee({ assigneeId: nobody }, current, "p1", members), { assigneeId: null });
  // Someone of another project, someone removed since, and what isn't an ID.
  for (const assigneeId of ["n1", "gone", 7]) assert.deepEqual(taskAssignee({ assigneeId }, current, "p1", members), elsewhere);

  assert.deepEqual(taskAssignee({ projectId: "p2" }, current, "p2", members), { assigneeId: null });
  assert.deepEqual(taskAssignee({ projectId: "p2", assigneeId: "n1" }, current, "p2", members), { assigneeId: "n1" });
  assert.deepEqual(taskAssignee({ projectId: "p2", assigneeId: "m1" }, current, "p2", members), elsewhere);
  assert.deepEqual(taskAssignee({ projectId: null, assigneeId: "m1" }, current, null, members), { refused: "Only a task in a project can be assigned to someone." });

  // The phone put it in a project the person can't use: it stays where it was, and so does who has it.
  assert.deepEqual(taskAssignee({ projectId: "closed", assigneeId: "x1" }, current, "p1", members), { assigneeId: "m1" });
  assert.deepEqual(taskAssignee({ projectId: "closed", assigneeId: "x1" }, null, null, members), { assigneeId: null });
  assert.deepEqual(taskAssignee({ projectId: "p1", assigneeId: "m2" }, null, "p1", members), { assigneeId: "m2" });
});

test("a task's repeat, section and goal are ones it can have on the web; anything else stays as it was (#787)", () => {
  const named = { sections: new Map([["s1", "p1"], ["s2", "p1"], ["far", "p2"]]), goals: new Set(["mine", "next"]) };
  const current = { recurrence: "WEEKLY" as const, sectionId: "s1", goalId: "mine", projectId: "p1", isOwnGoal: true };
  const kept = { recurrence: "WEEKLY", sectionId: "s1", goalId: "mine" };
  const after = (fields: Record<string, unknown>, projectId: string | null = "p1", now: Parameters<typeof taskDetailValues>[1] = current) => taskDetailValues(fields, now, projectId, named);

  assert.deepEqual(after({ title: "x" }), kept, "left out, it keeps its own");
  assert.deepEqual(after({ recurrence: "MONTHLY", sectionId: "s2", goalId: "next" }), { recurrence: "MONTHLY", sectionId: "s2", goalId: "next" });
  for (const none of [null, ""]) assert.deepEqual(after({ recurrence: "NONE", sectionId: none, goalId: none }), { recurrence: "NONE", sectionId: null, goalId: null });
  // A repeat this AI Multi doesn't have, another project's section, one that was deleted since, and someone else's goal.
  for (const fields of [{ recurrence: "YEARLY", sectionId: "far", goalId: "theirs" }, { recurrence: null, sectionId: "gone", goalId: 7 }]) assert.deepEqual(after(fields), kept);

  // A task that moves leaves its section behind, unless it goes straight into one of the new project's.
  assert.deepEqual(after({ projectId: "p2" }, "p2"), { ...kept, sectionId: null });
  assert.deepEqual(after({ projectId: "p2", sectionId: "far" }, "p2"), { ...kept, sectionId: "far" });
  assert.deepEqual(after({ projectId: "p2", sectionId: "s2" }, "p2"), { ...kept, sectionId: null });
  assert.deepEqual(after({ projectId: null, sectionId: "s2" }, null), { ...kept, sectionId: null }, "only a project has sections");
  // The phone put it in a section of a project the person can't use: it stays in its own.
  assert.deepEqual(after({ projectId: "closed", sectionId: "behind" }), kept);

  // Someone else's goal doesn't show on the phone, so "none" there doesn't take it off. One of the person's own takes its place.
  const theirs = { ...current, goalId: "theirs", isOwnGoal: false };
  assert.equal(after({ goalId: null }, "p1", theirs).goalId, "theirs");
  assert.equal(after({ goalId: "mine" }, "p1", theirs).goalId, "mine");

  const started = { recurrence: "NONE", sectionId: null, goalId: null };
  assert.deepEqual(after({}, "p1", null), started);
  assert.deepEqual(after({ recurrence: "DAILY", sectionId: "s1", goalId: "mine" }, "p1", null), { recurrence: "DAILY", sectionId: "s1", goalId: "mine" });
  assert.deepEqual(after({ recurrence: "often", sectionId: "far", goalId: null }, "p1", null), started);
});

test("a new task made from a note says so, and goes in the note's project unless another was picked (#787)", () => {
  const notes = new Map<string, string | null>([["n1", "p1"], ["own", null], ["left", "closed"]]);
  const projects = new Set(["p1", "p2"]);
  assert.deepEqual(taskNote({ noteId: "n1" }, null, notes, projects), { noteId: "n1", projectId: "p1" });
  assert.deepEqual(taskNote({ noteId: "n1" }, "p2", notes, projects), { noteId: "n1", projectId: "p2" });
  assert.deepEqual(taskNote({ noteId: "own" }, null, notes, projects), { noteId: "own", projectId: null });
  assert.deepEqual(taskNote({ noteId: "left" }, null, notes, projects), { noteId: "left", projectId: null }, "a project the person left");
  // One they can't see, or that AI Multi doesn't have, and a task that wasn't made from any.
  for (const noteId of ["other", null, undefined, 7]) assert.deepEqual(taskNote({ noteId }, "p1", notes, projects), { noteId: null, projectId: "p1" });
});

test("an ID the phone names is one AI Multi could have, and so is each of a task's blockers (#787)", () => {
  assert.equal(sentId({ goalId: "g1" }, "goalId"), "g1");
  for (const goalId of [undefined, null, "", 7, "a b", "\u0000", "x".repeat(101)]) assert.equal(sentId({ goalId }, "goalId"), null, String(goalId));
  assert.deepEqual(sentBlockers({ blockedBy: ["t2", "t1", "t2", "not an id", 7] }), ["t2", "t1"]);
  assert.deepEqual(sentBlockers({ blockedBy: [] }), []);
  for (const blockedBy of [undefined, null, "t1"]) assert.equal(sentBlockers({ blockedBy }), null);
});

test("tasks never end up waiting for each other, whatever one request changes (#787)", () => {
  // As on the web (createsDependencyCycle): c waits for b, and b for a.
  const edges = new Map([["c", ["b"]], ["b", ["a"]], ["a", []]]);
  const refused = (...changes: [id: string, before: string[], after: string[]][]) => [...circularBlockers(edges, changes.map(([id, before, after]) => ({ id, before, after })))];
  assert.deepEqual(refused(["a", [], ["a"]]), ["a"], "itself");
  assert.deepEqual(refused(["b", ["a"], ["a", "c"]]), ["b"]);
  assert.deepEqual(refused(["a", [], ["c"]]), ["a"], "through b");
  assert.deepEqual(refused(["c", ["b"], ["b", "a"]], ["d", [], ["c"]]), [], "a shortcut, and a task nobody waits for");

  // Two that are new to each other: the first is saved, and the one that would close the circle isn't.
  assert.deepEqual(refused(["x", [], ["y"]], ["y", [], ["x"]]), ["y"]);
  assert.deepEqual(refused(["x", [], ["y"]], ["y", [], ["z"]], ["z", [], ["x"]]), ["z"]);
  // Who waits for whom can turn round in one request, in either order.
  assert.deepEqual(refused(["b", ["a"], []], ["a", [], ["b"]]), []);
  assert.deepEqual(refused(["a", [], ["b"]], ["b", ["a"], []]), []);
  // But not by a change that is refused itself: b still waits for a then.
  assert.deepEqual(refused(["a", [], ["b"]], ["b", ["a"], ["b"]]).sort(), ["a", "b"]);

  // A circle that is there already, from two changes made at the same moment, holds up nothing else.
  const circle = new Map([["x", ["y"]], ["y", ["x"]]]);
  assert.deepEqual([...circularBlockers(circle, [{ id: "z", before: [], after: ["x"] }, { id: "x", before: ["y"], after: ["y", "w"] }, { id: "y", before: ["x"], after: [] }])], []);
});

test("a repeating task finished on the phone is done once, at the phone's time, and keeps its repeat, as on the web (#787)", () => {
  const projects = new Set(["p1"]);
  const row = { ...DETAILED_TASK, description: null, status: "IN_PROGRESS" as const, completedAt: null, priority: "NONE" as const, recurrence: "WEEKLY" as const };
  const finish = (task: Omit<typeof row, "status" | "completedAt"> & { status: "IN_PROGRESS" | "DONE"; completedAt: Date | null }, fields: Record<string, unknown>) => {
    const values = taskValues(fields, task, projects, NOW);
    assert.ok(!("refused" in values));
    return { ...task, ...values, ...taskDetailValues(fields, { ...task, isOwnGoal: true }, values.projectId, { sections: new Map(), goals: new Set() }) } as typeof task;
  };
  // Finished in the morning without a connection, and sent at noon.
  const offline = { status: "DONE", completedAt: "2026-12-20T08:15:00.000Z" };
  const done = finish(row, offline);
  assert.deepEqual(done, { ...row, status: "DONE", completedAt: new Date("2026-12-20T08:15:00.000Z") });
  // Sent twice, or finished on another device too: nothing changes any more, so nothing happens twice.
  assert.deepEqual(finish(done, offline), done);
  assert.deepEqual(finish(done, { status: "DONE", completedAt: "2026-12-20T09:00:00.000Z" }).status, "DONE");
  const [had, has] = [row, done].map((task) => taskFields(task, [], KNOWS_DETAILS));
  assert.deepEqual(changedWithIt(had, offline, has), {}, "it's saved as the phone has it");
});

test("two devices that change different parts of a task both keep their change (#787)", () => {
  const named = { sections: new Map([["s2", "p1"]]), goals: new Set<string>() };
  const save = (task: typeof DETAILED_TASK, fields: Record<string, unknown>) => ({ ...task, ...taskDetailValues(fields, { ...task, recurrence: task.recurrence as "WEEKLY", isOwnGoal: true }, task.projectId, named) }) as typeof DETAILED_TASK;
  const fieldsOf = (task: typeof DETAILED_TASK) => taskFields(task, [], KNOWS_DETAILS);
  const version = (task: typeof DETAILED_TASK) => versionOf(fieldsOf(task), null);

  const tablet = save(DETAILED_TASK, { sectionId: "s2" });
  // The phone's change was made to the version before, so it's answered with the task as the tablet left it, and goes again on that.
  assert.notEqual(version(tablet), version(DETAILED_TASK));
  const both = save(tablet, { recurrence: "MONTHLY" });
  assert.deepEqual(both, { ...DETAILED_TASK, sectionId: "s2", recurrence: "MONTHLY" });
  assert.deepEqual(changedWithIt(fieldsOf(tablet), { recurrence: "MONTHLY" }, fieldsOf(both)), {});
  // What someone changes while the phone's change is being saved comes with the answer to it.
  assert.deepEqual(changedWithIt(fieldsOf(tablet), { recurrence: "MONTHLY" }, fieldsOf({ ...both, blockedBy: ["t2"] })), { blockedBy: ["t2"] });
});

test("a task the phone made hears its number with the answer, and can't pick one (#787)", () => {
  const sent = { title: "Call Ana", status: "TODO", priority: "NONE", recurrence: "DAILY", sectionId: null, blockedBy: ["t9", "t2"], goalId: null, noteId: null };
  const saved = { ...sent, number: 143, blockedBy: ["t2", "t9"] };
  assert.deepEqual(changedWithIt(null, sent, saved), { number: 143 });
  assert.deepEqual(changedWithIt(null, { ...sent, number: 1 }, saved), { number: 143 });
  assert.deepEqual(changedWithIt(saved, { number: 143 }, saved), {});
});

test("a note needs a title or text", () => {
  assert.deepEqual(noteValues({ title: " ", content: " " }, null), { refused: "A note needs a title or some text." });
  assert.deepEqual(noteValues({ content: "Milk " }, null), { title: "", content: "Milk" });
  assert.deepEqual(noteValues({ title: "List" }, { title: "Old", content: "Milk" }), { title: "List", content: "Milk" });
});

test("an event moves by whole days, keeping its times on the wall, and keeps the rest", () => {
  const created = eventValues({ title: "Trip", date: "2026-12-24", startTime: "09:00" }, null);
  assert.deepEqual(created, { title: "Trip", description: null, location: null, startTime: new Date("2026-12-24T00:00:00.000Z"), endTime: null, hasStartTime: false });
  assert.deepEqual(eventValues({ title: "Trip" }, null), { refused: "An event needs a day." });

  const current = {
    title: "Conference",
    description: "Talks",
    location: "Lisbon",
    startTime: new Date("2026-12-21T09:00:00.000Z"),
    endTime: new Date("2026-12-23T17:00:00.000Z"),
    hasStartTime: true,
    recurrence: "NONE",
    repeatUntil: null,
  };
  const moved = eventValues({ date: "2026-12-28", endDate: "2027-01-05", repeats: "DAILY" }, current);
  assert.deepEqual(moved, { title: "Conference", description: "Talks", location: "Lisbon", startTime: new Date("2026-12-28T09:00:00.000Z"), endTime: new Date("2026-12-30T17:00:00.000Z"), hasStartTime: true });
  assert.deepEqual(eventValues({ location: "" }, current), { title: "Conference", description: "Talks", location: null, startTime: current.startTime, endTime: current.endTime, hasStartTime: true });

  const weekly = { ...current, recurrence: "WEEKLY", repeatUntil: new Date("2027-01-31T00:00:00.000Z") };
  assert.ok(!("refused" in eventValues({ date: "2027-01-30" }, weekly)));
  assert.deepEqual(eventValues({ date: "2027-02-01" }, weekly), { refused: "It repeats until 2027-01-31, so it can't start after that." });
});
