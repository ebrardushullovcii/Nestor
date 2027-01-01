import { plural } from "../../../lists";

export function ShortlistPacingNotice({
  overLimit,
}: {
  overLimit: { company: string; count: number; remaining: number }[];
}) {
  return overLimit.length > 0 ? (
    <p
      className="flex max-h-20 items-start gap-1.5 overflow-y-auto text-xs leading-4 text-foreground-soft"
      role="status"
    >
      <span
        aria-hidden="true"
        className="inline-flex h-lh shrink-0 items-center"
      >
        <span className="size-1.5 rounded-full bg-(--warning-text)" />
      </span>
      <span className="min-w-0">
        Weekly employer limits for this batch.{" "}
        {overLimit
          .map(
            ({ company, count, remaining }) =>
              `${company} has ${plural(remaining, "slot")} left for ${plural(count, "selected job")}`,
          )
          .join(". ")}
        .
      </span>
    </p>
  ) : null;
}
