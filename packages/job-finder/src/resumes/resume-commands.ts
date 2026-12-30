import {
  buildEmployerNeedsYouSummaryForJob,
  createResumeStore,
  employerHoldsApply,
  readApplicationStatuses,
  readEmployerRowsHoldingApply,
  type JobStore,
} from "@nestor/db/job-store";
import {
  describeApplicationStatus,
  RESUME_COMMANDS,
  JOB_COMMANDS,
  JobListQuerySchema,
  isResumeTemplateApplyEligible,
  type EmployerNeedsYouSummary,
  type ResumeTemplateDefinition,
  type JobListQuery,
  type JobListQueryInput,
  type ShortlistedPage,
  type ResumeCommandName,
  type ResumeCommandOutputs,
  type ResumeDocxExportResult,
  type ResumePdfExportResult,
  type AssistantJobListPage,
  type JobListPage,
  type JobStageCounts,
  JobFilterSchema,
  type JobFilterInput,
} from "@nestor/contracts";
import type { z } from "zod";

import type { ResumeService } from "./resume-service";
interface ResumeCommandReads {
  list(query: JobListQueryInput): ShortlistedPage;
  get(jobId: number): ResumeCommandOutputs["get_resume"];
}

/** Chat uses screen names; the preload commands retain exact stored stages. */
export const ASSISTANT_JOB_COMMANDS = {
  ...JOB_COMMANDS,
  list_jobs: {
    ...JOB_COMMANDS.list_jobs,
    description:
      "One page of jobs with resumeStatus, applicationStatus (where its application stands, when it has one) and current counts. stage shortlisted lists all Shortlisted jobs, including writing, to-review and approved resumes. stage resume lists only approved jobs. Other stages: found (Find jobs), hidden, applied. Filters and nextCursor paginate the combined list.",
  },
  count_jobs: {
    ...JOB_COMMANDS.count_jobs,
    description:
      "Exact matching count. stage shortlisted includes approved jobs on Shortlisted; stage resume counts only approved jobs. Move selections still use exact stored stages.",
  },
  stage_counts: {
    ...JOB_COMMANDS.stage_counts,
    description:
      "Current screen counts: shortlisted includes writing, to-review and approved jobs; approvedResumes is its approved subset.",
  },
};

export const ASSISTANT_RESUME_COMMANDS = {
  ...RESUME_COMMANDS,
  list_shortlisted: {
    ...RESUME_COMMANDS.list_shortlisted,
    description:
      ASSISTANT_JOB_COMMANDS.list_jobs.description +
      " Use get_resume for the full draft, level and edit revision.",
  },
};

/** Shortlisted includes both the review and approved tabs; approval is a subset. */
export function assistantJobCounts({
  resume: approvedResumes,
  ...counts
}: JobStageCounts) {
  return {
    ...counts,
    shortlisted: counts.shortlisted + approvedResumes,
    approvedResumes,
  };
}

function readAssistantJobs(
  store: JobStore,
  input: JobListQueryInput,
): JobListPage {
  const query = JobListQuerySchema.parse(input);
  return store.listJobs(query, query.stage === "shortlisted" ? ["resume"] : []);
}

export function countAssistantJobs(
  store: JobStore,
  input: JobFilterInput,
): number {
  const filter = JobFilterSchema.parse(input);
  return store.countJobs(
    filter,
    filter.stage === "shortlisted" ? ["resume"] : [],
  );
}

/** The same indexed status lookup as Shortlisted, bounded to this chat page. */
function assistantJobListPage(
  store: JobStore,
  page: JobListPage,
): AssistantJobListPage {
  const ids = page.rows.map((row) => row.id);
  const statuses = createResumeStore(store).statuses(ids);
  const applications = readApplicationStatuses(store.sql, ids);
  return {
    ...page,
    counts: assistantJobCounts(page.counts),
    rows: page.rows.map(({ id, stage, title, company, location, fitScore }) => {
      const resume = statuses.get(id);
      const application = applications.get(id);
      return {
        id,
        stage,
        title,
        company,
        location,
        fitScore,
        resumeStatus: resume?.approvedAt
          ? "approved"
          : resume?.state === "ready"
            ? "to_review"
            : resume?.state === "queued" || resume?.state === "writing"
              ? "writing"
              : "none",
        resumeError: resume?.error?.slice(0, 300) ?? null,
        // An archived application is named only in the Archived view.
        ...(application && !application.archived
          ? {
              applicationLane: application.lane,
              applicationStatus: describeApplicationStatus(application).label,
            }
          : {}),
      };
    }),
  };
}

