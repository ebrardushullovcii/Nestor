import type { JobSearchStatus, ResumeCommandOutput } from "@nestor/contracts";
import { JobIdSchema, type ApplicationRow } from "@nestor/contracts";
import { z } from "zod";
import { AssistantToolError, defineTool, json } from "../../turns/tool-kit";
import { plural } from "../job-and-tool-display";
import {
  followApplicationBatch,
  followApplications,
  followResumeWrites,
} from "../../run-progress/run-watch";

/**
 * Work the person started with a button (Search, Apply, a resume level) runs
 * outside this chat. When they ask to hear how it ends, or to act on its
 * result, the chat follows it the way it follows its own work: it continues
 * by itself when the work ends or needs the person. Following never starts,
 * changes or stops anything, and Stop in the chat leaves the work running.
 */
export const followWorkTool = defineTool({
  name: "follow_work",
  group: "workspace",
  description:
    "Follow background search, apply, or resume work started outside this chat so chat continues when it finishes or needs the person. Never starts, changes, or stops work.",
  parameters: json.object({
    search: json.boolean("Follow running search."),
    jobIds: json.array({ type: "integer" }, "Job ids to follow."),
  }),
  input: z.object({
    search: z.boolean().nullable().optional(),
    jobIds: z.array(JobIdSchema).nullable().optional(),
  }),
  label: () => "Following work in progress",
  effect: "read",
  async execute(input, { ports, session }) {
    const jobIds = [...new Set(input.jobIds ?? [])];
    if (!input.search && jobIds.length === 0)
      throw new AssistantToolError(
        "invalid_input",
        "Pass search true, jobIds, or both.",
      );
    const lines: string[] = [];
    const data: Record<string, unknown> = {};
    if (input.search) {
      const status = await ports.readCommand("search_status", {});
      const search = status.search;
      if (search?.state === "running") {
        await session.watchRun(
          { kind: "discovery", id: search.id, jobIds: [] },
          `The search the person started (${plural(search.sourcesTotal, "site")}), which they asked this chat to follow`,
          { follow: true },
        );
        lines.push(
          `Following the running search: ${search.sourcesDone} of ${plural(search.sourcesTotal, "site")} checked, ${plural(search.added, "new job")} so far. This chat continues with its results when it ends.`,
        );
        data.search = { followed: true, ...search };
      } else {
        appendInactiveSearchStatus(lines, data, status, search);
      }
    }
    if (jobIds.length > 0) {
      const rows: ApplicationRow[] = [];
      for (let offset = 0; offset < jobIds.length; offset += 200)
        rows.push(
          ...(await ports.readCommand("applications_for_jobs", {
            jobIds: jobIds.slice(offset, offset + 200),
          })),
        );
      // What Apply itself is carrying: the working lane, as every screen reads it.
      const active = rows.filter((row) => row.status.lane === "working");
      const what =
        "The application the person started, which they asked this chat to follow";
      let followedApplications = 0;
      if (active.length > 0 && active.length <= 2) {
        followedApplications = (
          await followApplications(active, session, what, { follow: true })
        ).length;
      } else if (active.length > 2) {
        followedApplications =
          (
            await followApplicationBatch({
              jobIds: active.map((row) => row.jobId),
              session,
              what: "The Apply work the person started, which they asked this chat to follow",
              follow: true,
            })
          )?.trackedJobCount ?? 0;
      }
      const activeJobs = new Set(active.map((row) => row.jobId));
      const writing: number[] = [];
      const idle: number[] = [];
      const unreadable: number[] = [];
      const nonActiveJobIds = jobIds.filter((id) => !activeJobs.has(id));
      for (let offset = 0; offset < nonActiveJobIds.length; offset += 25) {
        const batch = await Promise.all(
          nonActiveJobIds.slice(offset, offset + 25).map(async (jobId) => {
            try {
              const entry = await ports.readCommand("get_resume", { jobId });
              return { ok: true as const, jobId, entry };
            } catch {
              return { ok: false as const, jobId };
            }
          }),
        );
        groupResumeStates(batch, { writing, idle, unreadable });
      }
      const followedResumes = writing.length
        ? ((
            await followResumeWrites({
              jobIds: writing,
              session,
              what: "Resumes the person started writing, which they asked this chat to follow",
              follow: true,
            })
          )?.trackedJobCount ?? 0)
        : 0;
      appendFollowedJobStatus(lines, data, {
        followedApplications,
        followedResumes,
        idle,
        unreadable,
        rows,
      });
    }
    return { summary: lines.join(" "), data };
  },
});

function appendInactiveSearchStatus(
  lines: string[],
  data: Record<string, unknown>,
  status: JobSearchStatus,
  search: JobSearchStatus["search"],
) {
  lines.push(
    status.parked
      ? `No search is running: ${status.parked.message}`
      : `No search is running${search ? `; the last one is ${search.state}` : ""}, so there is nothing to follow.`,
  );
  data.search = { followed: false, ...(search ?? {}) };
}

function groupResumeStates(
  batch: readonly (
    | { ok: true; jobId: number; entry: ResumeCommandOutput<"get_resume"> }
    | { ok: false; jobId: number }
  )[],
  {
    writing,
    idle,
    unreadable,
  }: {
    writing: number[];
    idle: number[];
    unreadable: number[];
  },
) {
  for (const result of batch) {
    if (!result.ok) {
      unreadable.push(result.jobId);
    } else if (
      result.entry?.resume &&
      (result.entry.resume.state === "queued" ||
        result.entry.resume.state === "writing")
    ) {
      writing.push(result.jobId);
    } else {
      idle.push(result.jobId);
    }
  }
}

function appendFollowedJobStatus(
  lines: string[],
  data: Record<string, unknown>,
  {
    followedApplications,
    followedResumes,
    idle,
    unreadable,
    rows,
  }: {
    followedApplications: number;
    followedResumes: number;
    idle: number[];
    unreadable: number[];
    rows: readonly ApplicationRow[];
  },
) {
  if (followedApplications)
    lines.push(
      `Following ${plural(followedApplications, "application")} until ${followedApplications === 1 ? "it is" : "they are"} sent, ${followedApplications === 1 ? "fails" : "fail"} or ${followedApplications === 1 ? "needs" : "need"} the person.`,
    );
  if (followedResumes)
    lines.push(
      `Following ${plural(followedResumes, "resume")} being written until ${followedResumes === 1 ? "it is" : "they are"} ready.`,
    );
  if (idle.length)
    lines.push(
      `Nothing is running for ${plural(idle.length, "job")}; read get_application or get_resume for where ${idle.length === 1 ? "it stands" : "they stand"}.`,
    );
  if (unreadable.length)
    lines.push(
      `Could not read resume status for ${plural(unreadable.length, "job")}; read get_resume to check ${unreadable.length === 1 ? "it" : "them"}.`,
    );
  data.jobs = {
    followedApplications,
    followedResumes,
    notRunning: idle,
    ...(unreadable.length > 0 ? { unreadable } : {}),
    states: rows.map(({ jobId, state }) => ({ jobId, state })),
  };
}
