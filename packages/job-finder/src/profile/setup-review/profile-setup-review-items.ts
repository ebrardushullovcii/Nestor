import {
  type ProfileSetupState,
  type ResumeDocumentBundle,
  type CandidateProfile,
  type ResumeImportFieldCandidate,
  type JobSearchPreferences,
  ProfileSetupStateSchema,
  ProfileReviewItemSchema,
  type ProfileReviewItem,
  evaluateProfileSetupReadiness,
} from "@nestor/contracts";
import {
  getCurrentTargetValue,
  hasCurrentTargetValue,
  normalizeComparableSummary,
} from "./profile-setup-review-target-values";
import {
  summarizeValue,
  type DerivedReviewDraft,
} from "./profile-setup-review-mapping";
import { normalizeText } from "../../shared/job-finder-text-and-ids";
import {
  buildPendingItem,
  reviewIdentityKey,
} from "./profile-setup-review-item-identity";
import { buildImportReviewDrafts } from "./profile-setup-import-review-drafts";
import { buildMissingFieldDrafts } from "./profile-setup-missing-field-drafts";

interface BuildProfileSetupReviewItemsInput {
  currentState: ProfileSetupState | null;
  documentBundle: ResumeDocumentBundle | null;
  now: string;
  profile: CandidateProfile;
  candidates: readonly ResumeImportFieldCandidate[];
  searchPreferences: JobSearchPreferences;
  /**
   * The import whose open suggestions are current, once it has finished
   * reading. Omitted while no finished import is known.
   */
  currentRunId?: string | null;
}

export function resolvePendingReviewItemsAfterExplicitSave(input: {
  currentProfile: CandidateProfile;
  currentSearchPreferences: JobSearchPreferences;
  nextProfile: CandidateProfile;
  nextSearchPreferences: JobSearchPreferences;
  profileSetupState: ProfileSetupState;
  now: string;
}): ProfileSetupState {
  return ProfileSetupStateSchema.parse({
    ...input.profileSetupState,
    reviewItems: input.profileSetupState.reviewItems.map((item) => {
      if (item.status !== "pending") {
        return item;
      }

      const previousValue = getCurrentTargetValue(
        input.currentProfile,
        input.currentSearchPreferences,
        item.target,
      );
      const nextValue = getCurrentTargetValue(
        input.nextProfile,
        input.nextSearchPreferences,
        item.target,
      );

      if (
        !hasCurrentTargetValue(
          input.nextProfile,
          input.nextSearchPreferences,
          item.target,
        )
      ) {
        return item;
      }

      const previousSummary = normalizeComparableSummary(
        summarizeValue(previousValue),
      );
      const nextSummary = normalizeComparableSummary(summarizeValue(nextValue));

      if (!nextSummary || previousSummary === nextSummary) {
        return item;
      }

      const proposedSummary = normalizeComparableSummary(
        item.proposedValue ?? null,
      );
      const nextStatus =
        proposedSummary && proposedSummary === nextSummary
          ? "confirmed"
          : "edited";

      return ProfileReviewItemSchema.parse({
        ...item,
        status: nextStatus,
        resolvedAt: item.resolvedAt ?? input.now,
      });
    }),
  });
}

