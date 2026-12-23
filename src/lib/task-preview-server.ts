import "server-only";

import { prisma } from "@/lib/prisma";
import { previewFromStart, START_LENGTH } from "@/lib/task-preview";

// The database works these out, so a description never leaves it whole. They're PostgreSQL's regular expressions: "n" makes
// ^ and $ match at each line, and "i" ignores case.

/** A heading that starts a section, as in description-sections.ts. One inside a code block counts here too: the text then only loses its Markdown marks. */
const HEADING = String.raw`(?n)^ {0,3}##[ \t]+\S`;
/** An estimate at the very start, with its text. A list never shows one (#434), and it could be all that fits in the start. */
const LEADING_ESTIMATE = String.raw`(?in)\A\s*##[ \t]+estimate([ \t]+#+)?[ \t\r]*$(\n(?! {0,3}##[ \t]+\S).*)*`;
/** Where a link or a picture points, which doesn't show and can be long. */
const LINK_TARGET = String.raw`\]\([^)]*\)`;

/**
 * Tasks for a list, each with the start of its description as `preview` (#768). The query that finds them leaves the
 * description out (`omit: { description: true }`), or this doesn't compile.
 */
export async function withPreviews<Task extends { id: string; description?: never }>(tasks: Task[]): Promise<Array<Task & { preview: string | null }>> {
  if (!tasks.length) return [];
  // A row for each task, in their order, so the ids don't come back too.
  const starts = await prisma.$queryRaw<Array<{ start: string | null; sections: boolean | null }>>`
    SELECT "sections", left(
      CASE WHEN "sections" THEN regexp_replace(regexp_replace(left("description", 4000), ${LEADING_ESTIMATE}, ''), ${LINK_TARGET}, ']()', 'g') ELSE "description" END,
      ${START_LENGTH + 1}
    ) AS "start"
    FROM unnest(${tasks.map((task) => task.id)}::text[]) WITH ORDINALITY AS listed("id", "position")
      LEFT JOIN "Task" USING ("id")
      CROSS JOIN LATERAL (SELECT "description" ~ ${HEADING} AS "sections") AS whole
    ORDER BY "position"`;
  return tasks.map((task, index) => ({ ...task, preview: previewFromStart(starts[index].start, starts[index].sections) }));
}
