import {
  type ApplicationReviewCard,
  resumeDocumentReference,
  normalizeFormQuestionPrompt,
} from "@nestor/contracts";
import type { resolveReviewSteps } from "../review/apply-review-card-continuation";
import { reviewStepKey } from "../review/apply-review-identity";
import { attachmentKey } from "../review/apply-review-identity";
import { reviewQuestionKey } from "../review/apply-review-card";

export function readEarlierAttachments(
  previous: ApplicationReviewCard,
  current: ApplicationReviewCard,
  {
    observedPeers,
    retainEarlier,
    unobservedStep,
  }: ReturnType<typeof resolveReviewSteps>,
) {
  const earlierAttachments = (retainEarlier ? previous.attachments : []).filter(
    (attachment) => {
      const { fieldKey } = attachment;
      if (!unobservedStep(fieldKey)) return false;
      // A later step can replace the résumé with another format in a
      // differently named field. Do not resurrect the earlier version.
      if (
        resumeDocumentReference(attachment.documentId) &&
        current.attachments.some(
          (entry) =>
            !entry.retained && resumeDocumentReference(entry.documentId),
        )
      )
        return false;
      if (reviewStepKey(fieldKey) !== null) {
        const key = attachmentKey(previous, attachment);
        return (
          !observedPeers.some(
            (peer) =>
              reviewQuestionKey(peer.fieldKey, peer.label, observedPeers) ===
              key,
          ) &&
          !current.attachments.some(
            (entry) => attachmentKey(current, entry) === key,
          )
        );
      }
      // Legacy cards can name a file field without identifying its screen.
      if (fieldKey && current.observedFieldKeys?.includes(fieldKey))
        return false;
      if (
        current.attachments.some(
          (entry) =>
            entry.field === attachment.field ||
            (fieldKey && entry.fieldKey === fieldKey),
        )
      )
        return false;
      return (
        previous.pageUrl?.split(/[?#]/u)[0] !==
          current.pageUrl?.split(/[?#]/u)[0] ||
        !observedPeers.some(
          ({ fieldKey, label }) =>
            fieldKey.split("|")[2]?.startsWith("field:file:") &&
            normalizeFormQuestionPrompt(label) ===
              normalizeFormQuestionPrompt(attachment.field),
        )
      );
    },
  );
  return earlierAttachments;
}

export function mergeReviewAttachments(
  previous: ApplicationReviewCard,
  current: ApplicationReviewCard,
  earlierAttachments: ReturnType<typeof readEarlierAttachments>,
) {
  const mergedAttachments = [
    ...new Map(
      [...earlierAttachments, ...current.attachments].map((attachment) => [
        attachmentKey(
          earlierAttachments.includes(attachment) ? previous : current,
          attachment,
        ),
        attachment,
      ]),
    ).values(),
  ].filter(
    (entry, index, all) =>
      all.findLastIndex(
        (candidate) =>
          (candidate.fieldKey === entry.fieldKey ||
            ((candidate.fieldKey?.split("|").length ?? 0) < 4 &&
              (entry.fieldKey?.split("|").length ?? 0) < 4)) &&
          candidate.field === entry.field &&
          candidate.fileName === entry.fileName,
      ) === index,
  );
  return mergedAttachments;
}
