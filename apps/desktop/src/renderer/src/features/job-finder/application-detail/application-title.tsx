import { type TrackerRow } from "@nestor/contracts";
import { type ReactNode } from "react";
import { formatDay } from "./tracker-format";

export function ApplicationTitle({
  job,
  onFilterCompany,
}: {
  job: Pick<TrackerRow, "title" | "company" | "location" | "appliedAt">;
  onFilterCompany?: ((company: string) => void) | undefined;
}) {
  const metaItems: Array<{ key: string; node: ReactNode }> = [];
  if (job.company) {
    metaItems.push({
      key: `company:${job.company}`,
      node: onFilterCompany ? (
        <button
          className="-my-0.5 inline-flex min-h-6 min-w-6 items-center rounded-(--radius-small) font-medium text-foreground underline-offset-2 hover:underline focus-ring"
          data-filter-company-trigger
          onClick={() => onFilterCompany(job.company)}
          title={`Show all applications to ${job.company}`}
          type="button"
        >
          {job.company}
        </button>
      ) : (
        job.company
      ),
    });
  }
  if (job.location) {
    metaItems.push({ key: `location:${job.location}`, node: job.location });
  }
  if (job.appliedAt) {
    const applied = `Applied ${formatDay(job.appliedAt)}`;
    metaItems.push({ key: `applied:${applied}`, node: applied });
  }
  return (
    <div className="min-w-0 flex-1">
      <h2 className="min-w-0 wrap-anywhere font-display text-(length:--text-heading-2) font-semibold text-(--text-headline)">
        {job.title}
      </h2>
      <p className="mt-0.5 flex min-w-0 flex-wrap items-baseline gap-x-1.5 gap-y-0.5 text-(length:--text-description) text-foreground-soft">
        {metaItems.map((item, index) => (
          <span
            className="min-w-0 whitespace-normal wrap-anywhere"
            key={`${index}:${item.key}`}
          >
            {index > 0 ? (
              <span aria-hidden="true" className="mr-1.5">
                ·
              </span>
            ) : null}
            {item.node}
          </span>
        ))}
      </p>
    </div>
  );
}
