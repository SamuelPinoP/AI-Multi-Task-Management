// Tickets the AI assistant writes (#433): a short request turned into a complete ticket, the way this
// repository's own issues are written (AGENTS.md, "Issues"). The model fills in the parts, checked
// by these schemas, and the server writes the description from them, so every ticket has the same
// sections, in the same order, whichever model wrote it. The person's own words go last, under
// "Original request". The person can ask for other sections, such as "Steps to reproduce", and
// change any of them before they apply it, or later on the task's page. Every ticket ends with the
// AI's estimate of the work and why (#434), and one over 2 days comes with subtasks that split it.
import { z } from "zod";
import { TICKET_SECTIONS } from "@/lib/ai/ticket-sections";
import { estimateBody, estimateFields, estimateProblem, type SplitTask, type TaskEstimate } from "@/lib/ai/task-estimate";
import { optionalArgument } from "@/lib/ai/tools/define";
import { cleanSectionTitle, escapeLine, listLine, serializeDescription, type DescriptionSection } from "@/lib/description-sections";

export { TICKET_SECTIONS };

const SUMMARY_MAX = 500;
const ITEM_MAX = 300;
const TEXT_MAX = 1000;
const MAX_ITEMS = 8;
const MAX_CRITERIA = 10;
const MAX_EXTRA_SECTIONS = 4;
const EXTRA_TITLE_MAX = 60;

const item = z.string().trim().min(1).max(ITEM_MAX);
const items = (max: number) => z.array(item).max(max);

/** The ticket's parts the model fills in: the arguments create_ticket takes besides the task's own. */
export const ticketFields = {
  summary: z.string().trim().min(1).max(SUMMARY_MAX).describe("One or two sentences: what it delivers, for whom, and why."),
  background: optionalArgument(items(MAX_ITEMS)).describe(
    "What's known, one point each: what the person said and what the tools found, such as related tasks. Leave out anything you'd have to guess.",
  ),
  acceptanceCriteria: optionalArgument(items(MAX_CRITERIA).min(1)).describe(
    "Testable outcomes, one each, that someone can check as done or not: what a person can do or see once it's done. For software, include the tests that prove it. Always give them, unless the person asked for a structure without them.",
  ),
  outOfScope: optionalArgument(items(MAX_ITEMS)).describe("What it deliberately leaves out, when that prevents a misunderstanding."),
  openQuestions: optionalArgument(items(MAX_ITEMS)).describe(
    "Every decision the request leaves open and everything you assumed, as questions. Always give at least one, unless the person asked for a structure without them. Never state an assumption as a fact.",
  ),
  sections: optionalArgument(
    z
      .array(
        z.strictObject({
          title: z.string().trim().min(1).max(EXTRA_TITLE_MAX).describe("The section's title, such as Steps to reproduce or Cost."),
          text: optionalArgument(z.string().trim().max(TEXT_MAX)).describe("A paragraph."),
          items: optionalArgument(items(MAX_ITEMS)).describe("A list, one point each."),
        }),
      )
      .max(MAX_EXTRA_SECTIONS),
  ).describe("More sections, only when the person asked for them or for a different structure, such as Steps to reproduce, Expected result or Cost."),
  ...estimateFields("ticket"),
};

export type TicketParts = {
  summary: string;
  background?: string[];
  acceptanceCriteria?: string[];
  outOfScope?: string[];
  openQuestions?: string[];
  sections?: Array<{ title: string; text?: string; items?: string[] }>;
  /**
   * The schema always asks the model for one; without it, the ticket has no Estimate section, as
   * when it's a subtask of a task without one (#434).
   */
  estimate?: TaskEstimate;
  /** The subtasks that split work over 2 days, each with its estimate, which the description leaves to the proposal. */
  split?: SplitTask[];
};

/** Why a ticket can't be written as it is, for the model to correct it; null when it can. */
export function ticketProblem(ticket: TicketParts & { parent?: string }): string | null {
  const extra = ticket.sections?.filter((section) => section.text || section.items?.length) ?? [];
  if (!ticket.acceptanceCriteria?.length && !extra.length) {
    return "Give acceptanceCriteria: at least one testable outcome.";
  }
  const titles = [...Object.values(TICKET_SECTIONS), ...(ticket.sections ?? []).map((section) => section.title)].map((title) => cleanSectionTitle(title).toLowerCase());
  if (new Set(titles).size !== titles.length) return "Give each section its own title, different from the ticket's own sections.";
  return estimateProblem(ticket, "ticket");
}

/** Paragraphs, kept apart by blank lines, each on one line. */
function paragraphs(text: string) {
  return text
    .replace(/\r\n?/g, "\n")
    .split(/\n[ \t]*\n/)
    .map((paragraph) => escapeLine(paragraph.replace(/\s+/g, " ").trim()))
    .filter(Boolean)
    .join("\n\n");
}

function list(values: string[] | undefined, checklist = false) {
  return (values ?? [])
    .map(listLine)
    .filter(Boolean)
    .map((value) => `${checklist ? "- [ ]" : "-"} ${value}`)
    .join("\n");
}

/** The person's words as a quote, line for line. */
function quote(text: string) {
  return text
    .replace(/\r\n?/g, "\n")
    .trim()
    .split("\n")
    .map((line) => (line.trim() ? `> ${line.trimEnd()}` : ">"))
    .join("\n");
}

/** Text as its words alone, lowercase and one space apart, with a space at each end to match whole words. */
function words(text: string) {
  const found = text.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return ` ${found.join(" ")} `;
}

/**
 * The person's earlier message a ticket was written from (#643): the newest of `earlier`, oldest
 * first, that has `copied` as whole words, ignoring case, spacing and punctuation. The model copies
 * a few words, and the person's own message is what's quoted, so it can't put words in their mouth.
 */
export function earlierRequest(copied: string | undefined, earlier: readonly string[] = []) {
  const needle = words(copied ?? "");
  if (!needle.trim()) return undefined;
  return earlier.findLast((message) => words(message).includes(needle));
}

/**
 * The ticket's description: its sections in a fixed order, the empty ones left out, and the
 * person's words (`request`, the message that asked for it) quoted at the end, after the `earlier`
 * message it was described in when it's a reply, such as "create a task" (#643). A `subtask`'s
 * estimate says nothing about splitting it, since a subtask can't be split (#434).
 */
export function ticketDescription(ticket: TicketParts, request?: string, { subtask = false, earlier }: { subtask?: boolean; earlier?: string } = {}) {
  const sections: DescriptionSection[] = [
    { title: TICKET_SECTIONS.summary, body: paragraphs(ticket.summary) },
    { title: TICKET_SECTIONS.background, body: list(ticket.background) },
    ...(ticket.sections ?? []).map((section) => ({
      title: section.title,
      body: [paragraphs(section.text ?? ""), list(section.items)].filter(Boolean).join("\n\n"),
    })),
    { title: TICKET_SECTIONS.acceptanceCriteria, body: list(ticket.acceptanceCriteria, true) },
    { title: TICKET_SECTIONS.outOfScope, body: list(ticket.outOfScope) },
    { title: TICKET_SECTIONS.openQuestions, body: list(ticket.openQuestions) },
    { title: TICKET_SECTIONS.estimate, body: ticket.estimate ? estimateBody(ticket.estimate, { subtask }) : "" },
    {
      title: TICKET_SECTIONS.originalRequest,
      body: [earlier, request]
        .filter((text): text is string => Boolean(text?.trim()))
        .map(quote)
        .join("\n\n"),
    },
  ];
  return serializeDescription({ intro: "", sections: sections.filter((section) => section.body) });
}
