import { traceEvent } from "@nestor/core/run-trace";
import {
  ApplicationListPageSchema,
  ApplicationListQuerySchema,
  ApplyJobsInputSchema,
  ApplyJobsQueueResultSchema,
  ApplicationStoreDemoInputSchema,
  ApplicationStoreDemoResultSchema,
  DEFAULT_APPLICATION_APPLY_MODE,
  ApplicationTargetSchema,
  ApplicationRowSchema,
  ApplicationsForJobsInputSchema,
  ApplicationDetailsSchema,
  ApplicationCommandResultSchema,
  NeedsYouListQuerySchema,
  NeedsYouPageSchema,
  AnswerNeedsYouInputSchema,
  AnswerNeedsYouResultSchema,
  ResolveUncertainSendInputSchema,
  CheckUncertainSendResultSchema,
  ReportApplicationSendInputSchema,
  OpenApplicationResultSchema,
  type ApplicationAutomationMode,
} from "@nestor/contracts";
import {
  approveOriginalResumesForTests,
  seedTrackerDemo,
} from "@nestor/db/job-store";
import { applicationIdentity } from "@nestor/job-finder/applications";
import type { IpcMain } from "electron";

import { getApplicationStore } from "../services/job-finder/application-store";
import { getJobStore } from "../services/job-store";
import { isDesktopTestApiEnabled } from "../services/job-finder/test-api";
import { getApplicationService } from "../services/applications";
import {
  noteExplicitUserStart,
  startJobFinderRuntime,
} from "../services/job-finder/runtime";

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
      const { repository } = await startJobFinderRuntime();
      const settings = await repository.getSettings();
      traceEvent("application_requested", {
        input: value,
        settings,
        instruction:
          instruction?.mode ??
          settings.applicationAutomationMode ??
          DEFAULT_APPLICATION_APPLY_MODE,
      });
      if ((await repository.getActivityControl()).paused)
        throw new Error(
          "The person paused background work. Resume it before applying.",
        );
      noteExplicitUserStart();
      return ApplyJobsQueueResultSchema.parse(
        store.applyJobs(
          value,
          instruction
            ? instruction.mode === "autonomous_submit"
              ? instruction.mode
              : "confirm_before_submit"
            : (settings.applicationAutomationMode ??
                DEFAULT_APPLICATION_APPLY_MODE),
          instruction,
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
    case "get-application-details": {
      const { id } = ApplicationTargetSchema.parse(input);
      const application = store.getApplication(id);
      if (!application) return null;
      const work = store.getWork(id);
      const receipt = store.getSubmissionReceipt(id);
      const sendProgress =
        receipt && receipt.outcome !== "not_submitted"
          ? applicationIdentity(id, application.attempt).resultId ===
            receipt.resultId
            ? store.getAttemptProgress(id, application.attempt)
            : store
                .earlierAttemptProgress(id, application.attempt)
                .find(
                  ({ attempt }) =>
                    applicationIdentity(id, attempt).resultId ===
                    receipt.resultId,
                )
          : undefined;
      const sendReview = sendProgress?.sends?.find(
        ({ sendCallId }) => sendCallId === receipt?.idempotencyKey,
      )?.review;
      // A later run's available resume can help someone finish a handoff. A
      // send recap names its recorded attachments from the consumed press.
      const resume =
        sendReview && ["submitted", "uncertain"].includes(application.state)
          ? null
          : store.getResumeArtifact(id);
      return ApplicationDetailsSchema.parse({
        application,
        summary: work?.execution.summary ?? null,
        detail: work?.execution.detail ?? null,
        resumeFileName: resume?.fileName ?? null,
        resumeFilePath: resume?.filePath ?? null,
        reviewCard: sendReview ?? work?.reviewCard ?? null,
        receipt,
        ...(work?.execution.alreadyApplied
          ? { alreadyApplied: work.execution.alreadyApplied }
          : {}),
        ...(receipt?.outcome === "outcome_uncertain" &&
          sendProgress && {
            earlierSendForm: {
              filledFieldCount:
                sendReview?.answers.length ?? sendProgress.filledFields.length,
              attachedFileNames: (
                sendReview?.attachments ?? sendProgress.uploadedFiles
              ).map(({ fileName }) => fileName),
            },
          }),
        accessDetail:
          work?.execution.blocker?.code === "site_login_required"
            ? work.execution.blocker.detail
            : null,
      });
    }
    case "stop-application":
      await startJobFinderRuntime();
      return ApplicationCommandResultSchema.parse(
        await (
          await getApplicationService()
        ).stopApplication(ApplicationTargetSchema.parse(input).id),
      );
    case "send-application":
      await startJobFinderRuntime();
      noteExplicitUserStart();
      return (await getApplicationService()).sendPrepared(
        ApplicationTargetSchema.parse(input).id,
        instruction?.callId,
      );
    case "retry-application":
      await startJobFinderRuntime();
      noteExplicitUserStart();
      return ApplicationCommandResultSchema.parse(
        (await getApplicationService()).retryPreparation(
          ApplicationTargetSchema.parse(input).id,
        ),
      );
    case "report-application-send":
    case "resolve-uncertain-send": {
      const { id, sent } = (
        actionId === "report-application-send"
          ? ReportApplicationSendInputSchema
          : ResolveUncertainSendInputSchema
      ).parse(input);
      const row = store.getApplication(id);
      if (
        !row ||
        row.state === "submitted" ||
        (actionId === "resolve-uncertain-send" && row.state !== "uncertain")
      )
        return false;
      // A send the app made keeps an authority record, settled with the row.
      // The person's own press, or a send the app closed during, has none.
      const receipt = store.getSubmissionReceipt(id);
      if (receipt?.outcome === "outcome_uncertain") {
        const { getJobFinderApplicationAuthorityService } =
          await import("../services/job-finder");
        const { status } =
          await getJobFinderApplicationAuthorityService().resolveSubmissionOutcome(
            {
              uncertainOutcomeId: receipt.id,
              resolution: sent ? "submitted" : "not_submitted",
              confirmedOnEmployerSite: true,
            },
          );
        if (status !== "missing")
          return status === "recorded" || status === "duplicate";
      }
      await startJobFinderRuntime();
      return ApplicationCommandResultSchema.parse(
        await (await getApplicationService()).reportSendByPerson(id, sent),
      );
    }
    case "check-uncertain-send": {
      await startJobFinderRuntime();
      noteExplicitUserStart();
      return CheckUncertainSendResultSchema.parse(
        await (
          await getApplicationService()
        ).checkUncertainSend(ApplicationTargetSchema.parse(input).id),
      );
    }
    case "open-application": {
      await startJobFinderRuntime();
      noteExplicitUserStart();
      const opened = await (
        await getApplicationService()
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
    "stop-application",
    "send-application",
    "retry-application",
    "open-application",
    "report-application-send",
    "resolve-uncertain-send",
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