function resolvePendingItemIfSatisfied(input: {
  item: ProfileReviewItem;
  draft: DerivedReviewDraft;
  now: string;
  profile: CandidateProfile;
  searchPreferences: JobSearchPreferences;
}): ProfileReviewItem {
  const currentValue = getCurrentTargetValue(
    input.profile,
    input.searchPreferences,
    input.draft.target,
  );
  const currentSummary = summarizeValue(currentValue);
  const proposedSummary = input.draft.proposedValue ?? null;
  const sourceCandidateId =
    input.draft.sourceCandidateId ?? input.item.sourceCandidateId;

  if (
    !hasCurrentTargetValue(
      input.profile,
      input.searchPreferences,
      input.draft.target,
    )
  ) {
    return ProfileReviewItemSchema.parse({
      ...input.item,
      step: input.draft.step,
      target: input.draft.target,
      label: input.draft.label,
      reason: input.draft.reason,
      severity: input.draft.severity,
      proposedValue: proposedSummary,
      sourceSnippet: input.draft.sourceSnippet ?? null,
      sourceCandidateId,
      sourceRunId: input.draft.sourceRunId ?? null,
    });
  }

  if (
    sourceCandidateId &&
    (!proposedSummary ||
      !currentSummary ||
      normalizeText(proposedSummary) !== normalizeText(currentSummary))
  ) {
    return ProfileReviewItemSchema.parse({
      ...input.item,
      step: input.draft.step,
      target: input.draft.target,
      label: input.draft.label,
      reason: input.draft.reason,
      severity: input.draft.severity,
      proposedValue: proposedSummary,
      sourceSnippet: input.draft.sourceSnippet ?? null,
      sourceCandidateId,
      sourceRunId: input.draft.sourceRunId ?? null,
    });
  }

  return ProfileReviewItemSchema.parse({
    ...input.item,
    step: input.draft.step,
    target: input.draft.target,
    label: input.draft.label,
    reason: input.draft.reason,
    severity: input.draft.severity,
    status:
      proposedSummary && currentSummary
        ? normalizeText(proposedSummary) === normalizeText(currentSummary)
          ? "confirmed"
          : "edited"
        : "edited",
    proposedValue: proposedSummary,
    sourceSnippet: input.draft.sourceSnippet ?? null,
    sourceCandidateId,
    sourceRunId: input.draft.sourceRunId ?? null,
    resolvedAt: input.item.resolvedAt ?? input.now,
  });
}

function rebuildResolvedItem(
  item: ProfileReviewItem,
  nextDraft: DerivedReviewDraft,
): ProfileReviewItem {
  return ProfileReviewItemSchema.parse({
    ...item,
    step: nextDraft.step,
    target: nextDraft.target,
    label: nextDraft.label,
    reason: nextDraft.reason,
    severity: nextDraft.severity,
    proposedValue: nextDraft.proposedValue ?? null,
    sourceSnippet: nextDraft.sourceSnippet ?? null,
    sourceCandidateId: nextDraft.sourceCandidateId ?? null,
    sourceRunId: nextDraft.sourceRunId ?? null,
  });
}

function shouldReopenResolvedItem(input: {
  item: ProfileReviewItem;
  draft: DerivedReviewDraft;
  profile: CandidateProfile;
  searchPreferences: JobSearchPreferences;
}): boolean {
  const currentValue = getCurrentTargetValue(
    input.profile,
    input.searchPreferences,
    input.draft.target,
  );
  const currentSummary = summarizeValue(currentValue);
  const proposedSummary = input.draft.proposedValue ?? null;
  const previousProposedSummary = input.item.proposedValue ?? null;

  // "Dismiss for now" is checked first. An item offered for a field the person
  // left empty is exactly the item they dismissed, so reopening it because the
  // field is still empty put the card straight back and made the button look
  // like it did nothing. New proposed evidence still reopens it below.
  if (input.item.status === "dismissed" && !proposedSummary) {
    return false;
  }

  if (
    !hasCurrentTargetValue(
      input.profile,
      input.searchPreferences,
      input.draft.target,
    )
  ) {
    return true;
  }

  if (!proposedSummary && !previousProposedSummary) {
    return false;
  }

  if (
    proposedSummary &&
    previousProposedSummary &&
    normalizeText(proposedSummary) === normalizeText(previousProposedSummary)
  ) {
    return false;
  }

  if (
    proposedSummary &&
    currentSummary &&
    normalizeText(proposedSummary) === normalizeText(currentSummary)
  ) {
    return false;
  }

  if (proposedSummary || previousProposedSummary) {
    return true;
  }

  return false;
}

