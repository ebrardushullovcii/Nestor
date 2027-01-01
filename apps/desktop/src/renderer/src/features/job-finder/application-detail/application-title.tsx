import { type TrackerRow } from "@nestor/contracts";
import { FactLine, type Fact } from "../shared/notices/fact-line";

export function ApplicationTitle({
  job,
  onFilterCompany,
}: {
  job: Pick<TrackerRow, "title" | "company" | "location">;
  onFilterCompany?: ((company: string) => void) | undefined;
}) {
  const facts: Fact[] = [];
  if (job.company) {
    facts.push({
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
    facts.push({ key: `location:${job.location}`, node: job.location });
  }
  return (
    <div className="min-w-0 flex-1">
      <h2 className="min-w-0 wrap-anywhere font-display text-(length:--text-heading-2) font-semibold text-(--text-headline)">
        {job.title}
      </h2>
      <FactLine
        className="mt-0.5 gap-y-0.5 text-(length:--text-description)"
        facts={facts}
      />
    </div>
  );
}
