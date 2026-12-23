import type { Db } from "@/lib/db-client";
import { prisma } from "@/lib/prisma";

export type ActivityAction =
  | "CREATED_NOTE"
  | "CREATED_TASK"
  | "COMPLETED_TASK"
  | "CREATED_EVENT"
  | "CREATED_PROJECT"
  | "COMMENTED"
  | "DELETED_ITEM"
  | "RESTORED_ITEM"
  /** A task changed through the AI assistant (#310). */
  | "UPDATED_TASK"
  /** Tasks came from another app (#489): one entry for the whole import. */
  | "IMPORTED_TASKS";

export type ActivityEntityType = "NOTE" | "TASK" | "EVENT" | "PROJECT";

type CreateActivityInput = {
  userId: string;
  action: ActivityAction;
  message: string;
  entityType: ActivityEntityType;
  entityId?: string;
  projectId?: string | null;
};

const rowOf = ({ userId, action, message, entityType, entityId, projectId }: CreateActivityInput) => ({
  userId,
  action,
  message,
  entityType,
  entityId: entityId ?? null,
  projectId: projectId ?? null,
});

/**
 * Adds an entry to Activity. A failure is only logged, since the change itself went through. `db`
 * is a transaction's client when the change is one of several (#310); there, Postgres ends the
 * whole transaction after a failed statement, so nothing in it applies.
 */
export async function createActivity(input: CreateActivityInput, db: Db = prisma) {
  try {
    await db.activity.create({ data: rowOf(input) });
  } catch (error) {
    console.error("Failed to create activity:", error);
  }
}

/** The same for several things that happened at once, in one statement. */
export async function createActivities(inputs: readonly CreateActivityInput[], db: Db = prisma) {
  if (inputs.length === 0) return;
  try {
    await db.activity.createMany({ data: inputs.map(rowOf) });
  } catch (error) {
    console.error("Failed to create activity:", error);
  }
}
