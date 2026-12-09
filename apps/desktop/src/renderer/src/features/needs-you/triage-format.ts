import type { NeedsYouTask } from "@nestor/contracts";

export const DAY_MS = 24 * 60 * 60 * 1000;
export const STALE_DAYS = 14;
export const plural = (count: number, one: string, many: string) =>
  `${count.toLocaleString()} ${count === 1 ? one : many}`;

/** "Acme, Globex +2" */
export function companiesLine(companies: readonly string[]): string {
  const shown = companies.slice(0, 2).join(", ");
  return companies.length > 2 ? `${shown} +${companies.length - 2}` : shown;
}

/** The list view, opened on one item (its full details and every action). */
export function itemDetailsRoute(id: number): string {
  return `/job-finder/actions?view=list&needs=${encodeURIComponent(JSON.stringify({ focusId: id }))}`;
}

export const STEP_TITLE: Record<NeedsYouTask["kind"], string> = {
  question: "Finish on the page",
  sign_in: "Sign in",
  captcha: "CAPTCHA",
  mfa: "Verification",
  other: "Step on the site",
};
