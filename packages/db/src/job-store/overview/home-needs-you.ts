import type { readNeedsYouWorkload } from "../needs-you/cards/workload";
import { NEEDS_YOU_ITEM_IS_OPEN_WORK } from "../status/status";
import type { JobStore } from "../shared/store";

/** A site as Needs you names it: its host, without "www.". */
function siteHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./u, "");
  } catch {
    return url;
  }
}

/** What waits on the person, as Needs you lists it, and boards signed out. */
export function readNeedsYouSummary(
  sql: JobStore["sql"],
  workload: ReturnType<typeof readNeedsYouWorkload>,
) {
  // Own-browser application handoffs retain the kind of the original
  // blocker, but the action is now to finish the posting in a browser.
  const open = sql(
    `SELECT kind, COUNT(*) - COUNT(blocked_url) AS tasks,
                COUNT(blocked_url) AS handoffs FROM needs_you t
         WHERE resolved_at IS NULL AND parked_at IS NULL AND ${NEEDS_YOU_ITEM_IS_OPEN_WORK} GROUP BY kind`,
  ).all() as { kind: string; tasks: number; handoffs: number }[];
  const withoutHandoffs = (kind: string) =>
    open.find((row) => row.kind === kind)?.tasks ?? 0;
  const siteProfiles = workload.siteSetupSteps;
  // Open sign-ins by job site, as Needs you lists them: a search
  // sign-in is named by its job site's address, an application's by the
  // page's origin, and one host (without "www.") is one site however
  // many saved sites or pages wait on it.
  const signInHostSet = (() => {
    const hosts = new Set<string>();
    for (const { url } of sql(
      `SELECT DISTINCT COALESCE(s.url, t.site_origin) AS url
           FROM needs_you t LEFT JOIN source_needs_you n ON n.task_id = t.id
           LEFT JOIN job_sites s ON s.id = n.source_id
           WHERE t.kind = 'sign_in' AND t.resolved_at IS NULL AND t.parked_at IS NULL
             AND t.blocked_url IS NULL AND ${NEEDS_YOU_ITEM_IS_OPEN_WORK}`,
    ).all() as { url: string }[])
      hosts.add(siteHost(url));
    return hosts;
  })();
  const signedOutBoards = (() => {
    const row = sql(
      `SELECT summary FROM board_check_schedule WHERE id = 1 AND enabled = 1`,
    ).get() as { summary: string | null } | undefined;
    if (!row?.summary) return [];
    const hosts = new Set<string>();
    for (const line of row.summary.split(/\r?\n/u)) {
      const match = /^([^\s·]+)\s*·\s*signed out\s*$/iu.exec(line.trim());
      if (!match) continue;
      const host = match[1]!.replace(/^www\./iu, "").toLowerCase();
      if (host && !signInHostSet.has(host)) hosts.add(host);
    }
    return [...hosts];
  })();
  const needsYou = {
    // The header badge's own number, read here so Home's first frame
    // shows it before the badge has loaded.
    total: workload.total,
    // As the Workbench shows them: one per answer card, so a
    // question that several forms ask is one to answer.
    questions: workload.questionCards,
    ...(siteProfiles ? { siteProfiles } : {}),
    signIns: withoutHandoffs("sign_in"),
    signInSites: signInHostSet.size,
    checks: withoutHandoffs("captcha") + withoutHandoffs("mfa"),
    applicationHandoffs: open.reduce((total, row) => total + row.handoffs, 0),
  };
  return { needsYou, signedOutBoards };
}
