import type { JobStore } from "../../shared/store";
import { toIso } from "../../shared/to-iso";
import { parseTimestamp } from "./reply-times";

/**
 * What the last reply checks learned that helps the next one start.
 * @public Named in the store's own type.
 */
export interface ReplyCheckMemory {
  /** Webmail root that last opened signed in (never a message or search URL). */
  mailboxUrl: string | null;
  /** When the last completed check of every sent application started. */
  lastCompletedCheckAt: string | null;
}

/**
 * Only the webmail root: origin plus an account path such as Gmail's
 * `/mail/u/1/`. Message, folder, search and query parts are dropped.
 */
function mailboxRootUrl(url: string | null | undefined): string | null {
  const parsed = url ? URL.parse(url.trim()) : null;
  if (
    !parsed ||
    (parsed.protocol !== "https:" && parsed.protocol !== "http:")
  ) {
    return null;
  }
  const gmailAccount = /^\/mail\/u\/\d+\//u.exec(parsed.pathname)?.[0];
  if (gmailAccount) return `${parsed.origin}${gmailAccount}`;
  const firstSegment = /^\/(?:mail|webmail)\b\/?/iu.exec(parsed.pathname)?.[0];
  return `${parsed.origin}${firstSegment ? firstSegment.replace(/\/?$/u, "/") : "/"}`;
}

export function readReplyCheckMemory(store: JobStore): ReplyCheckMemory {
  const row = store
    .sql(
      "SELECT mailbox_url, full_check_started_at FROM tracker_reply_checks WHERE id = 1",
    )
    .get() as
    | { mailbox_url: string | null; full_check_started_at: number | null }
    | undefined;
  return {
    mailboxUrl: row?.mailbox_url ?? null,
    lastCompletedCheckAt:
      row?.full_check_started_at == null
        ? null
        : toIso(row.full_check_started_at),
  };
}

/** Records a check that read the mailbox successfully. */
export function saveReplyCheckMemory(
  store: JobStore,
  input: { mailboxUrl: string | null; fullCheckStartedAt: string | null },
): void {
  const mailboxUrl = mailboxRootUrl(input.mailboxUrl);
  const fullCheckStartedAt = parseTimestamp(input.fullCheckStartedAt);
  store.transaction(() => {
    store
      .sql(
        `INSERT INTO tracker_reply_checks (id, status) VALUES (1, 'idle')
         ON CONFLICT (id) DO NOTHING`,
      )
      .run();
    store
      .sql(
        `UPDATE tracker_reply_checks
         SET mailbox_url = COALESCE(?, mailbox_url),
             full_check_started_at = COALESCE(?, full_check_started_at)
         WHERE id = 1`,
      )
      .run(mailboxUrl, fullCheckStartedAt);
  });
}
