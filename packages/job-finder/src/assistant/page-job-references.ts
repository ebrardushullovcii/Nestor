import { JobPostingSchema } from "@nestor/contracts";
import type { AssistantToolContext } from "./tool-contracts";

const PAGE_JOB_ITEM_ID = /^page_job_/u;

/**
 * A job read off a page (identified within its collected set) handed to
 * a tool that works on saved jobs is the person's own pick of that job. It is
 * saved (merged with the saved job when it is the same one) and its saved id
 * used, instead of the step failing as an unknown job until the model finds
 * save_page_jobs on its own.
 */
export async function resolvePageJobReferences(
  toolName: string,
  record: Record<string, unknown>,
  context: AssistantToolContext,
): Promise<void> {
  if (toolName === "save_page_jobs" || toolName === "collect_page_jobs") {
    return;
  }
  const isPageItem = (value: unknown): value is string =>
    typeof value === "string" && PAGE_JOB_ITEM_ID.test(value);
  const jobIds: unknown[] = Array.isArray(record.jobIds) ? record.jobIds : [];
  if (!isPageItem(record.jobId) && !jobIds.some(isPageItem)) return;
  const pageSets = (await context.session.listResultSets()).filter(
    (set) => set.kind === "page_jobs",
  );
  const savedIdByItem = new Map<string, string>();
  const resolve = async (itemId: string): Promise<string> => {
    const known = savedIdByItem.get(itemId);
    if (known) return known;
    const matches = pageSets.filter((set) => set.itemIds.includes(itemId));
    // Older conversations may contain duplicate positional ids. Never guess
    // which collection an ambiguous reference meant.
    if (matches.length !== 1) return itemId;
    const set = matches[0]!;
    const posting = JobPostingSchema.safeParse(
      set.pageItems[set.itemIds.indexOf(itemId)],
    );
    if (!posting.success) return itemId;
    context.session.assertCurrent();
    const saved = await context.ports.savePageJobs({
      postings: [posting.data],
      pageUrl: set.pageUrl ?? "about:blank",
    });
    const savedId = saved.ids[0]?.toString();
    if (!savedId) return itemId;
    // Only ids saved from a verified collected posting become grant targets.
    await context.session.createResultSet({
      kind: "jobs",
      label: "Saved from the page",
      itemIds: [savedId],
      source: "page_collection",
    });
    savedIdByItem.set(itemId, savedId);
    return savedId;
  };
  if (isPageItem(record.jobId)) record.jobId = await resolve(record.jobId);
  if (jobIds.some(isPageItem)) {
    record.jobIds = await Promise.all(
      jobIds.map((value) => (isPageItem(value) ? resolve(value) : value)),
    );
  }
  if (savedIdByItem.size > 0) context.ports.publishWorkspaceUpdate();
}
