import {
  APPLICATION_COMMANDS,
  ApplyJobsInputSchema,
  ApplyJobsQueueResultSchema,
  ApplicationTargetSchema,
  DEFAULT_APPLICATION_APPLY_MODE,
  applicationSendNeedsSettling,
  describeApplicationStatus,
  nestorIsSettlingSend,
  type ApplicationCommandOutputs,
  type ApplicationAutomationMode,
  type ApplyJobsResult,
} from "@nestor/contracts";
import {
  assistantCommandTools,
  decideUnderGrants,
  followApplications,
  followApplicationBatch,
  followResumePrepBatch,
  AssistantToolError,
  type AssistantToolContext,
} from "@nestor/job-finder";
import { runApplicationCommand } from "../application-commands";
import { getApplicationStore } from "../job-finder/applications/application-store";
import { startJobFinderRuntime } from "../job-finder/startup/runtime";

/** The most jobs one run watch can name (AssistantRunRef.jobIds). */
const WATCH_JOB_LIMIT = 2000;

async function savedMode() {
  const { repository } = await startJobFinderRuntime();
  if ((await repository.getActivityControl()).paused)
    throw new AssistantToolError(
      "refused",
      "The person paused background work. Resume it before applying or sending.",
    );
  return (
    (await repository.getSettings()).applicationAutomationMode ??
    DEFAULT_APPLICATION_APPLY_MODE
  );
}

