import {
  normalizeEmployerKey,
  type EarlierApplication,
  type MailDateRange,
} from "@nestor/contracts";
import type { Statements } from "./statements";

/** Applications the mailbox shows were sent outside this copy of Nestor, newest first. */
export function readEarlierApplications(
  sql: Statements,
  company?: string,
): EarlierApplication[] {
  const key = company === undefined ? null : normalizeEmployerKey(company);
  if (key === "") return [];
  return sql(
    `SELECT company, NULLIF(title, '') AS title, applied_on AS appliedOn
     FROM earlier_applications WHERE ?1 IS NULL OR employer_key = ?1
     ORDER BY applied_on DESC, company`,
  ).all(key) as unknown as EarlierApplication[];
}

/** Keeps each role once, on its earliest day; returns how many were new. */
export function recordEarlierApplications(
  sql: Statements,
  applications: readonly EarlierApplication[],
  now: number,
): number {
  let added = 0;
  for (const { company, title, appliedOn } of applications) {
    const key = normalizeEmployerKey(company);
    if (!key) continue;
    const isNew = sql(
      `INSERT INTO earlier_applications
         (employer_key, company, title, applied_on, recorded_at)
       VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
    ).run(key, company, title ?? "", appliedOn, now).changes;
    if (isNew) added += 1;
    else
      sql(
        `UPDATE earlier_applications SET applied_on = ?3
         WHERE employer_key = ?1 AND title = ?2 AND applied_on > ?3`,
      ).run(key, title ?? "", appliedOn);
  }
  return added;
}

/** Days whose mail was read to the end for applications sent elsewhere. */
export function readEarlierMailRead(sql: Statements): MailDateRange[] {
  const row = sql(
    "SELECT earlier_mail_read_json AS json FROM tracker_reply_checks WHERE id = 1",
  ).get() as { json: string | null } | undefined;
  return row?.json ? (JSON.parse(row.json) as MailDateRange[]) : [];
}

export function saveEarlierMailRead(
  sql: Statements,
  ranges: readonly MailDateRange[],
): void {
  sql(
    `INSERT INTO tracker_reply_checks (id, status, earlier_mail_read_json)
     VALUES (1, 'idle', ?1)
     ON CONFLICT (id) DO UPDATE SET earlier_mail_read_json = ?1`,
  ).run(JSON.stringify(ranges));
}
