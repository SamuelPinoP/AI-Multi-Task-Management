/**
 * Saving a note while it's typed (#619, #782): what's typed, what the server has of it, and the requests between the
 * two, one at a time. Nothing here is React's or the browser's, so the rules are unit tested:
 * src/components/notes/use-note-editor.ts gives it the real requests, the browser's storage and the page.
 */

/** A note's fields as the editor holds them: "" is no project. */
export type NoteFields = { title: string; content: string; projectId: string };

/** A note as the server answers with it. */
export type SavedNote = { id: string; title: string; content: string | null; projectId: string | null; updatedAt: string };

/** Why a note isn't saved: there's nothing in it, the session ended, there's no connection, or what the server said. */
export type SaveProblem = { kind: "empty" } | { kind: "session" } | { kind: "offline" } | { kind: "refused"; message: string };

/** A save the server turned down, or that needs the person to log in again. */
export class SaveFailure extends Error {
  readonly problem: SaveProblem;
  constructor(problem: SaveProblem) {
    super(problem.kind === "refused" ? problem.message : problem.kind);
    this.problem = problem;
  }
}

/** What the page shows. A new object after every change. */
export type NoteView = {
  /** Whether the server has the note: a new one goes there once something is typed. */
  stored: boolean;
  fields: NoteFields;
  /** The fields as the server has them. */
  saved: NoteFields;
  /** "new" until a new note is sent for the first time. */
  status: "new" | "saving" | "saved" | "failed";
  problem: SaveProblem | null;
  /** The fields show text that this browser had kept because it never reached the server. */
  restored: boolean;
};

export type NoteIo<Note extends SavedNote> = {
  /**
   * Sends the note: a change, or with `stored` false a new note, which the server makes only once however often it
   * comes. `leaving` is for a page that may be gone before the answer. Rejects with a SaveFailure, or with fetch's
   * TypeError when there's no connection.
   */
  send(request: { id: string; stored: boolean; fields: NoteFields; leaving: boolean }): Promise<Note>;
  /** Keeps in this browser what the server doesn't have yet (`stored`: of a note it has), or with null lets go of it. */
  keep(id: string, stored: boolean, fields: NoteFields | null): void;
  /** Calls `then` after a pause. Returns what gives it up. */
  after(ms: number, then: () => void): () => void;
};

/** The page around the editor. */
export type NoteHost<Note extends SavedNote> = {
  /** The server has a save, or with `made` a new note. `shown` is what the editor holds by now. */
  onSaved(note: Note, shown: NoteFields, made: boolean): void;
  /** Someone left the note with nothing in it, after the server had something. */
  onEmptied(id: string): void;
};

/** How long typing pauses before it's saved. A new note waits longer, as its first words name it in the project's activity. */
export const SAVE_PAUSE_MS = 250;
export const FIRST_SAVE_PAUSE_MS = 1_000;

export function sameFields(a: NoteFields, b: NoteFields) {
  return a.title === b.title && a.content === b.content && a.projectId === b.projectId;
}

/** Whether a note has neither a title nor text. The server doesn't keep one like that. */
export function isBlank(fields: Pick<NoteFields, "title" | "content">) {
  return !fields.title.trim() && !fields.content.trim();
}

export function fieldsOf(note: Pick<SavedNote, "title" | "content" | "projectId">): NoteFields {
  return { title: note.title, content: note.content ?? "", projectId: note.projectId ?? "" };
}

/** The fields as the server stores them, without the spaces and empty lines around them. */
function asStored({ title, content, projectId }: NoteFields): NoteFields {
  return { title: title.trim(), content: content.trim(), projectId };
}

function problemOf(error: unknown): SaveProblem {
  if (error instanceof SaveFailure) return error.problem;
  // fetch rejects with a TypeError when there's no connection.
  if (error instanceof TypeError) return { kind: "offline" };
  return { kind: "refused", message: "Could not save. Retrying when you type again." };
}