const ASSISTANT_STAGE_NAMES: Record<JobListQuery["stage"], string> = {
  found: "Find jobs",
  hidden: "Find jobs (Hidden)",
  shortlisted: "Shortlisted (To review and Approved)",
  resume: "Shortlisted (Approved)",
  applied: "Applications",
};

function describeJobQuery(query: JobListQuery): string {
  const filters = [
    query.text.trim() ? `text "${query.text.trim()}"` : null,
    query.minFit !== null ? `fit ${query.minFit}+` : null,
    query.searchId ? `search ${query.searchId}` : null,
    query.sourceIds ? `${query.sourceIds.length} source ids` : null,
    query.posted === undefined
      ? null
      : query.posted === "undated"
        ? "no posted date"
        : "since" in query.posted
          ? `posted since ${query.posted.since}`
          : `posted before ${query.posted.before}`,
    query.review ? `review ${query.review}` : null,
    query.shortlistStatus ? `status ${query.shortlistStatus}` : null,
    query.workModes.length ? `work modes ${query.workModes.join("/")}` : null,
  ].filter((part): part is string => part !== null);
  const stage = ASSISTANT_STAGE_NAMES[query.stage];
  return filters.length
    ? `in ${stage} matching ${filters.join(", ")}`
    : `in ${stage} (no other filter)`;
}

/**
 * One list_jobs/list_shortlisted page for chat, with a receipt that names the
 * query it answered, so an empty or past-the-end page reads as exactly that.
 * Desktop and the eval world share it.
 */
export function assistantJobListResult(
  store: JobStore,
  input: JobListQueryInput,
): {
  page: JobListPage;
  label: string;
  summary: string;
  data: AssistantJobListPage;
} {
  const query = JobListQuerySchema.parse(input);
  const page = readAssistantJobs(store, query);
  const data = assistantJobListPage(store, page);
  const scope = describeJobQuery(query);
  const total = `${page.total}${page.totalCapped ? "+" : ""}`;
  const jobs = `${total} ${page.total === 1 && !page.totalCapped ? "job" : "jobs"}`;
  const belowFloor =
    query.minFit !== null && page.belowFloor
      ? ` ${page.belowFloor}${page.belowFloorCapped ? "+" : ""} more scored below fit ${query.minFit}.`
      : "";
  const summary =
    page.total === 0
      ? `No jobs ${scope}.${belowFloor}`
      : page.rows.length === 0
        ? `No rows on this page: the cursor is past the last of the ${jobs} ${scope}.`
        : `${jobs} ${scope}. This page has ${page.rows.length}${page.nextCursor ? "; pass nextCursor for more" : page.rows.length === page.total ? "" : ", the last page"}.${belowFloor}`;
  const approvals =
    page.rows.length &&
    (query.stage === "shortlisted" || query.stage === "resume")
      ? ` Resumes approved on this page: ${data.rows.filter((row) => row.resumeStatus === "approved").length} of ${page.rows.length}.`
      : "";
  return {
    page,
    label:
      `Jobs ${scope}${page.rows.length < page.total ? ` (one page: ${page.rows.length} of ${total})` : ""}`.slice(
        0,
        200,
      ),
    summary: `${summary}${approvals} Its counts are unfiltered stage totals.`,
    data,
  };
}

/**
 * Why this job has no saved resume to export, or null when it has one: the
 * same precondition `ResumeService.exportPdf` and `exportDocx` hold, stated
 * with the job's real state so the screen and chat both hear the actual reason.
 */
