import type { JobFitSummary } from "@nestor/contracts";
import { useEffect, useState } from "react";

const labels = {
  eligibility: "eligibility conflict",
  eligibility_unconfirmed: "eligibility unclear",
  preferences: "preferences",
  role: "role",
};

/** This detail read runs only after the filtered Found list is empty. */
export function useEmptyFitSummary(
  enabled: boolean,
  minFit: number | null,
  revision: unknown,
) {
  const [summary, setSummary] = useState<JobFitSummary | null>(null);
  useEffect(() => {
    setSummary(null);
    if (!enabled || minFit === null) return;
    let live = true;
    void window.nestor.jobs
      .run("fit_summary", { minFit })
      .then((next) => {
        if (live) setSummary(next);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [enabled, minFit, revision]);
  return summary;
}

export function emptyFitReason(
  summary: JobFitSummary | null,
  floor: number | null,
) {
  const counts = new Map<keyof typeof labels, number>();
  for (const { kind, count } of summary?.limits ?? [])
    counts.set(kind, (counts.get(kind) ?? 0) + count);

  // An unresolved hiring area and a known conflict require different
  // actions. Neither tells us which work permission the person holds.
  const reasons = [...counts]
    .sort((a, b) => b[1] - a[1])
    .map(([kind, count]) => `${labels[kind]} (${count.toLocaleString()})`)
    .join(" · ");
  const total = summary?.total ?? 0;
  const checking = summary?.checking ?? 0;
  const scoredDetail = total
    ? `${total.toLocaleString()} saved ${total === 1 ? "job scores" : "jobs score"} below ${floor}.${reasons ? " " + reasons.charAt(0).toUpperCase() + reasons.slice(1) : ""}${checking > 0 ? ` · ${checking.toLocaleString()} still unscored` : ""}`
    : checking > 0
      ? `${checking.toLocaleString()} saved ${checking === 1 ? "job hasn’t" : "jobs haven’t"} been scored yet.`
      : null;
  return {
    eligibility: counts.has("eligibility"),
    unconfirmed: counts.has("eligibility_unconfirmed"),
    detail: scoredDetail,
  };
}