export function buildProfileSetupReviewItems(
  input: BuildProfileSetupReviewItemsInput,
): ProfileReviewItem[] {
  const readiness = evaluateProfileSetupReadiness(
    input.profile,
    input.searchPreferences,
  );
  const unresolvedCandidateDrafts = buildImportReviewDrafts(input);
  const missingFieldDrafts =
    readiness.started || unresolvedCandidateDrafts.length > 0
      ? buildMissingFieldDrafts(
          input.profile,
          input.searchPreferences,
          unresolvedCandidateDrafts,
        )
      : [];
  const nextDrafts = [...unresolvedCandidateDrafts, ...missingFieldDrafts];
  const currentItems = input.currentState?.reviewItems ?? [];
  const currentByIdentity = new Map(
    currentItems.map((item) => [reviewIdentityKey(item), item]),
  );
  const seenIdentities = new Set<string>();
  const nextItems: ProfileReviewItem[] = [];

  addCurrentDraftItems({
    input,
    nextDrafts,
    currentByIdentity,
    seenIdentities,
    nextItems,
  });
  keepPreviousReviewItems({ input, currentItems, seenIdentities, nextItems });

  return nextItems.sort((left, right) =>
    left.createdAt.localeCompare(right.createdAt),
  );
}

type ReviewRebuild = {
  input: BuildProfileSetupReviewItemsInput;
  seenIdentities: Set<string>;
  nextItems: ProfileReviewItem[];
};

function addCurrentDraftItems({
  input,
  nextDrafts,
  currentByIdentity,
  seenIdentities,
  nextItems,
}: ReviewRebuild & {
  nextDrafts: DerivedReviewDraft[];
  currentByIdentity: Map<string, ProfileReviewItem>;
}) {
  for (const draft of nextDrafts) {
    const identity = reviewIdentityKey({
      target: draft.target,
      label: draft.label,
    });
    if (seenIdentities.has(identity)) {
      continue;
    }

    seenIdentities.add(identity);
    const existing = currentByIdentity.get(identity);

    if (existing && existing.status !== "pending") {
      if (
        shouldReopenResolvedItem({
          item: existing,
          draft,
          profile: input.profile,
          searchPreferences: input.searchPreferences,
        })
      ) {
        nextItems.push(buildPendingItem(draft, input.now));
        continue;
      }

      nextItems.push(rebuildResolvedItem(existing, draft));
      continue;
    }

    if (existing) {
      nextItems.push(
        resolvePendingItemIfSatisfied({
          item: existing,
          draft,
          now: input.now,
          profile: input.profile,
          searchPreferences: input.searchPreferences,
        }),
      );
      continue;
    }

    nextItems.push(buildPendingItem(draft, input.now));
  }
}

function keepPreviousReviewItems({
  input,
  currentItems,
  seenIdentities,
  nextItems,
}: ReviewRebuild & { currentItems: ProfileReviewItem[] }) {
  for (const item of currentItems) {
    const identity = reviewIdentityKey(item);

    if (seenIdentities.has(identity)) {
      continue;
    }

    if (item.status !== "pending") {
      nextItems.push(item);
      continue;
    }

    if (
      !hasCurrentTargetValue(
        input.profile,
        input.searchPreferences,
        item.target,
      )
    ) {
      continue;
    }

    const settled = resolvePendingItemIfSatisfied({
      item,
      draft: {
        step: item.step,
        target: item.target,
        label: item.label,
        reason: item.reason,
        severity: item.severity,
        proposedValue: item.proposedValue,
        sourceSnippet: item.sourceSnippet,
        sourceCandidateId: item.sourceCandidateId,
        sourceRunId: item.sourceRunId,
      },
      now: input.now,
      profile: input.profile,
      searchPreferences: input.searchPreferences,
    });
    // A suggestion from an earlier import that the current, finished import
    // no longer raises has nothing left to confirm (Confirm reads only the
    // current import's suggestions), so it does not stay open beside the
    // current import's card for the same entry.
    if (
      settled.status === "pending" &&
      input.currentRunId &&
      item.sourceCandidateId &&
      item.sourceRunId &&
      item.sourceRunId !== input.currentRunId
    ) {
      continue;
    }
    nextItems.push(settled);
  }
}
