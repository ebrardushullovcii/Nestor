import {
  PROFILE_COMMANDS,
  TRACKER_COMMANDS,
  TRACKER_STATUS_LABEL,
  type JobCommandOutputs,
  type ResumeCommandOutputs,
  type TrackerCommandOutputs,
  type TrackerChange,
  type SiteChange,
} from "@nestor/contracts";
import {
  assistantCommandTools,
  followResumeWrites,
  followStartedSearch,
  trackerReadReceipts,
  guardResumeEditor,
  resumeCommandReceipts,
  resumeExportResult,
  resumeReadResult,
  resumeResultData,
  needsYouCommandTools,
  guardProfileCommand,
  profilePatchReceipts,
  type AssistantToolContext,
} from "@nestor/job-finder";

import { runNeedsYouCommand } from "../../routes/needs-you";
import { runJobCommand } from "../job-commands";
import { getJobStore } from "../job-store";
import {
  ASSISTANT_JOB_COMMANDS,
  ASSISTANT_RESUME_COMMANDS,
  assistantJobListResult,
  assistantJobCounts,
  countAssistantJobs,
} from "@nestor/job-finder/resumes";
import { runResumeCommand } from "../../routes/resumes";
import { runTrackerCommand } from "../../routes/tracker";
import { assistantApplicationCommands } from "./application-commands";

type ResumeCommands = typeof ASSISTANT_RESUME_COMMANDS;

async function trackerChange<T extends TrackerChange>(
  value: T,
  summary: string,
  { session }: AssistantToolContext,
) {
  if (!value.undoId) return { summary, data: value };
  const { part } = await session.recordChange({
    target: "app_command",
    targetId: String(value.undoId),
    summary,
    undoCommand: {
      name: "undo_tracker_change",
      input: { undoId: value.undoId },
      expectedCount: value.undoCount,
    },
    entries: [
      {
        path: ["tracker"],
        kind: "set",
        before: "Previous value",
        after: summary,
        index: null,
        label: "Application tracking",
      },
    ],
  });
  return { summary, data: value, parts: [part] };
}

async function siteChange<T extends SiteChange>(
  value: T,
  summary: string,
  { session }: AssistantToolContext,
) {
  if (!value.undoId) return { summary, data: value };
  const { part } = await session.recordChange({
    target: "app_command",
    targetId: String(value.undoId),
    summary,
    undoCommand: {
      name: "undo_site_change",
      input: { undoId: value.undoId },
      expectedCount: value.undoCount,
    },
    entries: [
      {
        path: ["sites"],
        kind: "set",
        before: "Previous sites",
        after: summary,
        index: null,
        label: "Job sites",
      },
    ],
  });
  return { summary, data: value, parts: [part] };
}

/**
 * A resume write runs in the background. The chat follows the ones it
 * starts and reports when they are written (an Original is ready at once and
 * needs no report).
 */
async function followResumeWrite(
  value: { state: string } | null,
  jobId: number,
  session: AssistantToolContext["session"],
): Promise<string> {
  if (value?.state !== "queued" && value?.state !== "writing") return "";
  try {
    await followResumeWrites({
      jobIds: [jobId],
      session,
      what: "The resume writing the person asked for",
    });
  } catch {
    // The write itself started; only the follow-up report is missing.
    return " Read get_resume later for the result.";
  }
  return " This chat continues by itself when it is written; finish this turn without checking on it.";
}

