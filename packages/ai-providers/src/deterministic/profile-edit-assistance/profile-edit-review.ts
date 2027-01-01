import {
  ProfileCopilotReplySchema,
  type ProfileCopilotContext,
  type ProfileCopilotPatchGroup,
  type ProfileCopilotRelevantReviewItem,
} from "@nestor/contracts";
import type { ReviseCandidateProfileInput } from "../../shared";

export function createUniqueId(prefix: string): string {
  const suffix =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;

  return `${prefix}_${suffix}`;
}

export function normalizeFactText(
  value: string | number | boolean | null | undefined,
): string {
  if (typeof value === "string") {
    return value.trim().replace(/\s+/g, " ").toLowerCase();
  }

  if (typeof value === "number" || typeof value === "boolean") {
    return String(value).trim().toLowerCase();
  }

  return "";
}

export function getMatchingResolutionStatus(
  item: ProfileCopilotRelevantReviewItem,
  nextValue: string | number | boolean,
): "confirmed" | "edited" {
  return normalizeFactText(item.proposedValue) === normalizeFactText(nextValue)
    ? "confirmed"
    : "edited";
}

export function describeContext(context: ProfileCopilotContext): string {
  if (context.surface === "setup") {
    return `setup ${context.step.replaceAll("_", " ")}`;
  }

  if (context.surface === "profile") {
    return `${context.section} profile section`;
  }

  return "profile";
}

export function buildReviewSummary(
  input: ReviseCandidateProfileInput,
): string | null {
  const pending = input.relevantReviewItems.filter(
    (item) => item.status === "pending",
  );

  if (pending.length === 0) {
    return null;
  }

  const topLabels = pending.slice(0, 2).map((item) => item.label);
  const suffix =
    pending.length > topLabels.length
      ? ` and ${pending.length - topLabels.length} more`
      : "";

  return `${topLabels.join(" and ")}${suffix}`;
}

export function buildNoChangeReply(input: ReviseCandidateProfileInput) {
  const contextLabel = describeContext(input.context);
  const reviewSummary = buildReviewSummary(input);
  const request = input.request.trim();
  const quotedRequest = request.length > 0 ? `“${request}”` : "that request";
  const isQuestion =
    request.endsWith("?") ||
    /^(what|which|who|where|when|why|how|should|could|can|do|does|is|are|would)\b/i.test(
      request,
    );

  if (isQuestion) {
    const asksAboutRoles = /\b(role|roles|job|jobs|career|search)\b/i.test(
      request,
    );
    const groundedRoles = Array.from(
      new Set(
        [
          ...input.searchPreferences.targetRoles,
          ...input.searchPreferences.jobFamilies,
          ...input.profile.targetRoles,
          ...input.profile.experiences.map((experience) => experience.title),
        ]
          .map((value) => value?.trim() ?? "")
          .filter(Boolean),
      ),
    ).slice(0, 4);

    return ProfileCopilotReplySchema.parse({
      content: asksAboutRoles
        ? groundedRoles.length > 0
          ? `Based on your saved profile, I would start with ${groundedRoles.join(", ")}. You do not have to save a target title: Find jobs can infer a starting search from your experience, and explicit roles are only useful when you want to narrow it.`
          : "You do not need to choose a target title before searching. Find jobs can use your saved experience as the starting point; add a role only when you want to narrow the search."
        : reviewSummary
          ? `Based on the saved ${contextLabel} context, the clearest next items are ${reviewSummary}. I can answer questions here without changing your profile, or propose a structured edit when you ask for one.`
          : `I can answer questions about the saved ${contextLabel} context without changing your profile. I do not have enough grounded evidence to answer that specific question yet; add the missing detail or ask me to review a particular saved section.`,
      patchGroups: [],
    });
  }

  return ProfileCopilotReplySchema.parse({
    content: reviewSummary
      ? `I reviewed ${quotedRequest} in the ${contextLabel} context, but I could not turn it into a safe structured profile edit yet. The next highest-value items are ${reviewSummary}.`
      : `I reviewed ${quotedRequest} in the ${contextLabel} context, but I could not turn it into a safe structured profile edit yet.`,
    patchGroups: [],
  });
}

export function findPendingRelevantReviewItem(
  input: ReviseCandidateProfileInput,
  predicate: (item: ProfileCopilotRelevantReviewItem) => boolean,
): ProfileCopilotRelevantReviewItem | null {
  return (
    input.relevantReviewItems.find(
      (item) => item.status === "pending" && predicate(item),
    ) ?? null
  );
}

export function findPendingRelevantReviewItems(
  input: ReviseCandidateProfileInput,
  predicate: (item: ProfileCopilotRelevantReviewItem) => boolean,
): ProfileCopilotRelevantReviewItem[] {
  return input.relevantReviewItems.filter(
    (item) => item.status === "pending" && predicate(item),
  );
}

export function formatPatchGroupSummaryList(
  patchGroups: readonly ProfileCopilotPatchGroup[],
): string {
  const summaries = patchGroups.map((patchGroup) => patchGroup.summary);

  if (summaries.length <= 1) {
    return summaries[0] ?? "";
  }

  if (summaries.length === 2) {
    return `${summaries[0]} and ${summaries[1]}`;
  }

  return `${summaries.slice(0, -1).join(", ")}, and ${summaries[summaries.length - 1]}`;
}
