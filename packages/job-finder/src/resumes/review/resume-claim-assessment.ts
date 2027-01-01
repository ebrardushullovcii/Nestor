import {
  type ResumeDraft,
  type ResumeClaimAssessment,
  isGeneratedResumeClaimOrigin as isGeneratedResumeClaimOriginContract,
  type CandidateProfile,
} from "@nestor/contracts";
import { normalizeText } from "../../shared/job-finder-text-and-ids";
import {
  buildResumeClaimEvidenceBank,
  splitCandidateEvidence,
} from "./resume-claim-evidence";
import {
  buildCandidateSkillBank,
  skillsAreEquivalent,
  looksLikeSpokenLanguageSkillEntry,
} from "@nestor/ai-providers";
import { fnv1a32 } from "@nestor/core";

/**
 * Whether this section is the draft's core-skills list. Read from the draft
 * rather than a label match so a renamed section still counts.
 */
function isSkillsResumeSection(draft: ResumeDraft, sectionId: string): boolean {
  const section = draft.sections.find((entry) => entry.id === sectionId);
  return section?.kind === "skills" || section?.kind === "keywords";
}

function isLanguageSection(
  section: Pick<ResumeDraft["sections"][number], "kind" | "label"> & {
    id?: string;
  },
): boolean {
  return (
    section.kind === "skills" &&
    (section.id === "section_languages" ||
      normalizeText(section.label).includes("language"))
  );
}

interface ResumeClaimDescriptor {
  field: ResumeClaimAssessment["field"];
  sectionId: string;
  entryId: string | null;
  bulletId: string | null;
  text: string;
  origin: ResumeDraft["sections"][number]["origin"];
}

export function buildResumeClaimDescriptors(
  draft: ResumeDraft,
): ResumeClaimDescriptor[] {
  return draft.sections
    .filter((section) => section.included)
    .flatMap((section) => {
      const claims: ResumeClaimDescriptor[] = [];
      if (section.text?.trim()) {
        claims.push({
          field: "section_text",
          sectionId: section.id,
          entryId: null,
          bulletId: null,
          text: section.text,
          origin: section.origin,
        });
      }
      for (const bullet of section.bullets.filter((entry) => entry.included)) {
        claims.push({
          field: "section_bullet",
          sectionId: section.id,
          entryId: null,
          bulletId: bullet.id,
          text: bullet.text,
          origin: bullet.origin,
        });
      }
      for (const entry of section.entries.filter(
        (candidate) => candidate.included,
      )) {
        if (entry.summary?.trim()) {
          claims.push({
            field: "entry_summary",
            sectionId: section.id,
            entryId: entry.id,
            bulletId: null,
            text: entry.summary,
            origin: entry.origin,
          });
        }
        for (const bullet of entry.bullets.filter(
          (candidate) => candidate.included,
        )) {
          claims.push({
            field: "entry_bullet",
            sectionId: section.id,
            entryId: entry.id,
            bulletId: bullet.id,
            text: bullet.text,
            origin: bullet.origin,
          });
        }
      }
      return claims;
    });
}

export function isGeneratedResumeClaimOrigin(
  origin: ResumeDraft["sections"][number]["origin"],
): boolean {
  return isGeneratedResumeClaimOriginContract(origin);
}

