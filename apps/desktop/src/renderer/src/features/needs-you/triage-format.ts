import { ELIGIBILITY_CONFLICT_ALWAYS_APPLY_ANSWER, type NeedsYouTask } from "@nestor/contracts";

export const DAY_MS = 24 * 60 * 60 * 1000;
export const STALE_DAYS = 14;
export const plural = (count: number, one: string, many: string) =>
  `${count.toLocaleString()} ${count === 1 ? one : many}`;

/** "Acme, Globex +2" */
export function companiesLine(companies: readonly string[]): string {
  const shown = companies.slice(0, 2).join(", ");
  return companies.length > 2 ? `${shown} +${companies.length - 2}` : shown;
}

export function eligibilityOption(
  task: Pick<NeedsYouTask, "eligibilityContinuation">,
  option: string,
): string {
  const group = task.eligibilityContinuation;
  if (!group || option !== ELIGIBILITY_CONFLICT_ALWAYS_APPLY_ANSWER) return option;
  return group.ready
    ? `Always apply · Continue ${plural(group.ready, "job", "jobs")}`
    : "Always apply · More steps needed";
}

export function eligibilityScopeLine(task: NeedsYouTask): string {
  const group = task.eligibilityContinuation;
  const picks = group && group.applicationIds.length > 1
    ? `${plural(group.applicationIds.length, "job", "jobs")} at ${companiesLine(group.companies)}`
    : "this job";
  const remaining = group ? group.applicationIds.length - group.ready : 0;
  return `“Always” covers ${picks} and future jobs you pick.` +
    (remaining ? ` ${plural(remaining, "job still needs", "jobs still need")} another step.` : "");
}

/** The list view, opened on one item (its full details and every action). */
export function itemDetailsRoute(id: number, applicationId?: number): string {
  const target = applicationId
    ? `&stepId=${id}&applicationId=${applicationId}`
    : "";
  return `/job-finder/actions?view=list&needs=${encodeURIComponent(JSON.stringify({ focusId: id }))}${target}`;
}

export function applicationStepsRoute(id: number): string {
  return `/job-finder/actions?view=application&applicationId=${id}`;
}

/** A shared question can belong to many applications. Carry the intended
 * recipient even when opening one question from an application elsewhere. */
export function applicationNeedRoute(
  steps: readonly Pick<NeedsYouTask, "kind" | "id" | "parkedAt">[],
  applicationId: number,
): string | null {
  if (!steps.length) return null;
  const open = steps.filter((step) => !step.parkedAt);
  const next = open[0];
  if (!next || (open.length > 1 && open.some((step) => step.kind === "question")))
    return applicationStepsRoute(applicationId);
  return itemDetailsRoute(next.id, applicationId);
}

export const STEP_TITLE: Record<NeedsYouTask["kind"], string> = {
  question: "Finish on the page",
  sign_in: "Sign in",
  captcha: "CAPTCHA",
  mfa: "Verification",
  other: "Step on the site",
};