export function assistantApplicationCommands() {
  return assistantCommandTools<
    typeof APPLICATION_COMMANDS,
    ApplicationCommandOutputs
  >(APPLICATION_COMMANDS, runApplicationCommand, {
    group: "applications",
    results: {
      open_application: (opened) => ({
        summary: opened
          ? "Opened the exact filled application in the app browser."
          : "That application form is no longer available.",
        data: { opened },
      }),
      stop_application: (stopped) => ({
        summary: stopped
          ? "Stopped the application and closed its tab. Nothing already sent was undone."
          : "The application had already moved on; nothing was stopped.",
        data: { stopped },
      }),
      // Where it stands, in the words every screen uses: the stored state
      // alone would call a legacy declined application "ready".
      get_application_details: (value) => {
        if (!value)
          return { summary: "That application no longer exists.", data: value };
        const { label, hint } = describeApplicationStatus(
          value.application.status,
        );
        return {
          summary: `${value.application.title}: ${label}. ${hint}`,
          data: value,
        };
      },
    },
  }).map((tool) => {
    if (tool.name === "apply_to_jobs")
      return {
        ...tool,
        async execute(
          input: unknown,
          { ports, session }: AssistantToolContext,
        ) {
          const { selection, ...options } = ApplyJobsInputSchema.parse(input);
          // A filter expanded into ids is still a bulk choice: it must not
          // bring back a job Apply left unsent as already applied.
          const bulk = "filter" in selection ? true : (options.bulk ?? selection.ids.length > 1);
          const ids = getApplicationStore().selectedJobIds(selection);
          const decisions = decideUnderGrants({
            grants: await session.grants.list(),
            jobIds: ids.map(String),
            action: "prepare",
            savedMode: await savedMode(),
          });
          const groups = new Map<ApplicationAutomationMode, number[]>();
          const refused = decisions.filter((d) => !d.allowed);
          for (const d of decisions)
            if (d.allowed && d.mode) {
              const group = groups.get(d.mode) ?? [];
              group.push(Number(d.jobId));
              groups.set(d.mode, group);
            }
          if (!groups.size && ids.length)
            throw new AssistantToolError("refused", refused[0]!.reason!);
          const result: ApplyJobsResult = {
            queued: 0,
            unchanged: 0,
            notReady: 0,
          };
          const skippedByReason: Record<string, number> = {};
          for (const [mode, jobIds] of groups) {
            for (let offset = 0; offset < jobIds.length; offset += 5000) {
              session.assertCurrent();
              const next = ApplyJobsQueueResultSchema.parse(
                await runApplicationCommand(
                  "apply_to_jobs",
                  {
                    selection: { ids: jobIds.slice(offset, offset + 5000) },
                    ...options,
                    bulk,
                  },
                  { conversationId: session.conversationId, mode },
                ),
              );
              for (const skip of next.skipped) {
                const reason = skip.reason === "application_exists" && skip.applicationState
                  ? skip.applicationState
                  : skip.reason;
                skippedByReason[reason] = (skippedByReason[reason] ?? 0) + 1;
              }
              result.queued += next.queued;
              result.unchanged += next.unchanged;
              result.notReady += next.notReady;
            }
          }
          // Track single/pair named jobs individually for immediate per-job
          // handoffs and receipts; track multi-job and filtered batches as one
          // durable batch watch that emits concise milestones and a completion
          // summary directly in chat without polling.
          const followed: number[] = [];
          const batchIds: string[] = [];
          const resumePrepBatchIds: string[] = [];
          let writingResumeCount = 0;
          const picked = [...groups.values()].flat();
          const activeRows = [];
          const activeJobIds = new Set<number>();
          if (result.queued > 0) {
            for (let offset = 0; offset < picked.length; offset += 200) {
              const rows = await runApplicationCommand(
                "applications_for_jobs",
                { jobIds: picked.slice(offset, offset + 200) },
              );
              for (const row of rows) {
                // Apply has it: the same lane every screen calls working.
                if (row.status.lane === "working") {
                  activeRows.push(row);
                  activeJobIds.add(row.jobId);
                }
              }
            }
            if (!bulk && activeRows.length > 0 && activeRows.length <= 2) {
              followed.push(
                ...(await followApplications(
                  activeRows,
                  session,
                  "The application the person asked for",
                )),
              );
            } else if (
              activeRows.length > 0 &&
              typeof session.createResultSet === "function"
            ) {
              // One watch names at most WATCH_JOB_LIMIT jobs, so a larger
              // batch is followed as several watches.
              for (
                let offset = 0;
                offset < activeRows.length;
                offset += WATCH_JOB_LIMIT
              ) {
                const tracked = await followApplicationBatch({
                  jobIds: activeRows
                    .slice(offset, offset + WATCH_JOB_LIMIT)
                    .map((row) => row.jobId),
                  session,
                  what: !("ids" in selection)
                    ? "The filtered Apply batch the person started"
                    : "The Apply batch the person started",
                });
                if (tracked) batchIds.push(tracked.batchId);
              }
            }
          }
          if (
            result.notReady > 0 &&
            typeof session.createResultSet === "function" &&
            typeof ports?.readCommand === "function"
          ) {
            // Every job not yet applying is checked, 20 reads at a time, so
            // a batch past the first 200 still continues by itself once its
            // resumes finish.
            const writingJobIds: number[] = [];
            const candidates = picked.filter(
              (jobId) => !activeJobIds.has(jobId),
            );
            for (let offset = 0; offset < candidates.length; offset += 20) {
              const checks = await Promise.all(
                candidates.slice(offset, offset + 20).map((jobId) =>
                  ports
                    .readCommand("get_resume", { jobId })
                    .catch(() => null),
                ),
              );
              for (const entry of checks) {
                if (
                  entry?.resume &&
                  (entry.resume.state === "queued" ||
                    entry.resume.state === "writing") &&
                  entry.resume.level !== "aggressive"
                ) {
                  writingJobIds.push(entry.job.id);
                }
              }
            }
            for (
              let offset = 0;
              offset < writingJobIds.length;
              offset += WATCH_JOB_LIMIT
            ) {
              const prep = await followResumePrepBatch({
                jobIds: writingJobIds.slice(offset, offset + WATCH_JOB_LIMIT),
                session,
                what: "Resumes finishing for the Apply request the person started",
              });
              if (!prep) continue;
              resumePrepBatchIds.push(prep.batchId);
              writingResumeCount += prep.trackedJobCount;
            }
          }
          const [batchId] = batchIds;
          const [resumePrepBatchId] = resumePrepBatchIds;
          const trackingNote = followed.length
            ? " This chat continues when each one is sent, fails or needs the person, so there is nothing to check until then."
            : batchId
              ? " This chat tracks the batch automatically and posts concise progress milestones and a completion summary here, even if you switch screens."
              : "";
          const resumePrepNote =
            resumePrepBatchId && writingResumeCount > 0
              ? ` ${writingResumeCount} ${writingResumeCount === 1 ? "job is" : "jobs are"} still writing resumes; this chat will automatically continue once ${writingResumeCount === 1 ? "it finishes" : "they finish"} so they can be queued for Apply.`
              : "";
          const reasonLabels: Record<string, string> = {
            employer_pacing_limit: "at the weekly employer limit",
            employer_needs_you: "with open Needs you tasks at the employer",
            site_quota_cooldown: "waiting for a site cooldown",
            resume_approval_required: "awaiting resume approval",
            resume_waiting: "waiting for a resume",
            closed: "closed postings",
            uncertain: "unconfirmed sends",
          };
          const reasons = Object.entries(skippedByReason)
            .map(([reason, count]) => `${count} ${reasonLabels[reason] ?? reason.replaceAll("_", " ")}`)
            .join(", ");
          return {
            summary: `Queued ${result.queued} ${result.queued === 1 ? "application" : "applications"}.${reasons ? ` Skipped ${result.unchanged + result.notReady} (${reasons}).` : ""}${refused.length ? ` ${refused.length} outside the recorded instruction were left out.` : ""}${result.queued ? " Apply runs in the background." : ""}${trackingNote}${resumePrepNote}`,
            data: {
              ...result,
              skippedByReason,
              refused: refused.length,
              followed,
              ...(batchId ? { batchId } : {}),
              ...(batchIds.length > 1 ? { batchIds } : {}),
              ...(resumePrepBatchId ? { resumePrepBatchId } : {}),
              ...(resumePrepBatchIds.length > 1 ? { resumePrepBatchIds } : {}),
            },
          };
        },
      };
    if (tool.name === "send_application")
      return {
        ...tool,
        async execute(input: unknown, context: AssistantToolContext) {
          const { session } = context;
          const target = ApplicationTargetSchema.parse(input);
          const row = getApplicationStore().getApplication(target.id);
          if (!row)
            throw new AssistantToolError(
              "not_found",
              "That application no longer exists.",
            );
          const currentMode = await savedMode();
          session.assertCurrent();
          await session.releaseBrowserLease?.();
          const sent = await runApplicationCommand("send_application", target, {
            conversationId: session.conversationId,
            mode: currentMode,
            callId: session.callId ?? `${session.turnId}_send_${target.id}`,
          });
          const details = await runApplicationCommand(
            "get_application_details",
            target,
          );
          // What happened, read from where the application now stands.
          const status = details?.application.status;
          return {
            summary: sent
              ? "The site confirmed the application was sent."
              : status?.lane === "sent"
                ? "This application is already recorded as sent. It was not sent again."
                : status &&
                    (applicationSendNeedsSettling(status) ||
                      nestorIsSettlingSend(status))
                  ? `Sending was not confirmed. ${describeApplicationStatus(status).hint}`
                  : details?.application.error
                    ? `Not sent: ${details.application.error}`
                    : "The application was not sent. Check its current work state before trying again.",
            data: details,
          };
        },
      };
    return tool;
  });
}