function normalizeComparable(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * Mirrors the canonical classifier's own exact definition: the trimmed claim
 * appears verbatim at word boundaries inside a normalized support text. The
 * supports are normalized once: normalizing the imported resume and every
 * saved record again for each line cost about 0.1 s per resume.
 */
function createVerbatimSupportCheck(
  supportTexts: readonly string[],
): (claimText: string) => boolean {
  const supports = supportTexts.map((text) => ` ${normalizeComparable(text)} `);
  return (claimText) => {
    const normalizedClaim = normalizeComparable(claimText.trim());
    if (normalizedClaim.length === 0) return false;
    const needle = ` ${normalizedClaim} `;
    return supports.some((support) => support.includes(needle));
  };
}

/**
 * Whether a resume line is the person's own without asking anyone: a line
 * they wrote, a line that repeats their saved records or the resume they
 * imported word for word, or a skill already on their profile. These need no
 * fact check. Built once per draft.
 */
function buildPersonsOwnResumeClaimMatcher(input: {
  draft: ResumeDraft;
  profile: CandidateProfile | undefined;
}): (
  claim: Pick<ResumeClaimDescriptor, "text" | "origin" | "field" | "sectionId">,
) => boolean {
  const importedResumeText = input.profile?.baseResume.textContent ?? "";
  const evidenceTexts = buildResumeClaimEvidenceBank(input.profile).map(
    (entry) => entry.text,
  );
  const skillBank = buildCandidateSkillBank(input.profile);
  const isVerbatim = createVerbatimSupportCheck([
    importedResumeText,
    ...evidenceTexts,
  ]);
  return (claim) => {
    if (!isGeneratedResumeClaimOrigin(claim.origin)) return true;
    // Long enough that a single shared word cannot pass as the whole line.
    if (claim.text.trim().length >= 16 && isVerbatim(claim.text)) {
      return true;
    }
    // A project line joins the person's own sentences and their skill list
    // for it; each part is checked against their saved records on its own.
    const sentences = splitCandidateEvidence(claim.text, 1);
    if (
      sentences.length > 1 &&
      sentences.every((sentence) => {
        const listed = /^(?:skills used|technologies):\s*(.+?)\.?$/iu.exec(
          sentence,
        )?.[1];
        return listed
          ? listed
              .split(",")
              .map((skill) => skill.trim())
              .every((skill) =>
                skillBank.some((saved) => skillsAreEquivalent(saved, skill)),
              )
          : sentence.length >= 16 && isVerbatim(sentence);
      })
    ) {
      return true;
    }
    const section = input.draft.sections.find(
      (candidate) => candidate.id === claim.sectionId,
    );
    return (
      claim.field === "section_bullet" &&
      isSkillsResumeSection(input.draft, claim.sectionId) &&
      !isLanguageSection(section ?? { kind: "skills", label: "" }) &&
      !looksLikeSpokenLanguageSkillEntry(claim.text) &&
      skillBank.some((skill) => skillsAreEquivalent(skill, claim.text))
    );
  };
}

export function resumeClaimContentHash(text: string): string {
  return fnv1a32(normalizeText(text));
}

/**
 * How each resume line stands against the person's evidence (ADR 0041).
 *
 * Earlier drafts may have model assessments keyed by the exact wording.
 * Missing or out-of-date assessments are historical context only.
 */
export function assessResumeClaims(input: {
  draft: ResumeDraft;
  profile: CandidateProfile | undefined;
  assessedAt: string;
}): ResumeClaimAssessment[] {
  const evidenceRefById = new Map(
    buildResumeClaimEvidenceBank(input.profile).map(
      (entry) => [entry.ref.id, entry.ref] as const,
    ),
  );
  const checks = new Map(
    (input.draft.claimChecks ?? []).map(
      (check) => [check.contentHash, check] as const,
    ),
  );

  const isPersonsOwn = buildPersonsOwnResumeClaimMatcher(input);

  return buildResumeClaimDescriptors(input.draft).map((claim) => {
    const contentHash = resumeClaimContentHash(claim.text);
    const check = checks.get(contentHash) ?? null;
    const status: ResumeClaimAssessment["status"] = isPersonsOwn(claim)
      ? "exact"
      : !check
        ? "review"
        : check.verdict === "supported"
          ? "paraphrase"
          : check.verdict === "stretch"
            ? "confirm_needed"
            : "unsupported";
    const locator = [
      claim.field,
      claim.sectionId,
      claim.entryId ?? "",
      claim.bulletId ?? "",
    ].join(":");

    return {
      id: `claim_${fnv1a32(locator).replace(":", "_")}`,
      field: claim.field,
      sectionId: claim.sectionId,
      entryId: claim.entryId,
      bulletId: claim.bulletId,
      claimText: claim.text,
      claimOrigin: claim.origin,
      contentHash,
      status,
      evidenceRefs: (check?.evidenceIds ?? []).flatMap((evidenceId) => {
        const ref = evidenceRefById.get(evidenceId);
        return ref ? [ref] : [];
      }),
      verifier: "model_fact_check_v1",
      assessedAt: input.assessedAt,
    };
  });
}