/** One open note. */
export class NoteSaver<Note extends SavedNote = SavedNote> {
  /** A new note has one before the server knows of it, so a note sent twice is still one note. */
  readonly id: string;
  private readonly io: NoteIo<Note>;
  private host: NoteHost<Note> | null = null;
  /** The last save, while no page has heard of it: a voice note (#784) is saved before its note opens. */
  private unheard: { note: Note; made: boolean } | null = null;
  private view: NoteView;
  private readonly listeners = new Set<() => void>();
  /** When the server last changed the note, as far as this page knows. */
  private updatedAt: string | null;
  /** The server's fields before kept text took their place, for Discard. */
  private restoredFrom: NoteFields | null = null;
  private entered = false;
  private left = false;
  private gone = false;
  /** Gives up the save that waits for a pause in the typing. */
  private stopWaiting: (() => void) | null = null;
  /** The save on its way, until the server has everything. */
  private sending: Promise<void> | null = null;
  /** The last fields that were sent for a page that may go away, while they're on their way. */
  private parting: NoteFields | null = null;
  /** What was sent beside it as the page was going. */
  private beside: Promise<Note | null>[] = [];
  /** False once two requests were on their way at once: they may have arrived in either order. */
  private sure = true;

  /** `note` is the server's copy, or for a new note the project it starts in and its new ID. */
  constructor(io: NoteIo<Note>, note: Note | { id: string; projectId: string | null; isNew: true }) {
    this.io = io;
    this.id = note.id;
    const stored = !("isNew" in note);
    const fields = stored ? fieldsOf(note) : { title: "", content: "", projectId: note.projectId ?? "" };
    this.updatedAt = stored ? note.updatedAt : null;
    this.view = { stored, fields, saved: fields, status: stored ? "saved" : "new", problem: null, restored: false };
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getView = () => this.view;

  /** Whether a save is on its way. */
  get busy() {
    return this.sending !== null;
  }

  /** Resolves once no save is on its way. */
  async rested() {
    while (this.sending) await this.sending;
  }

  attach(host: NoteHost<Note>) {
    this.host = host;
    if (!this.unheard) return;
    const { note, made } = this.unheard;
    this.unheard = null;
    host.onSaved(note, this.view.fields, made);
  }

  /** The note is on screen. The first time, `kept` is what this browser kept of it, if anything (#619), which goes back in and is saved. */
  enter(kept: NoteFields | null) {
    this.left = false;
    if (this.entered) return;
    this.entered = true;
    if (kept && !sameFields(kept, this.view.saved)) {
      this.restoredFrom = this.view.saved;
      this.show({ fields: kept, restored: true });
    }
    this.settle();
  }

  /** Something was typed or picked. */
  change(part: Partial<NoteFields>) {
    this.restoredFrom = null;
    this.show({ fields: { ...this.view.fields, ...part }, restored: false });
    this.settle();
  }

  /** Discard: back to the server's copy, which is saved again if the kept text already was. */
  discardRestored() {
    if (this.restoredFrom) this.change(this.restoredFrom);
  }

  /** Saves without waiting for a pause. */
  flush() {
    void this.run();
  }

  /** Saves everything typed so far. Answers whether the server has it all. */
  async save() {
    do await this.run();
    while (this.toSend() && this.view.status !== "failed");
    return this.view.stored && !this.unsent();
  }

  /**
   * The page is hidden or closing: what's typed goes now, beside a request that's still on its way and may end with the
   * page. The two can arrive in either order, so if the page lives on, the note goes once more, alone.
   */
  goingAway() {
    const { stored, fields } = this.view;
    // A page says that it's going more than once: hidden, then left.
    if (!this.toSend() || (this.parting && sameFields(this.parting, fields))) return;
    if (!this.sending) {
      void this.run(true);
      return;
    }
    this.waitNoMore();
    this.parting = fields;
    this.beside.push(this.io.send({ id: this.id, stored, fields, leaving: true }).catch(() => null));
  }

  /** The note closes. It's saved on the way out; left with nothing in it, it isn't kept. */
  leave() {
    this.left = true;
    if (this.gone) return;
    if (!isBlank(this.view.fields)) {
      void this.run(true);
      return;
    }
    this.waitNoMore();
    void Promise.resolve(this.sending).then(() => {
      if (this.left && this.view.stored && isBlank(this.view.fields)) this.host?.onEmptied(this.id);
    });
  }

  /** The note was deleted: nothing more of it is saved or kept. */
  forget() {
    this.gone = true;
    this.waitNoMore();
    this.io.keep(this.id, this.view.stored, null);
  }

  /**
   * The server's copy came again. If it changed since, say on the person's computer, it takes the place of what's shown,
   * unless something typed here hasn't been saved yet. Without this the next key pressed here would undo that change.
   */
  takeIn(note: SavedNote) {
    if (!this.view.stored || this.sending || this.stopWaiting || this.unsent()) return;
    if (this.updatedAt && note.updatedAt <= this.updatedAt) return;
    this.updatedAt = note.updatedAt;
    const fields = fieldsOf(note);
    if (sameFields(fields, asStored(this.view.fields))) return;
    this.restoredFrom = null;
    this.show({ fields, saved: fields, restored: false });
  }

  private show(part: Partial<NoteView>) {
    this.view = { ...this.view, ...part };
    for (const listener of this.listeners) listener();
  }

  /** Whether the editor holds something else than the server. */
  private unsent() {
    return !this.sure || !sameFields(this.view.fields, this.view.saved);
  }

  private toSend() {
    return !this.gone && this.unsent() && !isBlank(this.view.fields);
  }

  private waitNoMore() {
    this.stopWaiting?.();
    this.stopWaiting = null;
  }

  /** After a change: until the server has it, the browser keeps it, and a pause in the typing sends it. */
  private settle() {
    this.waitNoMore();
    const { stored, fields } = this.view;
    if (!this.toSend()) {
      this.io.keep(this.id, stored, null);
      if (!this.sending) this.rest();
      return;
    }
    this.io.keep(this.id, stored, fields);
    this.stopWaiting = this.io.after(stored ? SAVE_PAUSE_MS : FIRST_SAVE_PAUSE_MS, () => {
      this.stopWaiting = null;
      void this.run();
    });
  }

  /** What to say while there's nothing to send. */
  private rest() {
    if (!this.view.stored) this.show({ status: "new", problem: null });
    else if (isBlank(this.view.fields)) this.show({ status: "failed", problem: { kind: "empty" } });
    else this.show({ status: "saved", problem: null });
  }

  private run(leaving = false): Promise<void> {
    this.waitNoMore();
    this.sending ??= this.sendAll(leaving).finally(() => {
      this.sending = null;
    });
    return this.sending;
  }

  /** Sends what's typed until the server has it all. */
  private async sendAll(leaving: boolean) {
    while (this.toSend()) {
      const { stored, fields } = this.view;
      const last = leaving || this.left;
      this.show({ status: "saving", problem: null });
      if (last) this.parting = fields;
      let note: Note | null = null;
      let failure: unknown;
      try {
        note = await this.io.send({ id: this.id, stored, fields, leaving: last });
      } catch (error) {
        failure = error;
      }
      if (this.beside.length) {
        const others = await Promise.all(this.beside.splice(0));
        note = others.findLast(Boolean) ?? note;
        this.sure = !note;
      } else if (note) {
        this.sure = true;
      }
      this.parting = null;
      if (!note) {
        this.show({ status: "failed", problem: problemOf(failure) });
        return;
      }
      this.took(note, fields, !stored);
      // Someone is still typing: the next pause sends the rest.
      if (this.stopWaiting) return;
    }
    this.rest();
  }

  private took(note: Note, sent: NoteFields, made: boolean) {
    this.updatedAt = note.updatedAt;
    this.show({ stored: true, saved: sent });
    this.io.keep(this.id, true, this.toSend() ? this.view.fields : null);
    if (this.gone) return;
    if (this.host) this.host.onSaved(note, this.view.fields, made);
    else this.unheard = { note, made: made || Boolean(this.unheard?.made) };
  }
}
