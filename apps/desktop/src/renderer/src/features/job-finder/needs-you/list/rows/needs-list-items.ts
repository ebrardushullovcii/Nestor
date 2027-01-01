import type {
  NeedsYouCounts,
  NeedsYouKind,
  NeedsYouTask,
  SavedFormAnswerSummary,
} from "@nestor/contracts";
import type { WorkItem } from "../../../shared/notices/work-through";

/**
 * Job sites on one host share one sign-in, so sign-ins merge by host.
 * Security checks stay separate from sign-in and one per source.
 */
export interface SiteRow {
  /** The first task's id: the row's id in the list and the selection. */
  id: number;
  kind: "sign_in" | "captcha";
  host: string;
  label: string;
  tasks: NeedsYouTask[];
}

export type Item = NeedsYouTask | SiteRow | SavedFormAnswerSummary;

export const isSite = (row: Item): row is SiteRow => "tasks" in row;

export const EMPTY_COUNTS: NeedsYouCounts = {
  question: 0,
  sign_in: 0,
  captcha: 0,
  mfa: 0,
  other: 0,
  saved: 0,
};

export const KIND = {
  question: "Needs your answer",
  sign_in: "Sign in",
  captcha: "CAPTCHA",
  mfa: "Verification",
  other: "Site step",
};

/** What a `?kind=` link (from Home) narrows the list to. */
export const KIND_FILTER_LABEL: Record<NeedsYouKind, string> = {
  question: "Questions for applications",
  sign_in: "Site sign-ins",
  captcha: "CAPTCHA checks",
  mfa: "Verification codes",
  other: "Steps to finish on a site",
};

/** The company and role waiting on a task, and how many more wait too. */
export function waitingLabel(waiting: {
  company: string;
  title: string;
  count: number;
}) {
  const label = [waiting.company, waiting.title].filter(Boolean).join(" · ");
  return waiting.count > 1 ? `${label} and ${waiting.count - 1} more` : label;
}

/** A site as a person names it: its host, without "www.". */
export function siteName(url: string | null | undefined): string | undefined {
  if (!url) return undefined;
  try {
    return new URL(url).hostname.replace(/^www\./u, "");
  } catch {
    return url;
  }
}

export function mergeSites(tasks: readonly NeedsYouTask[]): SiteRow[] {
  const byKey = new Map<string, SiteRow>();
  for (const task of tasks) {
    if (!task.source) continue;
    const host = siteName(task.source.url) ?? task.source.url;
    const siteKind = task.kind === "captcha" ? "captcha" : "sign_in";
    const key =
      siteKind === "captcha" ? `captcha:${task.source.id}` : `sign_in:${host}`;
    const row = byKey.get(key);
    if (row) row.tasks.push(task);
    else
      byKey.set(key, {
        id: task.id,
        kind: siteKind,
        host,
        label: task.source.label,
        tasks: [task],
      });
  }
  return [...byKey.values()];
}

/**
 * Every item the Needs you filter matches, page by page: the items holding
 * up applications, then the sign-ins for job sites merged by site, as the
 * list shows them. What "all selected" covers, loaded or not.
 */
export async function readEveryMatchingTask(filter: {
  text: string;
  kind: NeedsYouKind | null;
  employer?: string;
}): Promise<(NeedsYouTask | SiteRow)[]> {
  const employer = filter.employer?.trim() ?? "";
  const read = async (group: "applications" | "sites") => {
    const rows: NeedsYouTask[] = [];
    let after = 0;
    for (;;) {
      const page = await window.nestor.needsYou.run("list_needs_you", {
        after,
        limit: 200,
        text: filter.text,
        kind: filter.kind,
        ...(employer ? { employer } : {}),
        group,
      });
      rows.push(...page.rows);
      if (page.nextCursor === null || page.rows.length === 0) return rows;
      after = page.nextCursor;
    }
  };
  if (employer) return read("applications");
  const [applications, sites] = await Promise.all([
    read("applications"),
    read("sites"),
  ]);
  return [...applications, ...mergeSites(sites)];
}

export function toWorkItem(row: NeedsYouTask | SiteRow): WorkItem {
  return isSite(row)
    ? {
        id: row.id,
        kind: "site",
        siteKind: row.kind,
        label: row.label,
        taskIds: row.tasks.map((task) => task.id),
        sources: row.tasks.flatMap((task) =>
          task.source ? [{ id: task.source.id, url: task.source.url }] : [],
        ),
      }
    : {
        id: row.id,
        kind: "task",
        label: row.prompt,
        taskIds: [row.id],
        sources: [],
      };
}
