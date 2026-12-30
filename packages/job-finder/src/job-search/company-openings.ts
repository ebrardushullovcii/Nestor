import { employerOpeningsFeed } from "@nestor/browser-agent";
import type { JobDetail } from "@nestor/contracts";

export function postingUrl(value: string | null | undefined) {
  const url = value && URL.parse(value);
  if (
    !url ||
    !["https:", "http:"].includes(url.protocol) ||
    url.username ||
    url.password
  )
    return null;
  return url.href;
}

function employerBoard(job: JobDetail) {
  const links = [
    job.url,
    job.applyUrl,
    job.facts.applyLinkFollowedUrl,
    ...job.sightings.flatMap((row) => [row.url, row.applyUrl]),
  ];
  for (const link of links) {
    const url = postingUrl(link);
    const board = url && employerOpeningsFeed(url);
    if (board) return board;
  }
  return null;
}

async function readBoard(
  board: NonNullable<ReturnType<typeof employerBoard>>,
  signal: AbortSignal,
) {
  const response = await fetch(board.endpoint, {
    credentials: "omit",
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
  });
  if (!response.ok) throw new Error("The employer board could not be reached.");
  const { openings, partial } = board.parse(await response.json());
  const roles = openings.map((row) => ({
    title: row.title,
    location: row.locationHint ?? "",
    pay: row.salaryText,
    url: postingUrl(row.url),
    postedAt: row.postedAt,
  }));
  return { roles, partial, source: board.provider + " · public listings" };
}

/** Read only the public board associated with a known posting. No browser session or profile. */
export function publicCompanyOpenings(job: JobDetail) {
  const board = employerBoard(job);
  return board
    ? {
        provider: board.provider,
        read: (signal: AbortSignal) => readBoard(board, signal),
      }
    : null;
}
