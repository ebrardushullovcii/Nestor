import type {
  ApplicationDetails,
  NeedsYouDetails,
  NeedsYouTask,
  WorkbenchDraft,
} from "@nestor/contracts";
import {
  isStepHandoverPrompt,
  isUploadRepairPrompt,
  PROFILE_ANSWER_TARGETS,
  reusableAnswerCountry,
} from "@nestor/contracts";
import type { ActionNeeded } from "../../application-detail/handoff/action-needed";
import {
  actionSite,
  doneSoFar,
  sentStatus,
  taskAction,
} from "../../application-detail/handoff/action-needed";

/** Why Apply handed a question back, in the person's words. */
export const ASK_REASON_LEAD: Record<
  NonNullable<NeedsYouTask["askReason"]>["kind"],
  string
> = {
  no_source: "Your profile and saved answers do not cover it.",
  source_rejected:
    "An answer was found, but the check before sending could not confirm it fits.",
  page_refused: "Nestor filled it in, but the site still marks it unanswered.",
};

/** "For Senior Engineer at Pebble Fernwheel · Remote", and how many more. */
export function formatApplications(
  applications: readonly {
    title: string;
    company: string;
    location?: string | null;
  }[],
): string {
  const [first] = applications;
  if (!first) return "";
  const lead = `For ${first.title} at ${first.company}${first.location ? ` · ${first.location}` : ""}`;
  const more = applications.length - 1;
  return more > 0
    ? `${lead}, and ${more === 1 ? "1 more application" : `${more} more applications`}`
    : lead;
}

/** A site as a person names it: its host, without "www.". */
export function siteHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./u, "");
  } catch {
    return url;
  }
}

export const describeError = (error: unknown): string => {
  const fallback = "Could not load or save this answer. Try again.";
  if (!(error instanceof Error)) return fallback;
  const raw = error.message
    .replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/i, "")
    .trim();
  if (
    !raw ||
    raw.length > 240 ||
    /^\[?\s*\{/.test(raw) ||
    /\b(?:invalid_enum_value|invalid_type|ZodError|too_small|unrecognized_keys)\b/i.test(
      raw,
    ) ||
    /\bat\s+\S+\s+\(/.test(raw)
  ) {
    return fallback;
  }
  return raw;
};

/** The item's lead line; several applications keep their own records. */
export function taskActionLine(
  details: NeedsYouDetails,
  record: ApplicationDetails | null | undefined,
): ActionNeeded {
  if (
    details.task.kind === "question" &&
    details.applications.length > 1 &&
    details.task.input !== "file" &&
    !isStepHandoverPrompt(details.task.prompt) &&
    !isUploadRepairPrompt(details.task.prompt)
  ) {
    return {
      site: actionSite(details.task, details.applications),
      action: `The same question is waiting on ${details.applications.length} applications.`,
      done: null,
      sent: null,
    };
  }
  const line = {
    site: actionSite(details.task, details.applications),
    action: taskAction(details.task, {
      promptInBody:
        !details.task.blockedUrl && Boolean(details.task.prompt.trim()),
      accessDetail: record?.accessDetail ?? null,
      unconfirmedSend: record?.receipt?.outcome === "outcome_uncertain",
    }),
  };
  if (details.applications.length > 1 || record === undefined)
    return { ...line, done: null, sent: null };
  if (record === null)
    return {
      ...line,
      done: "not available right now.",
      sent: "not available right now; check the application in Applications.",
    };
  return { ...line, done: doneSoFar(record), sent: sentStatus(record) };
}

export function draftDestination(
  draft: WorkbenchDraft,
  details: NeedsYouDetails,
) {
  const context = draft.workbench;
  if (!context) return null;
  if (draft.remember) {
    const country = reusableAnswerCountry(details.task);
    const scope =
      country === null
        ? "For the waiting applications only."
        : country
          ? `For all sites hiring in ${country}.`
          : "For all sites.";
    return context.profileTarget
      ? `${scope} Also updates ${PROFILE_ANSWER_TARGETS[context.profileTarget].label} in Profile.`
      : scope;
  }
  const selected = context.applicationIds;
  const matches = details.applications.filter((row) =>
    selected.includes(row.id),
  );
  if (matches.length === 1 && selected.length === 1)
    return `Only for ${matches[0]!.title} at ${matches[0]!.company}.`;
  if (matches.length && matches.length === selected.length)
    return `Only for the ${selected.length} selected roles at ${matches[0]!.company}.`;
  return selected.length === 1
    ? "Only for the role selected in Workbench."
    : "Only for the roles selected in Workbench.";
}
