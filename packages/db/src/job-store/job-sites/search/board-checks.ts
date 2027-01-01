import type { Statements } from "../../shared/statements";
import type { JobStore } from "../../shared/store";

type BoardSignInState = "unknown" | "not_required" | "required" | "signed_in";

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

interface BoardCheckTargetsCache {
  revision: string;
  targets: readonly BoardCheckTarget[];
}

const boardCheckTargetsCaches = new WeakMap<
  Statements,
  BoardCheckTargetsCache
>();
const boardCheckTargetsEpochs = new WeakMap<Statements, number>();
let nextBoardCheckTargetsEpoch = 1;

export function releaseBoardCheckTargetsCache(sql: Statements): void {
  boardCheckTargetsCaches.delete(sql);
}

function boardCheckTargetsRevision(store: JobStore): string {
  const { sql, db } = store;
  if (
    !sql(
      "SELECT 1 FROM sqlite_temp_master WHERE type='trigger' AND name='board_check_targets_details_update'",
    ).get()
  ) {
    const inTracked = (col: string) =>
      `EXISTS(SELECT 1 FROM main.tracker t WHERE t.job_id = ${col} AND t.status NOT IN ('applying', 'not_sent'))`;
    db.exec(`
      CREATE TEMP TABLE IF NOT EXISTS board_check_targets_revision (revision INTEGER NOT NULL);
      DELETE FROM temp.board_check_targets_revision;
      INSERT INTO temp.board_check_targets_revision VALUES (total_changes() + 1);

      DROP TRIGGER IF EXISTS temp.board_check_targets_tracker_insert;
      DROP TRIGGER IF EXISTS temp.board_check_targets_tracker_delete;
      DROP TRIGGER IF EXISTS temp.board_check_targets_tracker_update;
      CREATE TEMP TRIGGER board_check_targets_tracker_insert AFTER INSERT ON main.tracker
        WHEN NEW.status NOT IN ('applying', 'not_sent')
        BEGIN UPDATE board_check_targets_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER board_check_targets_tracker_delete AFTER DELETE ON main.tracker
        WHEN OLD.status NOT IN ('applying', 'not_sent')
        BEGIN UPDATE board_check_targets_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER board_check_targets_tracker_update
        AFTER UPDATE OF job_id, status, rowid, _rowid_, oid ON main.tracker
        WHEN (OLD.job_id IS NOT NEW.job_id OR OLD.status IS NOT NEW.status)
          AND (OLD.status NOT IN ('applying', 'not_sent') OR NEW.status NOT IN ('applying', 'not_sent'))
        BEGIN UPDATE board_check_targets_revision SET revision = total_changes() + 1; END;

      DROP TRIGGER IF EXISTS temp.board_check_targets_jobs_delete;
      CREATE TEMP TRIGGER board_check_targets_jobs_delete BEFORE DELETE ON main.jobs
        WHEN ${inTracked("OLD.id")}
        BEGIN UPDATE board_check_targets_revision SET revision = total_changes() + 1; END;

      DROP TRIGGER IF EXISTS temp.board_check_targets_sightings_insert;
      DROP TRIGGER IF EXISTS temp.board_check_targets_sightings_delete;
      DROP TRIGGER IF EXISTS temp.board_check_targets_sightings_update;
      CREATE TEMP TRIGGER board_check_targets_sightings_insert AFTER INSERT ON main.job_sightings
        WHEN ${inTracked("NEW.job_id")}
        BEGIN UPDATE board_check_targets_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER board_check_targets_sightings_delete AFTER DELETE ON main.job_sightings
        WHEN ${inTracked("OLD.job_id")}
        BEGIN UPDATE board_check_targets_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER board_check_targets_sightings_update
        AFTER UPDATE OF job_id, url, source_id, source_label ON main.job_sightings
        WHEN (OLD.job_id IS NOT NEW.job_id OR OLD.url IS NOT NEW.url
          OR OLD.source_id IS NOT NEW.source_id OR OLD.source_label IS NOT NEW.source_label)
          AND (${inTracked("OLD.job_id")} OR ${inTracked("NEW.job_id")})
        BEGIN UPDATE board_check_targets_revision SET revision = total_changes() + 1; END;

      DROP TRIGGER IF EXISTS temp.board_check_targets_sites_insert;
      DROP TRIGGER IF EXISTS temp.board_check_targets_sites_delete;
      DROP TRIGGER IF EXISTS temp.board_check_targets_sites_update;
      CREATE TEMP TRIGGER board_check_targets_sites_insert AFTER INSERT ON main.job_sites
        BEGIN UPDATE board_check_targets_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER board_check_targets_sites_delete AFTER DELETE ON main.job_sites
        BEGIN UPDATE board_check_targets_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER board_check_targets_sites_update
        AFTER UPDATE OF id, label, url, enabled, lane, sign_in_state, last_verified_at, site_profile_json, rowid, _rowid_, oid ON main.job_sites
        WHEN OLD.id IS NOT NEW.id
          OR OLD.label IS NOT NEW.label
          OR OLD.url IS NOT NEW.url
          OR OLD.enabled IS NOT NEW.enabled
          OR OLD.lane IS NOT NEW.lane
          OR OLD.sign_in_state IS NOT NEW.sign_in_state
          OR OLD.last_verified_at IS NOT NEW.last_verified_at
          OR OLD.site_profile_json IS NOT NEW.site_profile_json
        BEGIN UPDATE board_check_targets_revision SET revision = total_changes() + 1; END;

      DROP TRIGGER IF EXISTS temp.board_check_targets_apps_insert;
      DROP TRIGGER IF EXISTS temp.board_check_targets_apps_delete;
      DROP TRIGGER IF EXISTS temp.board_check_targets_apps_update;
      CREATE TEMP TRIGGER board_check_targets_apps_insert AFTER INSERT ON main.applications
        WHEN NEW.state = 'submitted'
        BEGIN UPDATE board_check_targets_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER board_check_targets_apps_delete AFTER DELETE ON main.applications
        WHEN OLD.state = 'submitted'
        BEGIN UPDATE board_check_targets_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER board_check_targets_apps_update
        AFTER UPDATE OF id, job_id, state, attempt, submitted_at, rowid, _rowid_, oid ON main.applications
        WHEN OLD.state = 'submitted' OR NEW.state = 'submitted'
        BEGIN UPDATE board_check_targets_revision SET revision = total_changes() + 1; END;

      DROP TRIGGER IF EXISTS temp.board_check_targets_details_insert;
      DROP TRIGGER IF EXISTS temp.board_check_targets_details_delete;
      DROP TRIGGER IF EXISTS temp.board_check_targets_details_update;
      CREATE TEMP TRIGGER board_check_targets_details_insert AFTER INSERT ON main.application_details
        WHEN NEW.review_json IS NOT NULL
        BEGIN UPDATE board_check_targets_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER board_check_targets_details_delete AFTER DELETE ON main.application_details
        WHEN OLD.review_json IS NOT NULL
        BEGIN UPDATE board_check_targets_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER board_check_targets_details_update
        AFTER UPDATE OF application_id, attempt, review_json, rowid, _rowid_, oid ON main.application_details
        WHEN OLD.application_id IS NOT NEW.application_id
          OR OLD.attempt IS NOT NEW.attempt
          OR OLD.review_json IS NOT NEW.review_json
        BEGIN UPDATE board_check_targets_revision SET revision = total_changes() + 1; END;
    `);
    boardCheckTargetsEpochs.set(sql, nextBoardCheckTargetsEpoch++);
  }
  const row = sql(
    "SELECT r.revision || ':' || data_version AS version FROM temp.board_check_targets_revision r, pragma_data_version",
  ).get() as { version: string };
  const epoch = boardCheckTargetsEpochs.get(sql) ?? 0;
  return `${epoch}:${row.version}`;
}

function cloneBoardCheckTargets(
  targets: readonly BoardCheckTarget[],
): BoardCheckTarget[] {
  return targets.map((target) => ({
    ...target,
    listings: new Map(target.listings),
  }));
}

/**
 * A public search page can have a private application history. Use evidence
 * of an on-site application as well as the saved account state. An external
 * form by itself doesn't make an employer's ATS a signed-in job board.
 */
export function boardCheckTargets(store: JobStore): BoardCheckTarget[] {
  const { sql } = store;
  const revision = boardCheckTargetsRevision(store);
  const existing = boardCheckTargetsCaches.get(sql);
  if (existing && existing.revision === revision) {
    return cloneBoardCheckTargets(existing.targets);
  }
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
      if (
        typeof row.submittedAt === "number" &&
        Number.isFinite(row.submittedAt)
      ) {
        board.latestNativeSubmittedAt = maxTimestamp(
          board.latestNativeSubmittedAt,
          row.submittedAt,
        );
      }
    }
    board.listings.set(row.jobId, row.listingUrl);
    boards.set(host, board);
  }
  const targets = [...boards.values()]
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
  boardCheckTargetsCaches.set(sql, { revision, targets });
  return cloneBoardCheckTargets(targets);
}
