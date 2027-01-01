import { createHash } from "node:crypto";
import {
  ProfileReviewItemSchema,
  type ProfileReviewItem,
} from "@nestor/contracts";
import type { DerivedReviewDraft } from "./profile-setup-review-mapping";
import { normalizeText } from "../../shared/job-finder-text-and-ids";

export function reviewIdentityKey(
  item: Pick<ProfileReviewItem, "target" | "label">,
): string {
  return normalizeText(
    `${item.target.domain}|${item.target.key}|${item.target.recordId ?? ""}|${item.label}`,
  );
}

export function buildPendingItem(
  draft: DerivedReviewDraft,
  now: string,
): ProfileReviewItem {
  // The database stores one row per ID. Truncating the target to a slug
  // merged two roles at the same company and rewrote setup on every read.
  const id = `profile_setup_review_${createHash("sha256")
    .update(reviewIdentityKey(draft))
    .digest("hex")}`;

  return ProfileReviewItemSchema.parse({
    id,
    step: draft.step,
    target: draft.target,
    label: draft.label,
    reason: draft.reason,
    severity: draft.severity,
    status: "pending",
    proposedValue: draft.proposedValue ?? null,
    sourceSnippet: draft.sourceSnippet ?? null,
    sourceCandidateId: draft.sourceCandidateId ?? null,
    sourceRunId: draft.sourceRunId ?? null,
    createdAt: now,
    resolvedAt: null,
  });
}
