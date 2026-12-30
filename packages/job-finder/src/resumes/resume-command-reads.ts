import {
  type JobListQueryInput,
  type ShortlistedPage,
  type ResumeCommandOutputs,
  type ResumeTemplateDefinition,
  JobListQuerySchema,
  type EmployerNeedsYouSummary,
  isResumeTemplateApplyEligible,
} from "@nestor/contracts";
import {
  type JobStore,
  createResumeStore,
  readEmployerRowsHoldingApply,
  buildEmployerNeedsYouSummaryForJob,
  employerHoldsApply,
} from "@nestor/db/job-store";

export interface ResumeCommandReads {
  list(query: JobListQueryInput): ShortlistedPage;
  get(jobId: number): ResumeCommandOutputs["get_resume"];
}

/** Store-only reads shared by the screen, chat and the running resume service. */
export function createResumeCommandReads(
  store: JobStore,
  templates: () => readonly ResumeTemplateDefinition[],
): ResumeCommandReads {
  const resumes = createResumeStore(store);
  return {
    list(input) {
      const query = JobListQuerySchema.parse(input);
      const page = store.listJobs(query);
      const ids = page.rows.map((row) => row.id);
      const statuses = resumes.statuses(ids);
      const applications = resumes.shortlistApplications(ids);
      const applyReady = resumes.applyReadyIds(ids);
      const bulkApplyReady = resumes.bulkApplyReadyIds(ids);
      // What bulk Apply would skip: Apply's own employer test, so the
      // counts here are the ones a press on Apply produces.
      const openEmployerRows = readEmployerRowsHoldingApply(store);
      const bulkReadyCompanies = resumes.listBulkApplyReadyCompanies(query);
      const bulkBlockerMap = new Map<string, EmployerNeedsYouSummary>();
      let unblockedBulkCount = 0;
      for (const candidate of bulkReadyCompanies) {
        const blocker =
          openEmployerRows.length > 0
            ? buildEmployerNeedsYouSummaryForJob(
                openEmployerRows,
                candidate.id,
                candidate.company,
              )
            : null;
        if (blocker) {
          if (!bulkBlockerMap.has(blocker.employerKey))
            bulkBlockerMap.set(blocker.employerKey, blocker);
        } else {
          unblockedBulkCount += 1;
        }
      }
      const employerNeedsYouBlockers = [...bulkBlockerMap.values()].sort(
        (a, b) => {
          if (b.openTaskCount !== a.openTaskCount)
            return b.openTaskCount - a.openTaskCount;
          if (b.waitingApplicationCount !== a.waitingApplicationCount)
            return b.waitingApplicationCount - a.waitingApplicationCount;
          return a.company.localeCompare(b.company);
        },
      );
      // What a press on "Apply to all" takes now, within this search
      // whatever status is picked: the `apply_now` filter's own rows.
      const applyNow = query.shortlistStatus
        ? resumes
            .listBulkApplyReadyCompanies({
              ...query,
              shortlistStatus: undefined,
            })
            .filter(
              (candidate) =>
                !employerHoldsApply(
                  openEmployerRows,
                  candidate.id,
                  candidate.company,
                ),
            ).length
        : unblockedBulkCount;
      return {
        ...page,
        statusCounts: {
          ...resumes.statusCounts(query),
          ...(applyNow > 0 ? { apply_now: applyNow } : {}),
        },
        readyResumeCount: resumes.countReady(query),
        readyAggressiveResumeCount: resumes.countReadyAggressive(query),
        resumeRetryCounts: resumes.retryCounts(query),
        bulkApplyReadyCount: bulkReadyCompanies.length,
        bulkApplyReadyWithoutEmployerBlockersCount: unblockedBulkCount,
        ...(employerNeedsYouBlockers.length > 0
          ? { employerNeedsYouBlockers }
          : {}),
        rows: page.rows.map((row) => {
          const employerNeedsYou =
            openEmployerRows.length > 0
              ? buildEmployerNeedsYouSummaryForJob(
                  openEmployerRows,
                  row.id,
                  row.company,
                )
              : null;
          return {
            ...row,
            resume: statuses.get(row.id) ?? null,
            application: applications.get(row.id)?.application ?? null,
            endedApplication:
              applications.get(row.id)?.endedApplication ?? null,
            canApplyInBulk: bulkApplyReady.has(row.id),
            canApply: applyReady.has(row.id),
            ...(employerNeedsYou ? { employerNeedsYou } : {}),
          };
        }),
      };
    },
    get(jobId) {
      const job = store.getJob(jobId);
      if (!job) throw new Error("That job no longer exists.");
      return {
        job,
        resume: resumes.get(jobId),
        templates: templates()
          .filter(isResumeTemplateApplyEligible)
          .map(({ id, label }) => ({ id, label })),
      };
    },
  };
}
