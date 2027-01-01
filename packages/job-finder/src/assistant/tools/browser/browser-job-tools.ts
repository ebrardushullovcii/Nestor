import { JobPostingSchema, type JobPosting } from "@nestor/contracts";
import { z } from "zod";
import { AssistantToolError, defineTool, json } from "../../turns/tool-kit";
import { JOB_ROUTE, SHORTLIST_ROUTE, plural } from "../job-and-tool-display";
import { Id, leaseFor, readPageTextWithLinks } from "./browser-page-access";

/** Where a saved job is, as the app's screens name it. */
const PAGE_JOB_STAGE = {
  found: "in Find jobs",
  hidden: "hidden",
  shortlisted: "in Shortlisted",
  resume: "approved",
  applied: "in Applications",
} as const;

function postingKey(posting: JobPosting): string {
  return `${posting.company}|${posting.title}|${posting.canonicalUrl}`.toLowerCase();
}

export const collectPageJobsTool = defineTool({
  name: "collect_page_jobs",
  group: "browser",
  description:
    "Reads the job postings on the current page into a result set (nothing is saved or applied). To cover more pages, move to the next page and call again with appendTo; say how far the collection got. Use save_page_jobs for the ones the person wants kept.",
  parameters: json.object({
    appendTo: json.string("Result set to extend."),
    single: json.boolean("The page shows one job in full."),
  }),
  input: z.object({
    appendTo: Id.optional(),
    single: z.boolean().default(false),
  }),
  label: () => "Collecting the jobs on this page",
  effect: "read",
  async execute(input, context) {
    const lease = await leaseFor(context);
    const pageUrl = lease.currentUrl();
    const pageText = await readPageTextWithLinks(lease);
    const postings = await context.service.extractJobsFromPageText({
      pageText,
      pageUrl,
      pageType: input.single ? "job_detail" : "search_results",
      maxJobs: input.single ? 1 : 50,
      signal: context.session.signal,
    });
    const existing = input.appendTo
      ? await context.session.getResultSet(input.appendTo)
      : null;
    if (input.appendTo && (!existing || existing.kind !== "page_jobs")) {
      throw new AssistantToolError(
        "not_found",
        "No collected set with that id.",
      );
    }
    const previous = (existing?.pageItems ?? [])
      .map((item) => JobPostingSchema.safeParse(item))
      .flatMap((parsed) => (parsed.success ? [parsed.data] : []));
    const seen = new Set(previous.map(postingKey));
    const added = postings.filter((posting) => {
      const key = postingKey(posting);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    const all = [...previous, ...added];
    const collectionId =
      existing?.id ?? context.session.createId("page_collection");
    const itemIds = all.map(
      (_posting, index) =>
        existing?.itemIds[index] ?? `page_job_${collectionId}_${index + 1}`,
    );
    const coverage =
      `${existing?.coverage ? `${existing.coverage}; ` : ""}${pageUrl} (${added.length} new)`.slice(
        -600,
      );
    let resultSetId: string;
    if (existing) {
      await context.session.saveResultSet({
        ...existing,
        itemIds,
        pageItems: all,
        coverage,
      });
      resultSetId = existing.id;
    } else {
      const created = await context.session.createResultSet({
        kind: "page_jobs",
        label: `Jobs on ${new URL(pageUrl).host}`,
        itemIds,
        source: "page_collection",
        coverage,
        pageItems: all,
        pageUrl,
      });
      resultSetId = created.id;
    }
    return {
      summary: `Collected ${plural(added.length, "new job")} from this page; ${all.length} in result set ${resultSetId}.`,
      data: {
        resultSetId,
        jobs: all.slice(0, 50).map((posting, index) => ({
          id: itemIds[index],
          position: index + 1,
          title: posting.title,
          company: posting.company,
          location: posting.location,
          workMode: posting.workMode,
          salary: posting.salaryText,
          // As the page shows it ("3mo", "Posted Dec 9"): an old opening is
          // not evidence that a board is hiring now.
          posted: posting.postedAt ?? posting.postedAtText ?? null,
          url: posting.applicationUrl ?? posting.canonicalUrl,
          summary: posting.summary?.slice(0, 300) ?? null,
        })),
        coverage,
      },
    };
  },
});

export const savePageJobsTool = defineTool({
  name: "save_page_jobs",
  group: "browser",
  description:
    "Saves collected jobs the person picked (positions in the collected result set) into Find jobs, merging with jobs already saved, which keep their stage. Returns their job ids, in the order picked, for shortlisting or applying.",
  parameters: json.object(
    {
      resultSetId: json.string(),
      positions: json.array(json.number(), "1-based; omit for all."),
    },
    ["resultSetId"],
  ),
  input: z.object({
    resultSetId: Id,
    positions: z.array(z.number().int().min(1)).max(100).optional(),
  }),
  label: () => "Saving the jobs you picked",
  effect: "local_write",
  async execute(input, context) {
    const resultSet = await context.session.getResultSet(input.resultSetId);
    if (!resultSet || resultSet.kind !== "page_jobs") {
      throw new AssistantToolError(
        "not_found",
        "No collected set with that id.",
      );
    }
    const postings = resultSet.pageItems
      .map((item) => JobPostingSchema.safeParse(item))
      .map((parsed) => (parsed.success ? parsed.data : null));
    const picked = (
      input.positions ?? postings.map((_entry, index) => index + 1)
    )
      .map((position) => postings[position - 1])
      .filter((posting): posting is JobPosting => Boolean(posting));
    if (picked.length === 0) {
      throw new AssistantToolError(
        "invalid_input",
        "Those positions are not in the set.",
      );
    }
    context.session.assertCurrent();
    const saved = await context.ports.savePageJobs({
      postings: picked,
      pageUrl: resultSet.pageUrl ?? "about:blank",
    });
    context.ports.publishWorkspaceUpdate();
    // In the order they were picked; a posting seen twice is one job.
    const ids = [...new Set(saved.ids)];
    const jobs = (
      await Promise.all(
        ids.map((id) => context.ports.readCommand("get_job", { id })),
      )
    ).filter((job) => job !== null);
    const savedSet = await context.session.createResultSet({
      kind: "jobs",
      label: "Saved from the page",
      itemIds: ids.map(String),
      source: "page_collection",
    });
    const already = jobs.filter((job) => saved.merged.includes(job.id));
    return {
      summary: [
        `Saved ${plural(saved.added.length, "new job")} (result set ${savedSet.id}).`,
        already.length > 0
          ? `Already saved and left as they were: ${already
              .map(
                (job) =>
                  `${job.title} at ${job.company} (${PAGE_JOB_STAGE[job.stage]})`,
              )
              .join("; ")}.`
          : "",
      ]
        .filter(Boolean)
        .join(" "),
      data: { jobIds: ids, resultSetId: savedSet.id },
      parts: jobs.length
        ? [
            {
              type: "records",
              kind: "jobs",
              title: "Saved from the page",
              resultSetId: savedSet.id,
              totalCount: jobs.length,
              rows: jobs.slice(0, 25).map((job) => ({
                id: String(job.id),
                title: job.title.slice(0, 300),
                subtitle: `${job.company} · ${job.location}`.slice(0, 300),
                status: PAGE_JOB_STAGE[job.stage],
                route:
                  job.stage === "found" || job.stage === "hidden"
                    ? JOB_ROUTE(String(job.id))
                    : SHORTLIST_ROUTE(String(job.id)),
              })),
            },
          ]
        : [],
    };
  },
});
