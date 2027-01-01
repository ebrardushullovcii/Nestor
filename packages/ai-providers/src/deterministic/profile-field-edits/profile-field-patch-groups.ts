import type { ProfileCopilotPatchGroup } from "@nestor/contracts";
import type { ReviseCandidateProfileInput } from "../../shared";
import {
  createUniqueId,
  deriveRequestedDetail,
  findPendingRelevantReviewItems,
  getMatchingResolutionStatus,
  normalizeFactText,
} from "../profile-copilot-helpers";
import { valuesMatch } from "./profile-field-values";

import {
  clearVerbMaskPattern,
  collectCommandLikeSpans,
} from "./profile-command-spans";
import { buildClausesFromSpans } from "./profile-command-clauses";

export type PatchApplyMode = ProfileCopilotPatchGroup["applyMode"];

export type PatchOperationName =
  | "replace_identity_fields"
  | "replace_work_eligibility_fields"
  | "replace_professional_summary_fields"
  | "replace_narrative_fields"
  | "replace_application_identity_fields"
  | "replace_skill_group_fields"
  | "replace_profile_list_fields"
  | "replace_search_preferences_fields";

export type ReviewDomain =
  | "identity"
  | "work_eligibility"
  | "professional_summary"
  | "narrative"
  | "search_preferences"
  | null;

export interface FieldDescriptor<TValue> {
  aliases: readonly string[];
  applyMode: PatchApplyMode;
  key: string;
  matchesRequest?: (normalizedRequest: string) => boolean;
  operation: PatchOperationName;
  reviewDomain: ReviewDomain;
  title: string;
  parseValue: (
    detail: string | null,
    normalizedRequest: string,
  ) => TValue | undefined;
  readCurrentValue: (input: ReviseCandidateProfileInput) => TValue;
}

export function requestMentionsAlias(
  normalizedRequest: string,
  aliases: readonly string[],
): boolean {
  return aliases.some((alias) =>
    normalizedRequest.includes(normalizeFactText(alias)),
  );
}

function buildOperation(
  operation: PatchOperationName,
  key: string,
  value: unknown,
): ProfileCopilotPatchGroup["operations"][number] {
  return {
    operation,
    value: {
      [key]: value,
    },
  } as ProfileCopilotPatchGroup["operations"][number];
}

export function buildFieldPatchGroup<TValue>(
  input: ReviseCandidateProfileInput,
  descriptor: FieldDescriptor<TValue>,
  nextValue: TValue,
): ProfileCopilotPatchGroup | null {
  const currentValue = descriptor.readCurrentValue(input);
  const matchingReviewItems = descriptor.reviewDomain
    ? findPendingRelevantReviewItems(
        input,
        (item) =>
          item.target.domain === descriptor.reviewDomain &&
          item.target.key === descriptor.key,
      )
    : [];
  const operations: ProfileCopilotPatchGroup["operations"] = [];

  if (!valuesMatch(currentValue, nextValue)) {
    operations.push(
      buildOperation(descriptor.operation, descriptor.key, nextValue),
    );
  }

  if (matchingReviewItems.length > 0) {
    operations.push({
      operation: "resolve_review_items",
      reviewItemIds: matchingReviewItems.map((item) => item.id),
      resolutionStatus:
        typeof nextValue === "string" ||
        typeof nextValue === "number" ||
        typeof nextValue === "boolean"
          ? getMatchingResolutionStatus(matchingReviewItems[0]!, nextValue)
          : "edited",
    });
  }

  if (operations.length === 0) {
    return null;
  }

  return {
    id: createUniqueId("profile_patch_group"),
    summary: !valuesMatch(currentValue, nextValue)
      ? `Update ${descriptor.title}`
      : `Confirm ${descriptor.title}`,
    applyMode: descriptor.applyMode,
    operations,
    createdAt: new Date().toISOString(),
  };
}

