import { traceEvent } from "@nestor/core/run-trace";
import {
  AiBehaviorPreferenceSchema,
  ApplicationListPageSchema,
  ApplicationListQuerySchema,
  ApplyJobsInputSchema,
  ApplyJobsQueueResultSchema,
  ApplicationStoreDemoInputSchema,
  ApplicationStoreDemoResultSchema,
  DEFAULT_APPLICATION_APPLY_MODE,
  ApplicationTargetSchema,
  RefillApplicationInputSchema,
  SaveApplicationLetterInputSchema,
  SaveApplicationLetterResultSchema,
  type ApplicationDetails,
  ApplicationRowSchema,
  ApplicationsForJobsInputSchema,
  ApplicationResumeActionResultSchema,
  ApplicationCommandResultSchema,
  NeedsYouListQuerySchema,
  NeedsYouPageSchema,
  AnswerNeedsYouInputSchema,
  AnswerNeedsYouResultSchema,
  ResolveUncertainSendInputSchema,
  ReopenConfirmedSendInputSchema,
  ReopenConfirmedSendResultSchema,
  CheckUncertainSendResultSchema,
  ReportApplicationSendInputSchema,
  OwnSendReportSchema,
  UndoOwnSendReportResultSchema,
  OpenApplicationResultSchema,
  type ApplicationAutomationMode,
} from "@nestor/contracts";
import {
  approveOriginalResumesForTests,
  seedTrackerDemo,
} from "@nestor/db/job-store";
import { applicationIdentity } from "@nestor/job-finder/application-identity";
import { readApplicationRecord } from "./application-record";
import {
  draftJobCoverLetter,
  pendingLetterEdit,
  readJobCoverLetter,
  saveJobCoverLetter,
} from "./application-letter-edit";
import { shell, type IpcMain } from "electron";

import { getApplicationStore } from "../services/job-finder/application-store";
import { getJobStore } from "../services/job-store";
import { getSendGuards } from "../services/send-guards";
import { isDesktopTestApiEnabled } from "../services/job-finder/test-api";

const loadApplicationService = () =>
  import("../services/applications").then((m) => m.getApplicationService());
const loadJobFinderRuntime = () => import("../services/job-finder/runtime");

/** Adds the letter the next fill or send will use, read the way that run reads it. */
async function withLetterEdit(
  id: number,
  details: ApplicationDetails,
): Promise<ApplicationDetails> {
  try {
    const { getApplicationDocumentLibrary } = await import(
      "../services/job-finder/application-document-library-instance"
    );
    const approved =
      await getApplicationDocumentLibrary().getLatestApprovedCoverLetter(
        String(details.application.jobId),
        applicationIdentity(id, details.application.attempt)
          .applicationRecordId,
      );
    const letterEdit = pendingLetterEdit(details, approved);
    return letterEdit ? { ...details, letterEdit } : details;
  } catch {
    // An unreadable document index hides only the pending edit, never the record.
    return details;
  }
}

