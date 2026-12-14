import {
  ELIGIBILITY_CONFLICT_ALWAYS_APPLY_ANSWER,
  type NeedsYouAlsoWaiting,
  type NeedsYouTask,
} from "@nestor/contracts";

export const DAY_MS = 24 * 60 * 60 * 1000;
export const STALE_DAYS = 14;
export const EMPLOYER_ANSWER_SCOPE =
  "Nestor can reuse facts about this employer for later jobs there. Choices about a specific role stay with that role.";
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

/** The kind of requirement a confirmation's waiting group shares. */
const CONFLICT_KIND: Partial<Record<string, string>> = {
  work_authorization: "work-permit",
  residence: "residence",
  language: "language",
  place: "location",
};

/** Where the person changes what "Always apply" turned on. */
export const ELIGIBILITY_SETTING_PATH = "Settings › Applying";

/**
 * What "Always apply" does, in the person's words: it continues the waiting
 * jobs counted on its button (those with the same kind of requirement) and
 * turns on the Applying setting for every job they pick later.
 */
export function eligibilityScopeLine(task: NeedsYouTask): string {
  const group = task.eligibilityContinuation;
  const kind = CONFLICT_KIND[task.askReason?.eligibilityConflict?.kind ?? ""];
  const label = kind ? `waiting ${kind} job` : "waiting job";
  const many = group && group.applicationIds.length > 1 ? group : undefined;
  const remaining = group ? group.applicationIds.length - group.ready : 0;
  const notes = [
    ...(many ? [companiesLine(many.companies)] : []),
    ...(remaining ? [`${plural(remaining, "needs", "need")} another step`] : []),
  ];
  const picks = many
    ? plural(many.applicationIds.length, label, `${label}s`)
    : "this job";
  return `“Always” continues ${picks}${notes.length ? ` (${notes.join("; ")})` : ""}. ` +
    "Jobs you pick later with any residence, work-permit or language requirement you don’t meet continue too. " +
    `Change it in ${ELIGIBILITY_SETTING_PATH}.`;
}

/** The Undo toast after "Always apply". */
export function eligibilityAlwaysToast(resolved: number) {
  return {
    title: `Always apply is on. ${plural(resolved, "waiting job", "waiting jobs")} confirmed.`,
    description: `Jobs you pick later with a residence, work-permit or language requirement continue too, with your true details. Change it in ${ELIGIBILITY_SETTING_PATH}.`,
  };
}

/**
 * Plain role labels for a list. An internal number is never shown; two
 * applications that read the same are told apart as "(2)", "(3)".
 */
export function distinctRoleLabels(
  rows: readonly { id: number; parts: readonly string[] }[],
): Map<number, string> {
  const labels = new Map<number, string>();
  const seen = new Map<string, number>();
  for (const { id, parts } of rows) {
    if (labels.has(id)) continue;
    const base = parts.filter(Boolean).join(" · ");
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    labels.set(id, count > 1 ? `${base} (${count})` : base);
  }
  return labels;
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

const STEP_NAMES: Record<NeedsYouAlsoWaiting["items"][number]["kind"], string> =
  {
    question: "",
    sign_in: "a sign-in",
    captcha: "a CAPTCHA",
    mfa: "a verification code",
    other: "a step on the site",
  };

/** One item another card holds, short enough to read beside this one. */
export function shortItem(item: NeedsYouAlsoWaiting["items"][number]): string {
  const name = STEP_NAMES[item.kind];
  if (name) return name;
  const text = item.prompt.replace(/\s+/gu, " ").trim();
  return text.length > 70 ? `“${text.slice(0, 67).trimEnd()}…”` : `“${text}”`;
}

/**
 * What each waiting role still needs after this answer, by role:
 * "Growth also needs “Portfolio (PDF)”". Roles this answer alone continues
 * are not listed.
 */
export function stillNeedsLines(
  alsoWaiting: readonly NeedsYouAlsoWaiting[] | undefined,
  roles: readonly { id: number; company: string; title: string }[],
  only?: readonly number[],
): string[] {
  if (!alsoWaiting?.length) return [];
  const shown = only?.length ? new Set(only) : null;
  return alsoWaiting
    .filter((entry) => !shown || shown.has(entry.applicationId))
    .map((entry) => {
      const role = roles.find((r) => r.id === entry.applicationId);
      const who = role
        ? [role.company, role.title].filter(Boolean).join(" · ")
        : "Another application";
      const items = entry.items.slice(0, 2).map(shortItem).join(" and ");
      const more =
        entry.items.length > 2 ? ` +${entry.items.length - 2} more` : "";
      return `${who} also needs ${items}${more}`;
    });
}
