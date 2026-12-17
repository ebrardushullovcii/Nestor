import type { JobStore } from "./job-store";

export type BoardSignInState = "unknown" | "not_required" | "required" | "signed_in";

export interface BoardCheckTarget {
  host: string;
  url: string;
  listings: Map<number, string>;
  signInState: BoardSignInState;
  lastVerifiedAt: number | null;
  profileSignedInAt: number | null;
  latestNativeSubmittedAt: number | null;
}

interface BoardSighting {
  jobId: number;
  boardUrl: string;
  listingUrl: string;
  formUrl: string | null;
  signedIn: number;
  signInState: BoardSignInState;
  lastVerifiedAt: string | null;
  profileAccount: string | null;
  profileReportedAt: string | null;
  submittedAt: number | null;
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
  return parsed.hostname.replace(/^www\./u, "").toLowerCase();
}

function parseTimestamp(value: string | null | undefined): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function maxTimestamp(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return Math.max(a, b);
}

function mergeSignInState(
  current: BoardSignInState,
  next: BoardSignInState,
): BoardSignInState {
  if (current === "signed_in" || next === "signed_in") return "signed_in";
  if (current === "required" || next === "required") return "required";
  if (current === "not_required" || next === "not_required")
    return "not_required";
  return "unknown";
}

/**
 * A public search page can have a private application history. Use evidence
 * of an on-site application as well as the saved account state. An external
 * form by itself doesn't make an employer's ATS a signed-in job board.
 */
export function boardCheckTargets({ sql }: JobStore): BoardCheckTarget[] {
  const rows = sql(`
    SELECT DISTINCT t.job_id AS jobId, s.url AS boardUrl, x.url AS listingUrl, s.lane,
           s.sign_in_state AS signInState,
           s.last_verified_at AS lastVerifiedAt,
           json_extract(s.site_profile_json, '$.report.account') AS profileAccount,
           json_extract(s.site_profile_json, '$.reportedAt') AS profileReportedAt,
           a.submitted_at AS submittedAt,
           json_extract(d.review_json, '$.pageUrl') AS formUrl,
           (s.sign_in_state='signed_in' OR (
             s.sign_in_state<>'required' AND COALESCE(
               json_extract(s.site_profile_json, '$.report.account') IN ('created','signed_in'),0
             )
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
      host: string;
      url: string;
      listings: Map<number, string>;
      native: Set<number>;
      signedIn: boolean;
      signInState: BoardSignInState;
      lastVerifiedAt: number | null;
      profileSignedInAt: number | null;
      latestNativeSubmittedAt: number | null;
    }
  >();
  for (const row of rows) {
    const host = site(row.boardUrl);
    // HTTP describes how public listings were searched. A separately
    // established account can still have signed-in application history.
    if (!host || (row.lane === "http" && !row.signedIn)) continue;
    const board = boards.get(host) ?? {
      host,
      url: row.boardUrl,
      listings: new Map<number, string>(),
      native: new Set<number>(),
      signedIn: false,
      signInState: row.signInState,
      lastVerifiedAt: null,
      profileSignedInAt: null,
      latestNativeSubmittedAt: null,
    };
    board.signedIn ||= Boolean(row.signedIn);
    board.signInState = mergeSignInState(board.signInState, row.signInState);
    board.lastVerifiedAt = maxTimestamp(
      board.lastVerifiedAt,
      parseTimestamp(row.lastVerifiedAt),
    );
    if (
      row.signInState !== "required" &&
      (row.profileAccount === "created" || row.profileAccount === "signed_in")
    ) {
      board.profileSignedInAt = maxTimestamp(
        board.profileSignedInAt,
        parseTimestamp(row.profileReportedAt),
      );
    }
    if (site(row.formUrl) === host) {
      board.native.add(row.jobId);
      if (typeof row.submittedAt === "number" && Number.isFinite(row.submittedAt)) {
        board.latestNativeSubmittedAt = maxTimestamp(
          board.latestNativeSubmittedAt,
          row.submittedAt,
        );
      }
    }
    board.listings.set(row.jobId, row.listingUrl);
    boards.set(host, board);
  }
  return [...boards.values()]
    .filter((board) => board.signedIn || board.native.size)
    .sort((a, b) => b.native.size - a.native.size)
    .map(
      ({
        host,
        url,
        listings,
        signInState,
        lastVerifiedAt,
        profileSignedInAt,
        latestNativeSubmittedAt,
      }) => ({
        host,
        url,
        listings,
        signInState,
        lastVerifiedAt,
        profileSignedInAt,
        latestNativeSubmittedAt,
      }),
    );
}