/** The registered Assistant actions and preload bridge execute the same commands. */
export async function executeApplicationStoreCommand(
  actionId: string,
  input: unknown,
  instruction?: {
    conversationId: string;
    mode: ApplicationAutomationMode;
    callId?: string;
  },
): Promise<unknown> {
  const store = getApplicationStore();
  switch (actionId) {
    case "apply-jobs": {
      const value = ApplyJobsInputSchema.parse(input);
      const { noteExplicitUserStart, startJobFinderRuntime } =
        await loadJobFinderRuntime();
      const { repository } = await startJobFinderRuntime();
      const settings = await repository.getSettings();
      const savedMode = settings.applicationAutomationMode ?? DEFAULT_APPLICATION_APPLY_MODE;
      const mode = instruction && instruction.mode !== "autonomous_submit"
        ? "confirm_before_submit"
        : savedMode;
      traceEvent("application_requested", {
        input: value,
        settings,
        instruction: instruction?.mode === "prepare_only" ? instruction.mode : mode,
      });
      if ((await repository.getActivityControl()).paused)
        throw new Error(
          "The person paused background work. Resume it before applying.",
        );
      noteExplicitUserStart();
      const employerWeeklyLimit = AiBehaviorPreferenceSchema.parse(
        settings.aiBehavior ?? {},
      ).applying.maxApplicationsPerEmployerPerWeek;
      return ApplyJobsQueueResultSchema.parse(
        store.applyJobs(
          value,
          mode,
          instruction,
          { maxApplicationsPerEmployerPerWeek: employerWeeklyLimit },
        ),
      );
    }
    case "list-applications":
      return ApplicationListPageSchema.parse(
        store.listApplications(ApplicationListQuerySchema.parse(input ?? {})),
      );
    case "applications-for-jobs":
      return ApplicationRowSchema.array().parse(
        store.forJobs(ApplicationsForJobsInputSchema.parse(input).jobIds),
      );
    case "get-application-details":
    case "preview-application-resume":
    case "open-application-resume":
    case "reveal-application-resume": {
      const { id } = ApplicationTargetSchema.parse(input);
      const record = await readApplicationRecord(store, id);
      if (actionId === "get-application-details")
        return record?.details ? withLetterEdit(id, record.details) : null;
      if (actionId === "preview-application-resume")
        return record?.pdfBytes ?? null;
      if (!record?.filePath)
        return ApplicationResumeActionResultSchema.parse("unavailable");
      if (actionId === "reveal-application-resume") {
        shell.showItemInFolder(record.filePath);
        return ApplicationResumeActionResultSchema.parse("revealed");
      }
      const error = await shell.openPath(record.filePath);
      return ApplicationResumeActionResultSchema.parse(
        error ? "failed" : "opened",
      );
    }
    case "stop-application": {
      const { startJobFinderRuntime } = await loadJobFinderRuntime();
      await startJobFinderRuntime();
      return ApplicationCommandResultSchema.parse(
        await (
          await loadApplicationService()
        ).stopApplication(
          ApplicationTargetSchema.parse(input).id,
          // The assistant's tool call carries its instruction; the screen's
          // Stop is the person's own.
          instruction ? "assistant" : "person",
        ),
      );
    }
    case "send-application": {
      const { noteExplicitUserStart, startJobFinderRuntime } =
        await loadJobFinderRuntime();
      await startJobFinderRuntime();
      noteExplicitUserStart();
      return (await loadApplicationService()).sendPrepared(
        ApplicationTargetSchema.parse(input).id,
        instruction?.callId,
      );
    }
    case "refill-application": {
      const { id, attempt } = RefillApplicationInputSchema.parse(input);
      const { noteExplicitUserStart, startJobFinderRuntime } =
        await loadJobFinderRuntime();
      await startJobFinderRuntime();
      noteExplicitUserStart();
      return ApplicationCommandResultSchema.parse(
        (await loadApplicationService()).refillForReview(id, attempt),
      );
    }
    case "save-application-letter": {
      // Saving words starts no fill and no send; the next one uses them.
      const { id, text } = SaveApplicationLetterInputSchema.parse(input);
      const { startJobFinderRuntime } = await loadJobFinderRuntime();
      await startJobFinderRuntime();
      return SaveApplicationLetterResultSchema.parse(
        await (await loadApplicationService()).saveLetterEdit(id, text),
      );
    }
    // The job's own letter in Shortlisted, before any application exists.
    // Reading and saving start no runtime; drafting starts it for the model.
    case "get-job-cover-letter":
      return readJobCoverLetter(input);
    case "save-job-cover-letter":
      return saveJobCoverLetter(input);
    case "draft-job-cover-letter":
      return draftJobCoverLetter(input);
    case "retry-application": {
      const { noteExplicitUserStart, startJobFinderRuntime } =
        await loadJobFinderRuntime();
      const { repository } = await startJobFinderRuntime();
      const settings = await repository.getSettings();
      noteExplicitUserStart();
      return ApplicationCommandResultSchema.parse(
        (await loadApplicationService()).retryPreparation(
          ApplicationTargetSchema.parse(input).id,
          settings.applicationAutomationMode ?? DEFAULT_APPLICATION_APPLY_MODE,
        ),
      );
    }
    case "report-application-send":
    case "resolve-uncertain-send": {
      const { id, sent } = (
        actionId === "report-application-send"
          ? ReportApplicationSendInputSchema
          : ResolveUncertainSendInputSchema
      ).parse(input);
      const row = store.getApplication(id);
      if (!row || row.state === "submitted") return false;
      const receipt = store.getSubmissionReceipt(id);
      const guards = getSendGuards();
      const applicationRecordId = `application_${id}`;
      const {
        ALREADY_RECORDED_SIBLING_SUMMARY,
        personReportSiblingSummary,
        readPartitionedApplicationSends,
        settleAllUnsettledApplicationSends,
      } = await import("@nestor/job-finder/applications");
      const effectiveBefore = await readPartitionedApplicationSends(guards, {
        jobId: String(row.jobId),
        applicationRecordId,
      });
      const hasUnsettledLedgerKeys =
        effectiveBefore.unsettledNonWaiting.length > 0 ||
        (receipt?.outcome === "outcome_uncertain" &&
          receipt.browserAction?.reason !== "awaiting_email_verification" &&
          !effectiveBefore.all.some(
            (entry) => entry.idempotencyKey === receipt.idempotencyKey,
          ));
      if (
        actionId === "resolve-uncertain-send" &&
        !hasUnsettledLedgerKeys &&
        (row.state !== "uncertain" || receipt || effectiveBefore.all.length > 0)
      )
        return false;
      const resolveFallbackDestination = () => {
        const job = getJobStore().getJob(row.jobId);
        const fallbackUrl =
          store.getWork(id)?.reviewCard?.pageUrl ??
          job?.applyUrl ??
          job?.url ??
          null;
        return (
          receipt?.evidence[0]?.destination ??
          (fallbackUrl && URL.canParse(fallbackUrl)
            ? (() => {
                const parsed = new URL(fallbackUrl);
                return {
                  origin: parsed.origin,
                  safePath: parsed.pathname,
                };
              })()
            : null)
        );
      };
      // If an already-submitted sibling exists in the effective ledger, settle
      // remaining non-waiting uncertain siblings to not_submitted and project
      // the row to that submitted receipt (never downgrade to stopped).
      const alreadySubmitted = effectiveBefore.submitted[0] ?? null;
      if (alreadySubmitted) {
        const siblingResult = await settleAllUnsettledApplicationSends({
          repository: guards,
          jobId: String(row.jobId),
          applicationRecordId,
          resolution: "not_submitted",
          evidenceKind: "operator_confirmation",
          summary: ALREADY_RECORDED_SIBLING_SUMMARY,
          destination: resolveFallbackDestination(),
        });
        if (!siblingResult.allSettled) return false;
        if (typeof store.reportSendByPerson === "function") {
          return store.reportSendByPerson(id, alreadySubmitted);
        }
        const { startJobFinderRuntime } = await loadJobFinderRuntime();
        await startJobFinderRuntime();
        return ApplicationCommandResultSchema.parse(
          await (await loadApplicationService()).reportSendByPerson(id, true),
        );
      }
      // A send the app made keeps authority records, settled with the row.
      // Settle EVERY non-waiting unsettled key for this application (preserving
      // active waiting OTP keys and each key's own destination URL), and fail
      // closed if any sibling write fails or is skipped.
      if (receipt?.outcome === "outcome_uncertain") {
        const { getJobFinderApplicationAuthorityService } =
          await import("../services/job-finder/application-authority-service");
        const nonWaitingSiblings = effectiveBefore.unsettledNonWaiting.filter(
          (entry) => entry.id !== receipt.id,
        );
        const { status } =
          await getJobFinderApplicationAuthorityService().resolveSubmissionOutcome(
            {
              uncertainOutcomeId: receipt.id,
              resolution: sent ? "submitted" : "not_submitted",
              confirmedByPerson: true,
            },
          );
        if (status !== "missing") {
          const ok = status === "recorded" || status === "duplicate";
          if (!ok) return false;
          if (nonWaitingSiblings.length > 0) {
            // receipt.id is already resolved to submitted/not_submitted above;
            // settle every additional non-waiting unsettled key to not_submitted
            // while preserving each key's own destination and any waiting OTP key.
            const siblingResult = await settleAllUnsettledApplicationSends({
              repository: guards,
              jobId: String(row.jobId),
              applicationRecordId,
              resolution: "not_submitted",
              evidenceKind: "operator_confirmation",
              summary: personReportSiblingSummary(sent),
              destination: resolveFallbackDestination(),
              excludeOutcomeIds: new Set([receipt.id]),
            });
            if (
              !siblingResult.allSettled ||
              siblingResult.settledCount < nonWaitingSiblings.length ||
              siblingResult.effectiveAfter.unsettledNonWaiting.length > 0
            ) {
              return false;
            }
            const postSubmitted = siblingResult.effectiveAfter.submitted[0];
            if (
              postSubmitted &&
              store.getApplication(id)?.state !== "submitted" &&
              typeof store.reportSendByPerson === "function"
            ) {
              store.reportSendByPerson(id, postSubmitted);
            }
          }
          return true;
        }
      }
      const { startJobFinderRuntime } = await loadJobFinderRuntime();
      await startJobFinderRuntime();
      return ApplicationCommandResultSchema.parse(
        await (await loadApplicationService()).reportSendByPerson(id, sent),
      );
    }
    case "own-send-report":
      // Whether the person can still take back their own "sent" report.
      return OwnSendReportSchema.parse(
        store.ownSendReport(ApplicationTargetSchema.parse(input).id),
      );
    case "undo-own-send-report":
      // The person takes that report back. A change to their own record
      // only: it sends nothing, queues nothing and starts no runtime, and
      // the send ledger is not written.
      return UndoOwnSendReportResultSchema.parse(
        store.undoOwnSendReport(ApplicationTargetSchema.parse(input).id),
      );
    case "reopen-confirmed-send": {
      // The person's doubt about a recorded confirmation. It appends an
      // uncertain revision to the ledger and never sends or replays.
      const { id, note } = ReopenConfirmedSendInputSchema.parse(input);
      const { reopenConfirmedSend } =
        await import("@nestor/job-finder/applications");
      return ReopenConfirmedSendResultSchema.parse(
        await reopenConfirmedSend({
          applications: store,
          repository: getSendGuards(),
          id,
          note: note ?? null,
        }),
      );
    }
    case "check-uncertain-send": {
      const { noteExplicitUserStart, startJobFinderRuntime } =
        await loadJobFinderRuntime();
      await startJobFinderRuntime();
      noteExplicitUserStart();
      return CheckUncertainSendResultSchema.parse(
        await (
          await loadApplicationService()
        ).checkUncertainSend(ApplicationTargetSchema.parse(input).id),
      );
    }
    case "open-application": {
      const { noteExplicitUserStart, startJobFinderRuntime } =
        await loadJobFinderRuntime();
      await startJobFinderRuntime();
      noteExplicitUserStart();
      const opened = await (
        await loadApplicationService()
      ).open(ApplicationTargetSchema.parse(input).id);
      return OpenApplicationResultSchema.parse(opened);
    }
    case "list-needs-you":
      return NeedsYouPageSchema.parse(
        store.needsYou.list(NeedsYouListQuerySchema.parse(input ?? {})),
      );
    case "answer-needs-you":
      return AnswerNeedsYouResultSchema.parse(
        store.needsYou.answer(AnswerNeedsYouInputSchema.parse(input)),
      );
    default:
      throw new Error("Unknown application command.");
  }
}

