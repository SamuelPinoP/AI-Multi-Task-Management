/** What AI Multi knows an account by: its email address, the person's name and their username. */
export type AccountIdentity = { email: string; name: string | null; username: string | null };

/** The User columns accountName needs, as a Prisma select. */
export const ACCOUNT_IDENTITY = { email: true, name: true, username: true } as const;

/**
 * The name AI Multi shows for the person signed in: their name, or their username without one, or their
 * email address without either (Google may give no name, and a username is picked later). The Android app
 * gets it with its tokens (#760), so both apps show the same name and the same initial.
 */
export function accountName({ email, name, username }: AccountIdentity) {
  return name?.trim() || username || email;
}
