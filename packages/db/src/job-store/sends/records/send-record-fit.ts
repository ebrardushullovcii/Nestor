import { isDeepStrictEqual } from "node:util";
import type { Statements } from "../../shared/statements";
import { type StoredFit, text, parseObject } from "./send-record-data";

function readFit(raw: string | null): StoredFit | null {
  const value = parseObject(raw);
  if (!value || typeof value.score !== "number") return null;
  const scoredAt = Date.parse(text(value.scoredAt) ?? "");
  if (!Number.isFinite(scoredAt)) return null;
  const summary = text(value.summary);
  return {
    raw: value,
    score: value.score,
    // As the job row keeps it: only beside its own summary.
    short: summary ? text(value.short) : null,
    summary,
    scoredAt,
    scorerVersion:
      typeof value.scorerVersion === "number" &&
      Number.isSafeInteger(value.scorerVersion)
        ? value.scorerVersion
        : null,
  };
}

/**
 * The fit judgment in effect at `at`. The saved judgment when it was made by
 * then; otherwise the one a recorded re-score replaced, found by following
 * each re-score back from the saved judgment. A break in that chain (a
 * re-score from before they were recorded) means it is not known.
 */
export function fitAsOf(
  sql: Statements,
  jobId: number,
  currentJson: string | null,
  at: number,
): StoredFit | null {
  let fit = readFit(currentJson);
  if (!fit || fit.scoredAt <= at) return fit;
  const history = (
    sql(
      "SELECT before_json, after_json FROM job_fit_history WHERE job_id = ? ORDER BY id DESC",
    ).all(jobId) as { before_json: string; after_json: string }[]
  ).map((row) => ({
    before: row.before_json,
    after: parseObject(row.after_json),
    used: false,
  }));
  while (fit && fit.scoredAt > at) {
    const later = fit.raw;
    const replaced = history.find(
      (entry) => !entry.used && isDeepStrictEqual(entry.after, later),
    );
    if (!replaced) return null;
    replaced.used = true;
    fit = readFit(replaced.before);
  }
  return fit;
}

/**
 * The rubric version behind a judgment. One saved before the version was
 * kept with it is known only when it was made under the fit context still in
 * force, whose version the store holds beside that context's fingerprint.
 */
export function scorerVersionOf(
  sql: Statements,
  fit: StoredFit,
): number | null {
  if (fit.scorerVersion !== null) return fit.scorerVersion;
  const context = text(fit.raw.contextFingerprint);
  if (!context) return null;
  const current = sql(
    "SELECT scoring_fingerprint FROM fit_context WHERE id = 1 AND fingerprint = ?",
  ).get(context);
  const version = Number(
    /:(\d+)$/u.exec(text(current?.scoring_fingerprint) ?? "")?.[1],
  );
  return Number.isSafeInteger(version) && version > 0 ? version : null;
}
