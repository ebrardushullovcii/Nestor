import { assistantToolParameters } from "../actions/command-tools";
import { probeJobSourcesTool } from "./job-sources/job-source-probe";
import { batchManageJobSourcesTool } from "./job-sources/manage-job-sources-tool";
import { NonEmptyStringSchema, type JobDetail } from "@nestor/contracts";
import { z } from "zod";
import { defineTool, json } from "../turns/tool-kit";
import { plural } from "./job-and-tool-display";

const Id = NonEmptyStringSchema.max(200);

const LocationsInput = z
  .object({
    jobIds: z
      .array(z.number().int().positive())
      .optional()
      .describe(
        "Saved job IDs. Omit to read jobs attached to or selected on this message in order.",
      ),
  })
  .strict();

const readJobLocationsTool = defineTool({
  name: "read_job_locations",
  group: "jobs",
  description:
    "Compare saved openings together. Returns each board location, work modes, employer location quote and source URL, the latest saved fit limit and a readPosting pointer for read_result. Omit jobIds for jobs attached to or selected on this message. Saved records can be old. Read the full listing and check current employer evidence before making a claim about hiring eligibility.",
  parameters: assistantToolParameters(LocationsInput),
  input: LocationsInput,
  label: () => "Reading job locations",
  effect: "read",
  async execute({ jobIds }, { ports, session }) {
    session.assertCurrent();
    const parsePositiveId = (raw: string): number[] => {
      const id = Number(raw);
      return Number.isSafeInteger(id) && id > 0 ? [id] : [];
    };
    let resolvedIds = jobIds;
    if (resolvedIds === undefined) {
      const mentioned = (session.context?.mentions ?? []).flatMap((ref) =>
        ref.kind === "job" ? parsePositiveId(ref.id) : [],
      );
      if (mentioned.length > 0) {
        resolvedIds = mentioned;
      } else {
        const list = session.context?.list;
        const selected =
          list &&
          (list.listKind === "jobs" ||
            list.listKind === "shortlist" ||
            list.listKind === "applications")
            ? list.selectedIds.flatMap(parsePositiveId)
            : [];
        if (selected.length > 0) {
          resolvedIds = selected;
        } else {
          const focus = session.context?.focus;
          resolvedIds =
            focus && (focus.kind === "job" || focus.kind === "application")
              ? parsePositiveId(focus.id)
              : [];
        }
      }
    }
    const ids = new Set(resolvedIds);
    const records: JobDetail[] = [];
    const missing: number[] = [];
    for (const id of ids) {
      session.assertCurrent();
      const job = await ports.readCommand("get_job", { id });
      if (job) records.push(job);
      else missing.push(id);
    }
    session.assertCurrent();
    const source = records.length
      ? session.handles.put(
          "Full saved postings for location comparison",
          records,
        )
      : null;
    const jobs = records.map((job, cursor) => ({
      id: job.id,
      title: job.title,
      company: job.company,
      url: job.url,
      seenAt: job.seenAt,
      location: job.location,
      workModes: job.workModes,
      listingLocation: job.facts.listingLocation,
      employerPosting: job.facts.employerPosting,
      employerPageLocation: job.facts.employerPageLocation,
      postingUrl: job.facts.applyLinkFollowedUrl ?? job.applyUrl,
      fullListingRead: job.facts.fullListingRead,
      savedLimit: job.fit?.limit,
      fitStale: job.fitStale,
      readPosting: { handle: source?.handle, cursor, limit: 1 },
    }));
    return {
      summary: ids.size
        ? `Read location evidence for ${plural(jobs.length, "saved job")}.${missing.length ? " Some jobs are no longer available." : ""}`
        : "No job IDs supplied. Pass jobIds or attach jobs to the message.",
      data: { jobs, missing },
    };
  },
});

const checkSourceTool = defineTool({
  name: "check_source",
  group: "jobs",
  description:
    "Runs a source check (the agent learns how to read the site) for one source by id. Optional: sources are searched without one.",
  parameters: json.object({ sourceId: json.string() }, ["sourceId"]),
  input: z.object({ sourceId: Id }),
  label: () => "Checking a job source",
  effect: "external",
  async execute(input, { ports, session }) {
    session.assertCurrent();
    await ports.checkSource(input.sourceId, { signal: session.signal });
    return {
      summary: "The source check finished; get_site shows its result.",
    };
  },
});

export const jobsTools = [
  readJobLocationsTool,
  checkSourceTool,
  probeJobSourcesTool,
  batchManageJobSourcesTool,
];
