import type { ResumeDraftPatch } from "@nestor/contracts";
import {
  type ResumeAssistantReply,
  type ReviseResumeDraftInput,
  ResumeAssistantReplySchema,
} from "../../shared";

function createPatchId(prefix: string): string {
  return `${prefix}_${typeof crypto !== "undefined" && typeof crypto.randomUUID === "function" ? crypto.randomUUID() : `${Date.now()}_${Math.random().toString(36).slice(2, 10)}`}`;
}

export function buildDeterministicResumeAssistantReply(
  input: ReviseResumeDraftInput,
): ResumeAssistantReply {
  const lowerRequest = input.request.toLowerCase();
  const patches: ResumeDraftPatch[] = [];
  const summarySection =
    input.draft.sections.find((section) => section.kind === "summary") ?? null;
  const experienceSection =
    input.draft.sections.find((section) => section.kind === "experience") ??
    null;

  const isSummaryShorteningRequest =
    /\bshort(?:en|er)?\b.*\bsummary\b|\bsummary\b.*\bshort(?:en|er)?\b/.test(
      lowerRequest,
    );

  if (
    summarySection &&
    !summarySection.locked &&
    (lowerRequest.includes("summary") ||
      lowerRequest.includes("ats") ||
      isSummaryShorteningRequest)
  ) {
    const currentSummary =
      summarySection.text ?? `${input.job.title} alignment summary`;
    const tightenedSummary = tightenSentence(currentSummary);
    if (tightenedSummary !== currentSummary) {
      patches.push({
        id: createPatchId("assistant_patch_summary"),
        draftId: input.draft.id,
        operation: "replace_section_text",
        targetSectionId: summarySection.id,
        targetEntryId: null,
        anchorEntryId: null,
        targetBulletId: null,
        anchorBulletId: null,
        position: null,
        newText: tightenedSummary,
        newIncluded: null,
        newLocked: null,
        newBullets: null,
        appliedAt: new Date().toISOString(),
        origin: "assistant",
        conflictReason: null,
      });
    }
  }

  const isExperienceShorteningRequest =
    lowerRequest.includes("shorten") &&
    (lowerRequest.includes("experience") || lowerRequest.includes("bullet"));

  if (
    experienceSection &&
    !experienceSection.locked &&
    (lowerRequest.includes("bullet") ||
      lowerRequest.includes("experience") ||
      isExperienceShorteningRequest)
  ) {
    const ordinalPatterns = [
      "first",
      "1st",
      "second",
      "2nd",
      "third",
      "3rd",
      "fourth",
      "4th",
    ];
    const requestedOrdinalIndex = ordinalPatterns.findIndex((pattern) =>
      lowerRequest.includes(pattern),
    );
    const unlockedEntryBullets = experienceSection.entries.flatMap((entry) =>
      entry.locked
        ? []
        : entry.bullets
            .filter((bullet) => !bullet.locked)
            .map((bullet) => ({ bullet, entryId: entry.id })),
    );
    const unlockedBullets = experienceSection.bullets
      .filter((bullet) => !bullet.locked)
      .map((bullet) => ({ bullet, entryId: null as string | null }));
    const candidateBullets =
      unlockedEntryBullets.length > 0 ? unlockedEntryBullets : unlockedBullets;
    const keywordMatchedBullet =
      candidateBullets.find((item) =>
        item.bullet.text
          .toLowerCase()
          .split(/[^a-z0-9]+/)
          .filter((token) => token.length >= 3)
          .some((token) => lowerRequest.includes(token)),
      ) ?? null;
    const targetBullet =
      requestedOrdinalIndex >= 0
        ? (candidateBullets[requestedOrdinalIndex] ?? null)
        : (keywordMatchedBullet ?? candidateBullets[0] ?? null);

    if (targetBullet) {
      const tightenedBullet = tightenSentence(targetBullet.bullet.text);
      if (tightenedBullet === targetBullet.bullet.text) {
        return ResumeAssistantReplySchema.parse({
          content:
            "I could not safely turn that request into a grounded patch, so no changes were applied.",
          patches,
        });
      }

      patches.push({
        id: createPatchId("assistant_patch_bullet"),
        draftId: input.draft.id,
        operation: "update_bullet",
        targetSectionId: experienceSection.id,
        targetEntryId: targetBullet.entryId,
        anchorEntryId: null,
        targetBulletId: targetBullet.bullet.id,
        anchorBulletId: null,
        position: null,
        newText: tightenedBullet,
        newIncluded: null,
        newLocked: null,
        newBullets: null,
        appliedAt: new Date().toISOString(),
        origin: "assistant",
        conflictReason: null,
      });
    }
  }

  const content = patches.length
    ? // Grounded-ness is decided by the export gate in Job Finder, not here: the
      // provider only reports how many edits it proposed.
      `Prepared ${patches.length} proposed resume edit${patches.length === 1 ? "" : "s"} for your review.`
    : "I could not safely turn that request into a grounded patch, so no changes were applied.";

  return ResumeAssistantReplySchema.parse({
    content,
    patches,
  });
}

function tightenSentence(value: string): string {
  const normalized = value
    .replace(/\s+/g, " ")
    .replace(/\b(aligned to|tailored for|focused on)\b/gi, "for")
    .trim()
    .replace(/[.]{2,}/g, ".");

  if (normalized.length <= 240) {
    return /[.!?;]$/.test(normalized) ? normalized : `${normalized}.`;
  }

  const maximumContentLength = 239;
  const window = normalized.slice(0, maximumContentLength);
  const boundaryCandidates = [
    ...window.matchAll(/[.!?](?=\s|$)/g),
    ...window.matchAll(/[,;:](?=\s|$)/g),
    ...window.matchAll(/[—–](?=\s|$)/g),
    ...window.matchAll(/\s+(?=(?:and|but|while|whereas|which|who|that)\b)/gi),
  ]
    .map((match) => match.index)
    .filter((index): index is number => index !== undefined && index >= 55)
    .sort((left, right) => right - left);

  for (const boundaryIndex of boundaryCandidates) {
    const candidate = window
      .slice(0, boundaryIndex + 1)
      .trim()
      .replace(/[,;:—–-]+$/, "")
      .trim();

    if (
      candidate.length >= 55 &&
      !/\b(?:and|but|for|or|nor|to|with|who|which|that)$/i.test(candidate)
    ) {
      return /[.!?]$/.test(candidate) ? candidate : `${candidate}.`;
    }
  }

  // Returning the complete normalized sentence is safer than manufacturing a
  // fragment when the source contains no sentence or clause boundary.
  return /[.!?]$/.test(normalized) ? normalized : `${normalized}.`;
}
