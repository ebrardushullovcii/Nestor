import {
  isRunnableJobDiscoveryTarget,
  JobDiscoveryTargetSchema,
  NESTOR_REQUEST_REJECTED_MESSAGE,
  type JobDiscoveryTarget,
  type JobSearchRecord,
} from "@nestor/contracts";
import type { ActiveSearch } from "./search-run-state";
import type { ForcedSearch, RunnerStores } from "./search-runner-context";
import type {
  JobSearchContext,
  JobSearchRunnerDeps,
} from "../discovery/job-search-runner-contracts";

export function createSearchPlanning(
  deps: JobSearchRunnerDeps,
  resultRows: RunnerStores["resultRows"],
) {
  const prepareTargets = (
    run: ActiveSearch,
    settings: JobSearchRecord["settings"],
    context: JobSearchContext,
    request: {
      forced: ForcedSearch | undefined;
      resume: JobSearchRecord | undefined;
    },
  ) => {
    const { forced, resume } = request;
    const selected = new Set(
      ("all" in settings.sites
        ? settings.sites.except
        : settings.sites.ids
      ).map(String),
    );
    let targets = forced
      ? forced.targets.map((target) => ({ ...target, enabled: true }))
      : [
          ...new Map(
            context.sources
              .filter(
                (target) =>
                  isRunnableJobDiscoveryTarget(target) &&
                  ("all" in settings.sites
                    ? !selected.has(target.id)
                    : selected.has(target.id)),
              )
              .map((target) => [target.id, target]),
          ).values(),
        ];
    let fullIds: Set<string> | undefined;
    deps.store.transaction(() => {
      run.controller.signal.throwIfAborted();
      run.record =
        resume?.error === NESTOR_REQUEST_REJECTED_MESSAGE
          ? (deps.store.searches.setRunningError(resume.id, null) ?? resume)
          : (resume ?? deps.store.searches.start(settings, targets.length));
      if (resume && !resultRows.planned(resume.id)) {
        upgradeInterruptedSearch(run, resume, context, targets);
      }
      if (resume) {
        // A site whose last attempt failed gets another real attempt.
        const retried = resultRows.retryFailed(resume.id);
        if (retried)
          run.record = deps.store.searches.count(resume.id, {
            sourcesDone: -retried,
          });
        const pending = resultRows.pending(resume.id);
        targets = pending.map((item) => item.target);
        fullIds = new Set(
          pending.filter((item) => item.full).map((item) => item.target.id),
        );
      } else {
        for (const target of targets) {
          resultRows.plan(run.record.id, target, Boolean(forced?.full));
          if (forced?.rateLimitContinuation && forced.continueFrom)
            resultRows.copyProgress(
              forced.continueFrom,
              run.record.id,
              target.id,
            );
          else resultRows.carryProgress(run.record.id, target, forced?.full);
        }
      }
      resultRows.pruneRetiredProgress(run.record!.id);
    });

    return { targets, fullIds };
  };
  const upgradeInterruptedSearch = (
    run: ActiveSearch,
    resume: JobSearchRecord,
    context: JobSearchContext,
    targets: JobDiscoveryTarget[],
  ) => {
    // Upgrade an interrupted search written before durable queues.
    const rows = [];
    let after = 0;
    for (;;) {
      const page = resultRows.list({
        searchId: resume.id,
        text: "",
        state: null,
        after,
        limit: 100,
      });
      rows.push(...page.rows);
      if (page.nextCursor === null) break;
      after = page.nextCursor;
    }
    const currentTargets = new Map(
      context.sources.map((target) => [target.id, target]),
    );
    // Old forced retries kept the person's all-sites settings but ran
    // only the recorded source rows. Do not expand one into all sites.
    const byId = new Map(
      (rows.length ? [] : targets).map((target) => [target.id, target]),
    );
    for (const row of rows) {
      const existing = currentTargets.get(row.sourceId);
      const target = existing
        ? { ...existing, label: row.label, startingUrl: row.url }
        : JobDiscoveryTargetSchema.parse({
            id: row.sourceId,
            label: row.label,
            startingUrl: row.url,
            enabled: true,
          });
      byId.set(row.sourceId, target);
    }
    let done = 0;
    for (const target of byId.values()) {
      resultRows.plan(resume.id, target, false);
      const row = rows.find((row) => row.sourceId === target.id);
      if (
        row &&
        row.phase === null &&
        row.state !== "waiting" &&
        row.state !== "searching"
      ) {
        resultRows.settle(resume.id, target.id, null, row.state !== "done");
        done++;
      }
    }
    run.record = deps.store.searches.count(resume.id, {
      sourcesDone: done - resume.sourcesDone,
    });
  };
  return prepareTargets;
}