export function buildGenericExplicitFieldPatchGroupsFromDescriptors(
  input: ReviseCandidateProfileInput,
  descriptors: ReadonlyArray<FieldDescriptor<unknown>>,
): ProfileCopilotPatchGroup[] {
  const normalizedRequest = normalizeFactText(input.request);
  const candidateDescriptors = [...descriptors]
    .filter((descriptor) =>
      descriptor.matchesRequest
        ? descriptor.matchesRequest(normalizedRequest)
        : requestMentionsAlias(normalizedRequest, descriptor.aliases),
    )
    .sort((left, right) => {
      const leftSpecificity = Math.max(
        ...left.aliases.map((alias) => alias.length),
      );
      const rightSpecificity = Math.max(
        ...right.aliases.map((alias) => alias.length),
      );

      return rightSpecificity - leftSpecificity;
    });

  const { acceptedSpans } = collectCommandLikeSpans(input.request, descriptors);
  const hasAcceptedForeignSpan = acceptedSpans.some(
    (span) => span.family !== null,
  );

  // Single-intent requests keep the exact legacy parse (global detail
  // derivation and global clear detection) so existing behavior, including
  // specialist-owned phrasing fallbacks, is unchanged. The moment another
  // command family (salary, displayed location, target roles) appears, clause
  // segmentation is mandatory so no value absorbs the later command.
  if (candidateDescriptors.length <= 1 && !hasAcceptedForeignSpan) {
    const legacyGroup = buildLegacyExplicitFieldPatchGroup(
      input,
      descriptors,
      normalizedRequest,
    );

    return legacyGroup ? [legacyGroup] : [];
  }

  return buildMultiFieldPatchGroups(input, descriptors);
}

function buildLegacyExplicitFieldPatchGroup(
  input: ReviseCandidateProfileInput,
  descriptors: ReadonlyArray<FieldDescriptor<unknown>>,
  normalizedRequest: string,
): ProfileCopilotPatchGroup | null {
  const detail = deriveRequestedDetail(input.request);
  const orderedDescriptors = [...descriptors].sort((left, right) => {
    const leftSpecificity = Math.max(
      ...left.aliases.map((alias) => alias.length),
    );
    const rightSpecificity = Math.max(
      ...right.aliases.map((alias) => alias.length),
    );

    return rightSpecificity - leftSpecificity;
  });

  for (const descriptor of orderedDescriptors) {
    const matchesRequest = descriptor.matchesRequest
      ? descriptor.matchesRequest(normalizedRequest)
      : requestMentionsAlias(normalizedRequest, descriptor.aliases);

    if (!matchesRequest) {
      continue;
    }

    const nextValue = descriptor.parseValue(detail, normalizedRequest);

    if (nextValue === undefined) {
      continue;
    }

    return buildFieldPatchGroup(input, descriptor, nextValue);
  }

  return null;
}

function buildMultiFieldPatchGroups(
  input: ReviseCandidateProfileInput,
  descriptors: ReadonlyArray<FieldDescriptor<unknown>>,
): ProfileCopilotPatchGroup[] {
  const { acceptedSpans, segmentationSpans } = collectCommandLikeSpans(
    input.request,
    descriptors,
  );

  if (acceptedSpans.length === 0) {
    return [];
  }

  const groups: ProfileCopilotPatchGroup[] = [];

  for (const clause of buildClausesFromSpans(
    input.request,
    segmentationSpans,
    new Set(acceptedSpans),
  )) {
    // Boundary-only mentions excise themselves from neighboring values but
    // must never be parsed into operations of their own, and specialist-owned
    // foreign clauses are only ever boundaries for descriptor parsing.
    if (!clause.isAcceptedCommand || clause.descriptorIndex === -1) {
      continue;
    }

    const descriptor = descriptors[clause.descriptorIndex];

    if (!descriptor) {
      continue;
    }

    const detail = deriveRequestedDetail(clause.text);

    // With an explicit value present, strip stray clear verbs from the clause
    // context so "remove duplicates from my workflow" parses as a value
    // instead of tripping the parsers' broad clear detection.
    const normalizedClause =
      detail === null
        ? clause.normalizedText
        : clause.normalizedText.replace(clearVerbMaskPattern, " ");
    const nextValue = descriptor.parseValue(detail, normalizedClause);

    if (nextValue === undefined) {
      continue;
    }

    const group = buildFieldPatchGroup(input, descriptor, nextValue);

    if (group) {
      groups.push(group);
    }
  }

  return groups;
}