function resumeExportMissingReason(
  { job, resume }: Pick<ResumeCommandOutputs["get_resume"], "job" | "resume">,
  format: "pdf" | "docx" = "pdf",
): string | null {
  if (resume?.draft) return null;
  const name = `${job.title} at ${job.company}`;
  const nothing =
    format === "docx"
      ? "No Word document was exported and no file was written."
      : "No PDF was exported and no file was written.";
  if (!resume)
    return `${name} has no saved resume. ${nothing}${
      job.stage === "found" || job.stage === "hidden"
        ? " The job is in Find jobs."
        : ""
    }`;
  if (resume.state === "queued" || resume.state === "writing")
    return `${name}'s resume is still being written, so there is no saved draft yet. ${nothing}`;
  if (resume.state === "failed")
    return `Writing ${name}'s resume failed, so there is no saved draft. ${nothing}`;
  return `${name} uses the imported resume file as is (level ${resume.level}), so there is no written resume to export. ${nothing}`;
}

type Handlers = {
  [K in ResumeCommandName]: (
    input: z.output<(typeof RESUME_COMMANDS)[K]["input"]>,
  ) => ResumeCommandOutputs[K] | Promise<ResumeCommandOutputs[K]>;
};

export type RunResumeCommand = <K extends ResumeCommandName>(
  name: K,
  input: unknown,
) => Promise<ResumeCommandOutputs[K]>;

/**
 * Runs one Shortlisted command after checking its input; the screen and the
 * Assistant both call this.
 */
export function createResumeCommandRunner(
  service: () => Promise<ResumeService>,
  read: () => Promise<ResumeCommandReads> = service,
  exportPdf?: (
    resumes: ResumeService,
    jobId: number,
  ) => Promise<ResumePdfExportResult>,
  exportDocx?: (
    resumes: ResumeService,
    jobId: number,
  ) => Promise<ResumeDocxExportResult>,
): RunResumeCommand {
  const handlers: Handlers = {
    list_shortlisted: async (input) => (await read()).list(input),
    get_resume: async ({ jobId }) => (await read()).get(jobId),
    save_resume: async ({ jobId, draft, expectedUpdatedAt, allowRemoval }) =>
      (await service()).saveDraft(
        jobId,
        draft,
        expectedUpdatedAt,
        allowRemoval,
      ),
    edit_resume: async (input) => (await service()).edit(input),
    set_resume_level: async ({ jobId, level }) =>
      (await service()).setLevel(jobId, level),
    undo_resume_level: async ({ jobId, changeId }) =>
      (await service()).undoLevel(jobId, changeId),
    rewrite_resume: async ({ jobId, expectedFailedAt }) =>
      (await service()).rewrite(jobId, expectedFailedAt),
    approve_resume: async ({ jobId, expectedUpdatedAt }) =>
      (await service()).approve(jobId, expectedUpdatedAt),
    export_resume_pdf: async ({ jobId }) => {
      // Only a saved draft can become a PDF; say so before any Save dialog
      // opens, so nobody picks a location for a file that cannot be written.
      const resumes = await service();
      const missing = resumeExportMissingReason(resumes.get(jobId), "pdf");
      if (missing) throw new Error(missing);
      if (!exportPdf)
        throw new Error("PDF export needs the app's file chooser.");
      return exportPdf(resumes, jobId);
    },
    export_resume_docx: async ({ jobId }) => {
      // Only a saved draft can become a Word document; say so before any Save
      // dialog opens, so nobody picks a location for a file that cannot be written.
      const resumes = await service();
      const missing = resumeExportMissingReason(resumes.get(jobId), "docx");
      if (missing) throw new Error(missing);
      if (!exportDocx)
        throw new Error("Word document export needs the app's file chooser.");
      return exportDocx(resumes, jobId);
    },
    undo_resume_change: async ({ jobId, changeId }) =>
      (await service()).undoChange(jobId, changeId),
  };

  return async (name, input) => {
    if (!Object.hasOwn(RESUME_COMMANDS, name)) {
      throw new Error(`There is no resume command named ${String(name)}.`);
    }
    const parsed: unknown = RESUME_COMMANDS[name].input.parse(input ?? {});
    const handler = handlers[name] as (value: unknown) => unknown;
    return (await handler(parsed)) as ResumeCommandOutputs[typeof name];
  };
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