/** Add each screen's command catalog here as its store lands. */
export function assistantAppCommands() {
  const resumeReceipts = resumeCommandReceipts(runResumeCommand);
  const profilePatchReceiptsForCommands = profilePatchReceipts(runJobCommand);
  return [
    ...assistantApplicationCommands(),
    ...needsYouCommandTools(runNeedsYouCommand),
    ...assistantCommandTools<typeof TRACKER_COMMANDS, TrackerCommandOutputs>(
      TRACKER_COMMANDS,
      runTrackerCommand,
      {
        group: "tracking",
        results: {
          ...trackerReadReceipts,
          check_replies: (value, _input, context) =>
            trackerChange(
              value,
              value.summary ?? "Checked mailbox for employer replies.",
              context,
            ),
          get_reply_check_status: (value) => ({
            summary:
              value.summary ??
              (value.status === "running"
                ? "Checking mailbox for employer replies."
                : "No reply check has run yet."),
            data: value,
          }),
          resolve_possible_match: (value, input, context) =>
            trackerChange(
              value,
              !value.resolved
                ? "That reply was already settled."
                : value.update
                  ? `Recorded the reply on ${value.update.company} · ${value.update.title}.`
                  : input.jobId === null
                    ? "Dismissed the reply."
                    : "Settled the reply; it changed nothing on that application.",
              context,
            ),
          set_status: (value, input, context) =>
            trackerChange(
              value,
              `Moved ${value.changed} ${value.changed === 1 ? "application" : "applications"} to ${TRACKER_STATUS_LABEL[input.status]}.`,
              context,
            ),
          set_archived: (value, input, context) =>
            trackerChange(
              value,
              `${input.archived ? "Archived" : "Restored"} ${value.changed} ${value.changed === 1 ? "application" : "applications"}.`,
              context,
            ),
          add_event: (value, input, context) =>
            trackerChange(
              value,
              `Added ${input.kind}: ${value.title}.`,
              context,
            ),
          update_event: (value, _input, context) =>
            trackerChange(
              value,
              `Updated ${value.kind}: ${value.title}.`,
              context,
            ),
          delete_event: (value, _input, context) =>
            trackerChange(
              value,
              value.deleted
                ? "Deleted the tracker entry."
                : "That tracker entry was not deleted.",
              context,
            ),
          set_tags: (value, _input, context) =>
            trackerChange(
              value,
              `Changed ${value.changed} application tags.`,
              context,
            ),
          save_view: (value, _input, context) =>
            trackerChange(
              value,
              `Saved the Applications view ${value.name}.`,
              context,
            ),
          delete_view: (value, _input, context) =>
            trackerChange(
              value,
              value.deleted
                ? "Deleted the saved Applications view."
                : "That view was not deleted.",
              context,
            ),
          undo_tracker_change: (value) => ({
            summary: `${value.changed ? "Undid the tracker change." : "Nothing changed."}${value.skipped ? " Later edits were kept." : ""}`,
            data: value,
          }),
        },
      },
    ),
    ...assistantCommandTools<typeof ASSISTANT_JOB_COMMANDS, JobCommandOutputs>(
      ASSISTANT_JOB_COMMANDS,
      runJobCommand,
      {
        group: (name) =>
          name === "get_settings" || name === "patch_settings"
            ? "settings"
            : name in PROFILE_COMMANDS
              ? "profile"
              : "jobs",
        beforeRun: guardProfileCommand,
        before: profilePatchReceiptsForCommands.before,
        replaces: {
          list_jobs: ["query_jobs", "show_jobs", "compare_jobs"],
          move_jobs: [
            "shortlist_jobs",
            "shortlist_result_set",
            "remove_from_shortlist",
            "dismiss_jobs",
            "restore_jobs",
          ],
          start_search: ["search_for_jobs"],
          stop_search: ["cancel_search"],
        },
        results: {
          ...profilePatchReceiptsForCommands.results,
          start_search: (status, _input, { session }) =>
            followStartedSearch(status, session, "The search"),
          keep_reading: (status, _input, { session }) =>
            followStartedSearch(
              status,
              session,
              "Reading on where the last search stopped",
            ),
          stage_counts: (counts) => ({
            summary: "Current job counts.",
            data: assistantJobCounts(counts),
          }),
          count_jobs: (_value, input) => ({
            summary: "Matching jobs.",
            data: { total: countAssistantJobs(getJobStore(), input) },
          }),

          list_sites: (page) => ({
            summary: `${page.total} ${page.total === 1 ? "job site matches" : "job sites match"}; ${page.enabledTotal} turned on in total.`,
            data: {
              ...page,
              rows: page.rows.map(
                ({ id, label, url, enabled, health, lastSearchedAt }) => ({
                  id,
                  label,
                  url,
                  enabled,
                  health,
                  lastSearchedAt,
                }),
              ),
            },
          }),
          save_source_openings: (result) => {
            const added = result.saved.filter((job) => job.added).length;
            const existing = result.saved.length - added;
            return {
              summary: [
                `${added} added to Found`,
                existing && `${existing} already saved`,
                result.missing.length &&
                  `${result.missing.length} not verified`,
              ]
                .filter(Boolean)
                .join(" · "),
              data: result,
            };
          },
          add_sites: (value, _input, context) =>
            siteChange(
              value,
              `Added ${value.added} ${value.added === 1 ? "job site" : "job sites"}; ${value.duplicates} ${value.duplicates === 1 ? "duplicate" : "duplicates"}.${value.invalid.length ? ` ${value.invalid.length} invalid entries were left out.` : ""}`,
              context,
            ),
          update_site: (value, _input, context) =>
            value
              ? siteChange(
                  value,
                  value.undoId
                    ? `Updated ${value.label}.`
                    : `${value.label} already matches the requested values.`,
                  context,
                )
              : { summary: "That job site no longer exists.", data: null },
          remove_site: (value, _input, context) =>
            siteChange(
              value,
              value.removed
                ? "Removed the site. Saved jobs remain."
                : "That site was not removed.",
              context,
            ),
          set_sites_enabled: (value, input, context) =>
            siteChange(
              value,
              `Turned ${input.enabled ? "on" : "off"} ${value.changed} job sites.`,
              context,
            ),
          undo_site_change: (value) => ({
            summary: `Restored ${value.changed} job sites.${value.skipped ? ` ${value.skipped} later changes were kept.` : ""}`,
            data: value,
          }),

          list_jobs: async (_page, input, { session }) => {
            const { page, label, summary, data } = assistantJobListResult(
              getJobStore(),
              input,
            );
            await session.createResultSet({
              kind: "jobs",
              label,
              itemIds: page.rows.map((row) => String(row.id)),
              source: "tool_query",
            });
            return { summary, data };
          },
          get_job: async (job, _input, { session }) => {
            if (job)
              await session.createResultSet({
                kind: "jobs",
                label: job.title,
                itemIds: [String(job.id)],
                source: "tool_query",
              });
            return {
              summary: job
                ? `${job.title} at ${job.company}.`
                : "That job was not found.",
              data: job,
            };
          },
          async move_jobs(result, input, { session }) {
            const destination = {
              found: "Find jobs",
              hidden: "Hidden",
              shortlisted: "Shortlisted",
            }[input.to];
            const summary = `Moved ${result.moved} ${result.moved === 1 ? "job" : "jobs"} to ${destination}.`;
            if (!result.moveId || !result.moved)
              return { summary, data: result };
            const { part } = await session.recordChange({
              target: "app_command",
              targetId: String(result.moveId),
              summary,
              undoCommand: {
                name: "undo_move",
                input: { moveId: result.moveId },
                expectedCount: result.moved,
              },
              entries: [
                {
                  path: ["stage"],
                  kind: "set",
                  before: "Previous stages",
                  after: destination,
                  index: null,
                  label: "Job stage",
                },
              ],
            });
            return { summary, data: result, parts: [part], canFinish: true };
          },
          undo_move: (result) => ({
            summary: `Moved ${result.moved} ${result.moved === 1 ? "job" : "jobs"} back. Later changes were kept.`,
            data: result,
          }),
        },
      },
    ),
    ...assistantCommandTools<ResumeCommands, ResumeCommandOutputs>(
      ASSISTANT_RESUME_COMMANDS,
      runResumeCommand,
      {
        group: "resume",
        before: {
          save_resume: resumeReceipts.before,
          edit_resume: resumeReceipts.before,
          approve_resume: resumeReceipts.beforeApprove,
          set_resume_level: (input, context) =>
            guardResumeEditor(input.jobId, context),
          rewrite_resume: (input, context) =>
            guardResumeEditor(input.jobId, context),
          undo_resume_level: (input, context) =>
            guardResumeEditor(input.jobId, context),
          undo_resume_change: (input, context) =>
            guardResumeEditor(input.jobId, context),
        },
        replaces: {
          get_resume: ["read_resume"],
          save_resume: ["edit_resume", "revise_resume", "set_resume_template"],
          rewrite_resume: ["generate_resumes"],
          approve_resume: ["action_approve_resumes"],
        },
        results: {
          export_resume_pdf: (value, input) =>
            resumeExportResult(
              value,
              async () =>
                (await runResumeCommand("get_resume", { jobId: input.jobId }))
                  .job,
            ),
          list_shortlisted: async (_page, input, { session }) => {
            const { page, label, summary, data } = assistantJobListResult(
              getJobStore(),
              input,
            );
            await session.createResultSet({
              kind: "jobs",
              label,
              itemIds: page.rows.map((row) => String(row.id)),
              source: "tool_query",
            });
            return { summary, data };
          },
          get_resume: resumeReadResult,
          undo_resume_change: (value) => ({
            summary: "Undid the resume change.",
            data: resumeResultData(value),
          }),
          save_resume: (value, input, context) =>
            resumeReceipts.result(value, input, context, "edit"),
          edit_resume: (value, input, context) =>
            resumeReceipts.result(value, input, context, "edit"),
          approve_resume: (value, input, context) =>
            resumeReceipts.result(value, input, context, "approve"),
          async rewrite_resume(value, input, { session }) {
            const following = await followResumeWrite(value, input.jobId, session);
            const summary = `Writing this resume again.${following}`;
            if (!value?.levelChangeId) return { summary, data: value };
            const { part } = await session.recordChange({
              target: "app_command",
              targetId: String(input.jobId),
              summary,
              undoCommand: {
                name: "undo_resume_level",
                input: { jobId: input.jobId, changeId: value.levelChangeId },
              },
              entries: [
                {
                  path: ["draft"],
                  kind: "set",
                  index: null,
                  label: "Resume rewrite",
                  before: "Previous saved resume and approval",
                  after: "Writing a replacement resume",
                },
              ],
            });
            return { summary, data: value, parts: [part] };
          },
          async set_resume_level(value, input, { session }) {
            const label = `${value.level[0]!.toUpperCase()}${value.level.slice(1)}`;
            const following = await followResumeWrite(value, input.jobId, session);
            const summary = `Writing this resume at ${label}.${following}`;
            if (!value.levelChangeId) return { summary, data: value };
            const { part } = await session.recordChange({
              target: "app_command",
              targetId: String(input.jobId),
              summary,
              undoCommand: {
                name: "undo_resume_level",
                input: { jobId: input.jobId, changeId: value.levelChangeId },
              },
              entries: [
                {
                  path: ["level"],
                  kind: "set",
                  before: value.previousLevel
                    ? `${value.previousLevel[0]!.toUpperCase()}${value.previousLevel.slice(1)}`
                    : null,
                  after: label,
                  label: "Resume level",
                  index: null,
                },
              ],
            });
            return { summary, data: value, parts: [part] };
          },
        },
      },
    ),
  ];
}
