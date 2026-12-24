"use client";

import { useState, type ReactNode } from "react";

/**
 * The app around the page, as the server drew it last. A refresh draws it again too, and brings nothing (`null`) when the
 * server can't read who is signed in, say because the database can't be reached. The app then stays as it is, and only the
 * page says what's wrong, with its Try again (#777). On a full load there's nothing to keep, so that fails as a whole.
 */
export function LastShell({ children }: { children: ReactNode }) {
  const [last, setLast] = useState(children);
  if (children && children !== last) setLast(children);
  if (!children && !last) throw new Error("The app can't be drawn: the server couldn't read who is signed in.");
  return children ?? last;
}
