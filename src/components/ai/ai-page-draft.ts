"use client";

import { createContext, useContext } from "react";

/** A new task's draft (#433): the proposal it's in, and its step there. */
export type OpenDraft = { proposalId: string; step: number };

/**
 * The AI page's open draft (#551). The page keeps it, so one draft is open at a time there: on a
 * computer the page shows it as a column beside the chat (design 2C), and below that width the
 * card opens it as a sheet over the page, as the AI bar's chat does.
 */
export type AiPageDraft = {
  open: OpenDraft | null;
  setOpen: (draft: OpenDraft | null) => void;
  /** Whether the page shows the open draft as its column (a computer), so the card opens no sheet. */
  column: boolean;
};

const AiPageDraftContext = createContext<AiPageDraft | null>(null);

export const AiPageDraftProvider = AiPageDraftContext.Provider;

/** The AI page's open draft; null outside the AI page (the AI bar's chat), where each card keeps its own. */
export function useAiPageDraft() {
  return useContext(AiPageDraftContext);
}
