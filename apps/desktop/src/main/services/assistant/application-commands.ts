import {
  APPLICATION_COMMANDS,
  ApplyJobsInputSchema,
  ApplicationTargetSchema,
  DEFAULT_APPLICATION_APPLY_MODE,
  type ApplicationCommandOutputs,
  type ApplicationAutomationMode,
  type ApplyJobsResult,
} from "@nestor/contracts";
import {
  assistantCommandTools,
  decideUnderGrants,
  followApplications,
  AssistantToolError,
  type AssistantToolContext,
} from "@nestor/job-finder";
import { runApplicationCommand } from "../application-commands";
import { getApplicationStore } from "../job-finder/application-store";
import { startJobFinderRuntime } from "../job-finder/runtime";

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
      get_application_details: (value) => ({
        summary: value
          ? `${value.application.title}: ${value.application.state}.`
          : "That application no longer exists.",
        data: value,
      }),
    },
  }).map((tool) => {
    if (tool.name === "apply_to_jobs")
      return {
        ...tool,
        async execute(input: unknown, { session }: AssistantToolContext) {
          const { selection } = ApplyJobsInputSchema.parse(input);
          // A filter expanded into ids is still a bulk choice: it must not
          // bring back a job Apply left unsent as already applied.
          const bulk = !("ids" in selection);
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
          for (const [mode, jobIds] of groups) {
            for (let offset = 0; offset < jobIds.length; offset += 5000) {
              session.assertCurrent();
              const next = await runApplicationCommand(
                "apply_to_jobs",
                {
                  selection: { ids: jobIds.slice(offset, offset + 5000) },
                  ...(bulk ? { bulk: true } : {}),
                },
                { conversationId: session.conversationId, mode },
              );
              result.queued += next.queued;
              result.unchanged += next.unchanged;
              result.notReady += next.notReady;
            }
          }
          // Jobs the person named are followed in this chat: a step only
          // they can take, and the site's receipt, come back here as they
          // happen. A filter-wide batch is read with list_application_work.
          const followed: number[] = [];
          if (!bulk && result.queued > 0) {
            const picked = [...groups.values()].flat();
            for (let offset = 0; offset < picked.length; offset += 200) {
              const rows = await runApplicationCommand(
                "applications_for_jobs",
                { jobIds: picked.slice(offset, offset + 200) },
              );
              followed.push(
                ...(await followApplications(
                  rows,
                  session,
                  "The application the person asked for",
                )),
              );
            }
          }
          return {
            summary: `Queued ${result.queued} applications; ${result.unchanged} already queued, prepared or sent; ${result.notReady} not ready to apply yet (still writing, failed, or Aggressive drafts awaiting your approval).${refused.length ? ` ${refused.length} outside the recorded instruction were left out.` : ""} Apply runs in the background.${followed.length ? " This chat continues when each one is sent, fails or needs the person, so there is nothing to check until then." : ""}`,
            data: { ...result, refused: refused.length, followed },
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
          return {
            summary: sent
              ? "The site confirmed the application was sent."
              : details?.application.state === "submitted"
                ? "The site already confirmed this application. It was not sent again."
                : details?.application.state === "uncertain"
                  ? "Sending was not confirmed. Check the application details before doing anything else."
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
