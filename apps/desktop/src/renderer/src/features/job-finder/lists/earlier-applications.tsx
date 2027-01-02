import type { EarlierApplication, JobDetail } from "@nestor/contracts";
import { formatDate } from "@renderer/lib/format-date";

const describe = ({ title, appliedOn }: EarlierApplication) =>
  `${title ?? "Role not named"}, ${formatDate(`${appliedOn}T00:00`)}`;

/** Applications to this employer the mailbox shows were sent outside Nestor. */
export function EarlierApplications({ job }: { job: JobDetail }) {
  const applications = job.earlierApplications;
  const [first] = applications ?? [];
  if (!applications || !first) return null;
  const heading = (
    <span className="font-semibold text-foreground">
      You applied here before
    </span>
  );
  const shell =
    "min-w-0 border-b border-(--surface-panel-border) pb-3 text-(length:--text-small) text-foreground-soft";
  if (applications.length === 1)
    return (
      <p className={shell} data-earlier-applications>
        {heading} · {describe(first)}
      </p>
    );
  return (
    <details className={shell} data-earlier-applications>
      <summary className="cursor-pointer">
        {heading} · {applications.length.toLocaleString()} times
      </summary>
      <ul className="mt-2 grid list-disc gap-1 pl-5">
        {applications.map((application) => (
          <li key={`${application.title}-${application.appliedOn}`}>
            {describe(application)}
          </li>
        ))}
      </ul>
    </details>
  );
}
