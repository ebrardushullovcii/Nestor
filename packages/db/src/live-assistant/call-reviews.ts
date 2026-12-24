import {
  LiveCallReviewSchema,
  type LiveCallReview,
  type LivePracticePoint,
} from "@nestor/contracts";
import type { DatabaseSync } from "node:sqlite";

const EMPTY: LiveCallReview = { answers: [], practice: [], again: "" };

/** How the person answered in each finished interview. A new review replaces the old one. */
export function callReviews(db: DatabaseSync) {
  const one = db.prepare(
    "SELECT body,error FROM call_reviews WHERE session_id=?",
  );
  const save = db.prepare(`INSERT INTO call_reviews
    SELECT id,?,? FROM sessions WHERE id=? AND ended_at IS NOT NULL
    ON CONFLICT(session_id) DO UPDATE SET body=excluded.body,error=excluded.error`);
  const earlier = db.prepare(`SELECT s.started_at, s.interview, r.body
    FROM sessions s JOIN call_reviews r ON r.session_id=s.id
    WHERE s.id<>? AND s.started_at<(SELECT started_at FROM sessions WHERE id=?)
    ORDER BY s.started_at DESC, s.id DESC LIMIT 5`);
  return {
    read(sessionId: string) {
      const row = one.get(sessionId);
      if (!row) return undefined;
      return {
        ...reviewOf(row.body),
        error: row.error === null ? null : String(row.error),
      };
    },
    /** Without a review only the error changes, and the earlier review stays. */
    save(sessionId: string, review: LiveCallReview | null, error?: string) {
      const kept = review ?? reviewOf(one.get(sessionId)?.body);
      save.run(JSON.stringify(kept), error ?? null, sessionId);
    },
    /** What the last interviews before this one said to practise, newest first. */
    practiceBefore(sessionId: string) {
      return earlier.all(sessionId, sessionId).map((row) => ({
        date: String(row.started_at),
        interview: String(row.interview ?? "general"),
        practice: reviewOf(row.body).practice as readonly LivePracticePoint[],
      }));
    },
  };
}

function reviewOf(body: unknown): LiveCallReview {
  if (typeof body !== "string") return EMPTY;
  const parsed = LiveCallReviewSchema.safeParse(JSON.parse(body));
  return parsed.success ? parsed.data : EMPTY;
}
