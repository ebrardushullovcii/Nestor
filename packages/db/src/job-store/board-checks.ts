import type { JobStore } from "./job-store";

interface BoardSighting {
  jobId: number;
  boardUrl: string;
  listingUrl: string;
  formUrl: string | null;
  signedIn: number;
  lane: "auto" | "browser" | "http";
}

function site(url: string | null) {
  if (!url || !URL.canParse(url)) return null;
  const parsed = new URL(url);
  if (
    !["https:", "http:"].includes(parsed.protocol) ||
    parsed.username ||
    parsed.password
  )
    return null;
  return parsed.hostname.replace(/^www\./u, "");
}

/**
 * A public search page can have a private application history. Use evidence
 * of an on-site application as well as the saved account state. An external
 * form by itself doesn't make an employer's ATS a signed-in job board.
 */
export function boardCheckTargets({ sql }: JobStore) {
  const rows = sql(`
    SELECT DISTINCT t.job_id AS jobId, s.url AS boardUrl, x.url AS listingUrl, s.lane,
           json_extract(d.review_json, '$.pageUrl') AS formUrl,
           (s.sign_in_state='signed_in' OR COALESCE(
             json_extract(s.site_profile_json, '$.report.account') IN ('created','signed_in'),0
           )) AS signedIn
      FROM tracker t
      JOIN job_sightings x ON x.job_id=t.job_id
      JOIN job_sites s ON s.id=x.source_id
        OR (CAST(CAST(x.source_id AS INTEGER) AS TEXT)<>x.source_id
            AND s.label=x.source_label)
      LEFT JOIN applications a ON t.job_id=a.job_id AND a.state='submitted'
      LEFT JOIN application_details d ON d.application_id=a.id AND d.attempt=a.attempt
     WHERE s.enabled=1 AND t.status NOT IN ('applying','not_sent')
     ORDER BY t.job_id, x.url
  `).all() as unknown as BoardSighting[];

  const boards = new Map<
    string,
    {
      url: string;
      listings: Map<number, string>;
      native: Set<number>;
      signedIn: boolean;
    }
  >();
  for (const row of rows) {
    const host = site(row.boardUrl);
    // HTTP describes how public listings were searched. A separately
    // established account can still have signed-in application history.
    if (!host || (row.lane === "http" && !row.signedIn)) continue;
    const board = boards.get(host) ?? {
      url: row.boardUrl,
      listings: new Map<number, string>(),
      native: new Set<number>(),
      signedIn: false,
    };
    board.signedIn ||= Boolean(row.signedIn);
    if (site(row.formUrl) === host) board.native.add(row.jobId);
    board.listings.set(row.jobId, row.listingUrl);
    boards.set(host, board);
  }
  return [...boards.values()]
    .filter((board) => board.signedIn || board.native.size)
    .sort((a, b) => b.native.size - a.native.size)
    .map(({ url, listings }) => ({ url, listings }));
}
