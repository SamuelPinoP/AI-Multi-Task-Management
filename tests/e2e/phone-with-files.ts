import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, type APIRequestContext, type APIResponse, type Page } from "@playwright/test";
import type { AttachAnswer, CheckIn, CheckInAnswer, SendLink } from "../../src/lib/attachments/core";
import type { SyncAttachment } from "../../src/lib/mobile/sync-core";
import { fixture } from "./attached-files";
import { connectPhone, newAddress } from "./phone";

// A phone whose Android app keeps the files on tasks and notes (#748), for mobile-files.spec.ts and recordings.spec.ts: it
// sends what a version of the app that keeps them does.

type Fields = Record<string, unknown> & { attachments?: SyncAttachment[] };
export type Item = { kind: string; id: string; version: string | null; deletedAt: string | null; fields: Fields | null };
export type Answer = { results: { status: string; version?: string }[]; items: Item[]; cursor: string; more: boolean; push: boolean; knows?: string[]; files?: string };
export type Parent = { kind: "note" | "task"; id: string };

/** What the version of the app that brought files says it knows, and one that knows a note's recordings too (#783). */
export const KNOWS = ["subtasks", "assignees", "attachments"];
export const KNOWS_RECORDINGS = [...KNOWS, "recordings"];
/** How soon something shows on a page that's open, once the server knows of it. */
export const SOON = { timeout: 10_000 };

export const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
export const bytesOf = (name: string) => readFileSync(fixture(name));
/** What attaching a file says, for one that AI Multi refuses. */
export const tinyFile = (parent: Parent) => ({ id: randomUUID(), parent, name: "a.txt", size: 1, checksum: "0".repeat(64), preview: null });

export async function json<T = { id: string }>(response: APIResponse): Promise<T> {
  expect(response.ok(), `${response.url()}: ${await response.text()}`).toBe(true);
  return (await response.json()) as T;
}

/**
 * A phone that keeps files, as the contract in #748 has it: it syncs, checks in when the sync's `files` isn't what its last
 * check-in answered, and then downloads, sends and deletes what it's told to, until there's nothing left to do.
 */
export async function phoneWithFiles(page: Page, request: APIRequestContext, { scopes, knows = KNOWS }: { scopes?: string[]; knows?: string[] } = {}) {
  const phone = await connectPhone(page, request, scopes);
  const address = newAddress();
  const items = new Map<string, Item>();
  const files = new Map<string, Buffer>();
  let cursor: string | null = null;
  let told: string | undefined;
  let answered: string | undefined;

  const call = (method: string, path: string, data?: unknown) =>
    request.fetch(`/api/mobile/${path}`, { method, headers: { authorization: `Bearer ${phone.token}` }, data });

  /** Sends changes and reads to the end. */
  async function sync(changes: unknown[] = []) {
    const results: Answer["results"] = [];
    for (let left = changes, more = true; more; left = []) {
      const answer: Answer = await json<Answer>(await call("POST", "sync", { account: phone.userId, cursor, knows, push: address, changes: left }));
      results.push(...answer.results);
      for (const item of answer.items) items.set(`${item.kind}:${item.id}`, item);
      ({ cursor, more, files: told } = answer);
    }
    return results;
  }

  async function checkIn(said: Partial<CheckIn> = {}) {
    const answer = await json<CheckInAnswer>(await call("POST", "attachments/device", { held: [...files.keys()], ...said }));
    for (const id of answer.drop) files.delete(id);
    answered = answer.version;
    return answer;
  }

  /** Straight to the cloud, with the headers it was told and nothing else. */
  async function send({ id, url, headers, checksum }: SendLink) {
    expect(sha256(files.get(id)!)).toBe(checksum);
    expect((await request.put(url, { headers, data: files.get(id)! })).status()).toBe(200);
    return id;
  }

  /** What it does when a push message comes: syncs, and does what there is to do about files. */
  async function catchUp(said: Partial<CheckIn> = {}) {
    await sync();
    if (told === answered && !Object.keys(said).length) return;
    for (let news: Partial<CheckIn> | null = said; news; ) {
      const { get, send: toSend } = await checkIn(news);
      for (const { id, url, size, checksum } of get) {
        const bytes = await (await request.get(url)).body();
        expect([bytes.length, sha256(bytes)]).toEqual([size, checksum]);
        files.set(id, bytes);
      }
      const sent: string[] = [];
      for (const link of toSend) sent.push(await send(link));
      news = get.length || sent.length ? { sent } : null;
    }
  }

  /**
   * Attaches a file, and sends it if another device needs it. `more` is what it says besides, as of a recording. It's a
   * fixture, unless `bytes` says what's in it.
   */
  async function attach(parent: Parent, name: string, preview: string | null = null, more: Record<string, unknown> = {}, bytes = bytesOf(name)) {
    const id = randomUUID();
    const answer = await json<AttachAnswer>(await call("POST", "attachments", { id, parent, name, size: bytes.length, checksum: sha256(bytes), preview, ...more }));
    files.set(id, bytes);
    if (answer.send) await catchUp({ sent: [await send(answer.send)] });
    return id;
  }

  /** Forgets how far it had read, as after a 410. */
  function startOver() {
    cursor = null;
    items.clear();
  }

  /** The names of the files on an item, or null when the phone doesn't have it. */
  const on = ({ kind, id }: Parent) => items.get(`${kind}:${id}`)?.fields?.attachments?.map((each) => each.name) ?? null;

  return { ...phone, address, items, files, call, sync, checkIn, catchUp, attach, startOver, on };
}
