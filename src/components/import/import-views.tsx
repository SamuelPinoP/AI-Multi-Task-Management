import { importProgress, type ImportRun } from "@/lib/import/core";

const count = (value: number) => value.toLocaleString("en-US");

/** How far an import is, such as "300 of 1,234 issues". `items` is what the source calls them. */
export function describeImportProgress(run: ImportRun, items: string) {
  const { done, total } = importProgress(run);
  return `${count(done)} of ${count(total)} ${items}`;
}

/** What became of an import's items, for a screen reader: "Import finished: 230 created, 1 skipped, 2 failed". */
export function describeImportResult({ created, skipped, failed }: ImportRun) {
  return `Import finished: ${count(created)} created, ${count(skipped)} skipped, ${count(failed)} failed`;
}

/** An import's progress bar, with the numbers under it (#489). */
export function ImportProgress({ run, items }: { run: ImportRun; items: string }) {
  const { percent } = importProgress(run);
  const progress = describeImportProgress(run, items);
  return (
    <div>
      <div
        role="progressbar"
        aria-label="Import"
        aria-valuenow={percent}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuetext={progress}
        className="h-1.5 overflow-hidden rounded-full bg-accent-soft"
      >
        <div className="h-full rounded-full bg-accent transition-[width] duration-300 motion-reduce:transition-none" style={{ width: `${percent}%` }} />
      </div>
      <p className="mt-2 flex justify-between gap-3 text-sm text-muted tabular-nums">
        <span>{progress}</span>
        <span aria-hidden="true">{percent}%</span>
      </p>
    </div>
  );
}

/** What became of everything an import took (#489): created, skipped and failed, with the reasons for the failed ones. */
export function ImportSummary({ run, items }: { run: ImportRun; items: string }) {
  const unlisted = run.failed - run.failures.length;
  const numbers = [
    ["Created", run.created],
    ["Skipped", run.skipped],
    ["Failed", run.failed],
  ] as const;
  return (
    <div className="grid gap-3">
      <dl className="grid grid-cols-3 gap-2">
        {numbers.map(([name, value]) => (
          <div key={name} className="flex flex-col-reverse rounded-xl border border-line bg-surface px-3 py-2.5">
            <dt className="text-xs text-muted">{name}</dt>
            <dd className="text-xl font-semibold tabular-nums">{count(value)}</dd>
          </div>
        ))}
      </dl>
      {run.skipped > 0 ? <p className="text-sm text-muted">Skipped {items} became tasks here before.</p> : null}
      {run.failed > 0 ? (
        <div>
          <h3 className="text-sm font-semibold">Why {items} failed</h3>
          <ul tabIndex={0} aria-label={`Failed ${items}`} className="mt-1 max-h-40 overflow-y-auto rounded-lg text-sm outline-none focus-visible:ring-2 focus-visible:ring-accent">
            {run.failures.map(({ item, reason }, index) => (
              <li key={index} className="border-t border-line py-1.5 first:border-t-0">
                <span className="font-medium">{item}</span> <span className="text-muted">{reason}</span>
              </li>
            ))}
            {unlisted > 0 ? <li className="border-t border-line py-1.5 text-muted">And {count(unlisted)} more</li> : null}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
