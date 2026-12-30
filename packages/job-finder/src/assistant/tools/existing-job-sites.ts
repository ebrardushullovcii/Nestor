import { type JobSite, type JobSitePage } from "@nestor/contracts";

export async function readAllExistingSites(
  readCommand: (
    name: "list_sites",
    input: { filter: "all"; limit: number; cursor?: string | null },
  ) => Promise<JobSitePage>,
  signal: AbortSignal,
): Promise<JobSite[]> {
  const sites: JobSite[] = [];
  let cursor: string | null = null;
  for (;;) {
    signal.throwIfAborted();
    const page = await readCommand("list_sites", {
      filter: "all",
      limit: 100,
      cursor,
    });
    for (const row of page.rows) {
      sites.push(row);
    }
    if (!page.nextCursor || page.rows.length === 0) break;
    cursor = page.nextCursor;
  }
  return sites;
}
