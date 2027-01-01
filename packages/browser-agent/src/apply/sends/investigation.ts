import type { ApplyRun } from "../run/apply-run";

export function saveInvestigation(
  run: ApplyRun,
  entry: ApplyRun["investigations"][number],
) {
  if (
    !run.investigations.some(
      ({ channel, result, observedPage }) =>
        channel === entry.channel &&
        result === entry.result &&
        observedPage?.origin === entry.observedPage?.origin &&
        observedPage?.safePath === entry.observedPage?.safePath,
    )
  )
    run.investigations.push(entry);
}
