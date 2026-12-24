"use client";

import { useEffect, useState, type Dispatch, type SetStateAction } from "react";
import { keepForOffline } from "@/lib/offline-copies";
import { useHydrated } from "@/lib/use-hydrated";

/** A list that isn't here yet: always the same one, so nothing worked out from it is worked out again. */
export const NO_ITEMS: never[] = [];

type PageDataOptions<Data> = {
  /** The API address that answers the same, which it's saved as for offline reading. */
  address: string;
  /** When the server read it. */
  loadedAt: string;
  /**
   * What the state holds while React takes over the page the server sent, and so what the server draws too: a list drawn
   * there would be in the server's time zone and at a computer's width. After a switch from another page, the data is
   * there from the first frame.
   */
  before: Data;
  /** How to take in what the page brings when it comes again. Without it, whole. */
  merge?: (brought: Data, shown: Data) => Data;
};

/**
 * State for what the server's page brings, which changes made here update (#777). When the page comes again, say after a
 * return to it or a teammate's change, it takes that in.
 */
export function usePageData<Data extends object | null>(
  brought: Data,
  { address, loadedAt, before, merge = (next) => next }: PageDataOptions<Data>,
): [Data, Dispatch<SetStateAction<Data>>] {
  const [data, setData] = useState(brought);
  const [seen, setSeen] = useState(brought);
  const started = useHydrated();
  if (brought !== seen) {
    setSeen(brought);
    setData(merge(brought, data));
  }

  useEffect(() => {
    let current = true;
    void keepForOffline(address, brought, loadedAt).then((newer) => {
      if (current && newer) setData(newer);
    });
    return () => {
      current = false;
    };
  }, [address, brought, loadedAt]);

  return [started ? data : before, setData];
}
