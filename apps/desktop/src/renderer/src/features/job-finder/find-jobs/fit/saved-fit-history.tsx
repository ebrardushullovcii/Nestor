import { formatFindJobsTime } from "../find-jobs-time";
import type { JobDetail, JobFit, JobFitHistoryEntry } from "@nestor/contracts";
import { Fragment, useEffect, useState } from "react";
import { Button } from "@renderer/components/ui/button";

function reasons(fit: JobFit) {
  return [
    fit.summary,
    fit.short,
    ...fit.reasons,
    ...fit.gaps,
    fit.role?.explanation,
    fit.preferences?.explanation,
    fit.coverage?.explanation,
    fit.eligibility?.explanation,
  ].filter((line): line is string => Boolean(line));
}

/** Show where a match below the fold or in an earlier explanation came from. */
function excerpts(job: JobDetail, history: JobFitHistoryEntry[], text: string) {
  if (!text.trim()) return [];
  const sources = [
    { label: "Description", lines: [job.description] },
    { label: "Current fit", lines: job.fit ? reasons(job.fit) : [] },
    ...history.flatMap(({ before, after }) =>
      [after, before].map((fit) => ({
        label: `Fit history · ${fit.score}`,
        lines: reasons(fit),
      })),
    ),
  ];
  const remaining = new Set(text.trim().toLowerCase().split(/\s+/u));
  const result = [];
  for (const { label, lines } of sources) {
    for (const line of lines) {
      if (!remaining.size) return result;
      const lower = line.toLowerCase();
      const hits: { start: number; end: number }[] = [];
      for (const term of remaining) {
        const start = lower.indexOf(term);
        if (start < 0) continue;
        remaining.delete(term);
        hits.push({ start, end: start + term.length });
      }
      if (!hits.length) continue;

      // Overlapping matches share a highlight. Nearby matches share context.
      const spans: typeof hits = [];
      for (const hit of hits.sort((a, b) => a.start - b.start)) {
        const last = spans.at(-1);
        if (last && hit.start < last.end)
          last.end = Math.max(last.end, hit.end);
        else spans.push(hit);
      }
      const end = spans.at(-1)!.end;
      result.push(
        <div key={remaining.size} className="grid gap-1">
          <span className="font-medium text-foreground">{label}</span>
          <p>
            {spans.map((hit, i) => {
              const previous = spans[i - 1]?.end ?? 0;
              const start = Math.max(previous, hit.start - 72);
              const gap = start > previous + (i ? 96 : 0);
              return (
                <Fragment key={hit.start}>
                  {gap && i ? line.slice(previous, previous + 96) : null}
                  {gap ? "…" : null}
                  {line.slice(gap ? start : previous, hit.start)}
                  <mark className="rounded-sm bg-(--border-subtle) font-semibold text-foreground">
                    {line.slice(hit.start, hit.end)}
                  </mark>
                </Fragment>
              );
            })}
            {line.slice(end, end + 96)}
            {line.length > end + 96 ? "…" : null}
          </p>
        </div>,
      );
    }
  }
  return result;
}

function Comparison({ label, fit }: { label: string; fit: JobFit }) {
  const groups = [
    { label: "Why it fits", lines: fit.reasons },
    { label: "Gaps", lines: fit.gaps },
    ...(["role", "preferences", "coverage"] as const).map((key) => ({
      label: key[0]!.toUpperCase() + key.slice(1),
      lines: fit[key] ? [fit[key].explanation] : [],
    })),
  ];
  return (
    <div className="grid min-w-0 content-start gap-2">
      <h4 className="font-semibold text-foreground">
        {label} · {fit.score}
      </h4>
      {fit.short && fit.short !== fit.summary ? (
        <p className="font-medium text-foreground">{fit.short}</p>
      ) : null}
      {fit.summary ? <p>{fit.summary}</p> : null}
      {groups
        .filter((group) => group.lines.length)
        .map((group) => (
          <div key={group.label}>
            <p className="font-medium text-foreground">{group.label}</p>
            <ul className="list-disc pl-4">
              {group.lines.map((line, index) => (
                <li key={index}>{line}</li>
              ))}
            </ul>
          </div>
        ))}
    </div>
  );
}

export function SavedFitHistory({
  job,
  text,
}: {
  job: JobDetail;
  text: string;
}) {
  const [entries, setEntries] = useState<JobFitHistoryEntry[]>([]);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    void window.nestor.jobs
      .run("fit_history", { id: job.id })
      .then((rows) => {
        if (live) {
          setEntries(rows);
          setFailed(false);
        }
      })
      .catch(() => {
        if (live) setFailed(true);
      });
    return () => {
      live = false;
    };
  }, [job, attempt]);

  const matches = excerpts(job, entries, text);
  if (!entries.length && !matches.length && !failed) return null;
  return (
    <section
      aria-label="Saved fit review"
      className="grid gap-3 text-(length:--text-small) leading-5 text-foreground-soft [overflow-wrap:anywhere]"
    >
      {matches}
      {failed ? (
        <p role="alert">
          Couldn’t read fit history.{" "}
          <Button
            variant="ghost"
            size="xs"
            onClick={() => setAttempt((n) => n + 1)}
          >
            Try again
          </Button>
        </p>
      ) : null}
      {entries.length ? (
        <div className="grid gap-2">
          <h3 className="font-semibold text-foreground">Fit history</h3>
          {entries.map(({ before, after }, index) => (
            <details
              key={`${after.scoredAt}:${index}`}
              className="border-b border-(--border-subtle)"
            >
              <summary className="cursor-pointer rounded-(--radius-small) px-3 py-2 tabular-nums focus-ring">
                <span className="font-semibold text-foreground">
                  {before.score} → {after.score}
                </span>
                {" · "}
                <time dateTime={after.scoredAt}>
                  {formatFindJobsTime(after.scoredAt)}
                </time>
                {" · Compare"}
              </summary>
              <div className="grid gap-4 border-t border-(--border-subtle) p-3 @xl/detail:grid-cols-2">
                <Comparison label="Before" fit={before} />
                <Comparison label="After" fit={after} />
              </div>
            </details>
          ))}
        </div>
      ) : null}
    </section>
  );
}