export function registerApplicationStoreRoutes(ipcMain: IpcMain): void {
  for (const action of [
    "apply-jobs",
    "list-applications",
    "applications-for-jobs",
    "get-application-details",
    "preview-application-resume",
    "open-application-resume",
    "reveal-application-resume",
    "stop-application",
    "send-application",
    "retry-application",
    "refill-application",
    "save-application-letter",
    "get-job-cover-letter",
    "save-job-cover-letter",
    "draft-job-cover-letter",
    "open-application",
    "report-application-send",
    "own-send-report",
    "undo-own-send-report",
    "resolve-uncertain-send",
    "reopen-confirmed-send",
    "check-uncertain-send",
    "list-needs-you",
    "answer-needs-you",
  ]) {
    ipcMain.handle(`job-finder:${action}`, (_event, input: unknown) =>
      executeApplicationStoreCommand(action, input),
    );
  }
  ipcMain.handle(
    "job-finder:test-load-applications-store-demo",
    (_event, input: unknown) => {
      if (!isDesktopTestApiEnabled())
        throw new Error("Desktop test API is disabled.");
      const { sourceUrl, trackApplications } =
        ApplicationStoreDemoInputSchema.parse(input);
      const origin = new URL(sourceUrl).origin;
      if (
        !["127.0.0.1", "localhost", "[::1]"].includes(new URL(origin).hostname)
      ) {
        throw new Error("The applications demo requires a local replica site.");
      }
      const store = getJobStore();
      return store.transaction(() => {
        const { added } = store.saveFoundJobs({
          searchId: "applications-demo",
          jobs: [1, 2, 3].map((n) => ({
            title: `Application demo ${n}`,
            company: `Replica ${n}`,
            location: "Remote",
            workModes: ["remote"],
            url: `${origin}/store-demo/${n}`,
            applyUrl: null,
            sourceId: "applications-demo",
            sourceLabel: "Local replica",
            sourceJobId: String(n),
            postedAt: null,
            salaryText: null,
            salaryMin: null,
            salaryMax: null,
            salaryCurrency: null,
            seniority: null,
            employmentType: null,
            summary: null,
            description: "Synthetic listing for the applications store check.",
          })),
        });
        if (added.length !== 3)
          throw new Error("Load the applications demo in an empty instance.");
        const approvedIds = added.slice(0, 2);
        approveOriginalResumesForTests(store, approvedIds);
        if (trackApplications) seedTrackerDemo(store, approvedIds);
        return ApplicationStoreDemoResultSchema.parse({
          approvedIds,
          unapprovedId: added[2],
        });
      });
    },
  );
}
