import type {
  CandidateProfile,
  ResumeDraft,
  ResumeDraftBullet,
  ResumeDraftEntry,
  ResumeDraftSection,
  ResumeDraftSourceRef,
  SavedJob,
} from "@nestor/contracts";

/**
 * Namespaced `sourceRefs` stored inside `resumes.draft_json` so per-edit change
 * reasons, base-profile snapshots, and user rewrite notes persist cleanly across
 * restarts and IPC without altering DB schemas or contracts. Every ref uses
 * `sourceKind: "job"` so it is never mistaken for candidate evidence.
 */
export const TAILOR_REASON_PREFIX = "tailor_reason:";
export const TAILOR_BASE_PREFIX = "tailor_base:";
export const TAILOR_REWRITE_NOTE_SOURCE_ID = "tailor_rewrite_note";
export const TAILOR_APPLIED_NOTE_SOURCE_ID = "tailor_applied_note";

const MAX_SNAPSHOT_CHARS = 1_500;
const MAX_NOTE_CHARS = 600;
const MAX_REASON_TERMS = 3;

const STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "as",
  "at",
  "be",
  "by",
  "for",
  "from",
  "in",
  "into",
  "is",
  "of",
  "on",
  "or",
  "our",
  "the",
  "to",
  "using",
  "with",
  "your",
]);

function normalizeCompare(value: string | null | undefined): string {
  return (value ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/gu, " ")
    .trim();
}

function tokenizeCompare(value: string | null | undefined): string[] {
  return normalizeCompare(value)
    .replace(/[^a-z0-9+#./-]+/gu, " ")
    .split(/\s+/u)
    .filter((token) => token.length > 1 && !STOP_WORDS.has(token));
}

function uniqueCaseInsensitive(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

function clampSnippet(value: string, max = MAX_SNAPSHOT_CHARS): string {
  const trimmed = value.trim();
  if (trimmed.length <= max) return trimmed;
  return `${trimmed.slice(0, max - 1).trimEnd()}…`;
}

function makeTailorRef(sourceId: string, snippet: string): ResumeDraftSourceRef {
  return {
    id: `meta:${sourceId}`,
    sourceKind: "job",
    sourceId,
    snippet: clampSnippet(snippet),
  };
}

function isTailorMetadataRef(ref: ResumeDraftSourceRef): boolean {
  const id = ref.sourceId ?? "";
  return (
    id.startsWith(TAILOR_REASON_PREFIX) ||
    id.startsWith(TAILOR_BASE_PREFIX) ||
    id === TAILOR_REWRITE_NOTE_SOURCE_ID ||
    id === TAILOR_APPLIED_NOTE_SOURCE_ID
  );
}

function stripTailorMetadataRefs(
  refs: readonly ResumeDraftSourceRef[],
): ResumeDraftSourceRef[] {
  return refs.filter((ref) => !isTailorMetadataRef(ref));
}

function isLanguageSkillsSection(section: ResumeDraftSection): boolean {
  return (
    section.kind === "skills" &&
    (section.id === "section_languages" ||
      normalizeCompare(section.label).includes("language"))
  );
}

/**
 * Attaches a candidate's direct rewrite note onto the draft so the existing
 * `save_resume` + `rewrite_resume` pipeline carries it straight to the resume
 * writer (surviving restarts while queued).
 */
export function attachUserRewriteNoteToDraft(
  draft: ResumeDraft,
  note: string,
): ResumeDraft {
  const trimmed = clampSnippet(note, MAX_NOTE_CHARS);
  if (!trimmed || draft.sections.length === 0) return draft;
  return {
    ...draft,
    sections: draft.sections.map((section, index) => {
      const cleaned = section.sourceRefs.filter(
        (ref) => ref.sourceId !== TAILOR_REWRITE_NOTE_SOURCE_ID,
      );
      if (index !== 0) return { ...section, sourceRefs: cleaned };
      return {
        ...section,
        sourceRefs: [
          ...cleaned,
          makeTailorRef(TAILOR_REWRITE_NOTE_SOURCE_ID, trimmed),
        ],
      };
    }),
  };
}

/** Reads any pending candidate rewrite note persisted inside a draft. */
export function extractUserRewriteNoteFromDraft(
  draft: ResumeDraft | null | undefined,
): string | null {
  if (!draft) return null;
  for (const section of draft.sections) {
    const match = section.sourceRefs.find(
      (ref) => ref.sourceId === TAILOR_REWRITE_NOTE_SOURCE_ID,
    );
    const value = match?.snippet?.trim();
    if (value) return value;
  }
  return null;
}

/** Removes any pending rewrite note ref from a draft without touching other refs. */
export function stripPendingUserRewriteNote(draft: ResumeDraft): ResumeDraft {
  return {
    ...draft,
    sections: draft.sections.map((section) => ({
      ...section,
      sourceRefs: section.sourceRefs.filter(
        (ref) => ref.sourceId !== TAILOR_REWRITE_NOTE_SOURCE_ID,
      ),
    })),
  };
}

/**
 * Shared all-modes writing craft context passed identically across Light,
 * Tailored, and Aggressive modes (ADR 0018 compliant — zero mode branching,
 * Aggressive's permitted stretches untouched). Also forwards any direct user
 * `Regenerate with note` instruction straight to the resume writer.
 */
export function buildAllModesResumeCraftContext(
  job: Pick<
    SavedJob,
    | "title"
    | "company"
    | "keySkills"
    | "responsibilities"
    | "minimumQualifications"
    | "department"
    | "team"
  >,
  rewriteNote?: string | null,
): {
  companyNotes: string[];
  domainVocabulary: string[];
  priorityThemes: string[];
} {
  const cleanNote = rewriteNote?.trim()
    ? clampSnippet(rewriteNote, MAX_NOTE_CHARS)
    : null;
  const domainVocabulary = uniqueCaseInsensitive(job.keySkills ?? []).slice(
    0,
    16,
  );
  const roleLabel = job.title.trim() || "this role";
  const companyNotes: string[] = [];
  if (cleanNote) {
    companyNotes.push(`Direct instruction from the candidate: ${cleanNote}`);
  }
  const orgUnit = [job.department?.trim(), job.team?.trim()]
    .filter(Boolean)
    .join(" / ");
  if (orgUnit) {
    companyNotes.push(`Target group: ${orgUnit} at ${job.company}.`);
  }
  const priorityThemes: string[] = [];
  if (cleanNote) {
    priorityThemes.push(
      `Highest-priority candidate rewrite instruction: ${cleanNote}`,
    );
  }
  priorityThemes.push(
    `Open the summary and lead each role's strongest bullets with concrete outcomes directly relevant to ${roleLabel}.`,
    "State each metric and deliverable once; avoid repeating the same figure across both the summary and experience bullets.",
    "Order core and additional skills with the posting's own technologies first, followed only by candidate skills relevant to this posting.",
  );
  return {
    companyNotes,
    domainVocabulary,
    priorityThemes,
  };
}

function collectPostingTerms(job: SavedJob): string[] {
  return uniqueCaseInsensitive([
    ...(job.keySkills ?? []),
    ...(job.keywordSignals?.map((signal) => signal.label) ?? []),
  ]).filter((term) => term.length >= 2 && term.length <= 40);
}

function termAppearsInText(text: string, term: string): boolean {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  return new RegExp(`(^|[^a-z0-9])${escaped}(?![a-z0-9])`, "iu").test(text);
}

function newlySurfacedTerms(
  tailoredText: string,
  baseText: string,
  postingTerms: readonly string[],
): string[] {
  return postingTerms
    .filter(
      (term) =>
        termAppearsInText(tailoredText, term) &&
        !termAppearsInText(baseText, term),
    )
    .slice(0, MAX_REASON_TERMS);
}

function emphasizedPostingTerms(
  tailoredText: string,
  postingTerms: readonly string[],
): string[] {
  return postingTerms
    .filter((term) => termAppearsInText(tailoredText, term))
    .slice(0, MAX_REASON_TERMS);
}

function hasNumber(value: string): boolean {
  return /\d/u.test(value);
}

function noteOverlap(note: string | null, text: string): boolean {
  if (!note) return false;
  const noteTokens = tokenizeCompare(note);
  if (noteTokens.length === 0) return false;
  const textTokens = new Set(tokenizeCompare(text));
  return noteTokens.some((token) => token.length >= 3 && textTokens.has(token));
}

function buildTextChangeReason(input: {
  kind: "summary" | "entry_summary" | "bullet";
  baseText: string;
  tailoredText: string;
  postingTerms: readonly string[];
  roleTitle: string;
  rewriteNote: string | null;
}): string {
  const { kind, baseText, tailoredText, postingTerms, roleTitle, rewriteNote } =
    input;
  const addedTerms = newlySurfacedTerms(tailoredText, baseText, postingTerms);
  const matchingTerms =
    addedTerms.length > 0
      ? addedTerms
      : emphasizedPostingTerms(tailoredText, postingTerms);
  const keptMetric =
    hasNumber(baseText) && hasNumber(tailoredText) && kind === "bullet";
  const tightened =
    baseText.trim().length > 0 &&
    tailoredText.trim().length < baseText.trim().length * 0.85;
  const matchesNote = noteOverlap(rewriteNote, tailoredText);

  if (addedTerms.length > 0) {
    const termsText = addedTerms.join(", ");
    if (kind === "summary") {
      return `Aligned opening with ${roleTitle} and surfaced ${termsText}.`;
    }
    return keptMetric
      ? `Tailored around ${termsText} while keeping your quantified result.`
      : `Tailored around ${termsText} for ${roleTitle}.`;
  }
  if (matchesNote && rewriteNote) {
    return `Updated per your note: "${clampSnippet(rewriteNote, 90)}".`;
  }
  if (tightened) {
    return matchingTerms.length > 0
      ? `Tightened wording while foregrounding ${matchingTerms.join(", ")}.`
      : "Tightened wording for clarity and page fit.";
  }
  if (!baseText.trim()) {
    return matchingTerms.length > 0
      ? `Added to highlight ${matchingTerms.join(", ")} for ${roleTitle}.`
      : `Added to connect your saved record to ${roleTitle}.`;
  }
  if (kind === "summary") {
    return matchingTerms.length > 0
      ? `Reframed summary around ${matchingTerms.join(", ")} for ${roleTitle}.`
      : `Reframed opening around ${roleTitle} priorities.`;
  }
  return matchingTerms.length > 0
    ? `Reframed around ${matchingTerms.join(", ")} for ${roleTitle}.`
    : `Reframed to match ${roleTitle} priorities.`;
}

function matchBaseBullet(
  bullet: ResumeDraftBullet,
  baseBullets: readonly string[],
  profileRecordId: string | null,
  usedIndices: Set<number>,
): { text: string; index: number } | null {
  if (baseBullets.length === 0) return null;

  // 1. Exact achievement reference recorded on the bullet by the writer.
  if (profileRecordId) {
    const prefix = `experience:${profileRecordId}:achievement:`;
    for (const ref of bullet.sourceRefs) {
      if (ref.sourceId?.startsWith(prefix)) {
        const idx = Number(ref.sourceId.slice(prefix.length));
        if (Number.isInteger(idx) && idx >= 0 && idx < baseBullets.length) {
          usedIndices.add(idx);
          return { text: baseBullets[idx]!, index: idx };
        }
      }
    }
  }

  // 2. Exact normalized text match.
  const normBullet = normalizeCompare(bullet.text);
  for (let i = 0; i < baseBullets.length; i += 1) {
    if (usedIndices.has(i)) continue;
    if (normalizeCompare(baseBullets[i]) === normBullet) {
      usedIndices.add(i);
      return { text: baseBullets[i]!, index: i };
    }
  }

  // 3. Best token overlap match with unused base bullets.
  const bulletTokens = new Set(tokenizeCompare(bullet.text));
  if (bulletTokens.size === 0) return null;
  let bestIdx = -1;
  let bestScore = 0;
  for (let i = 0; i < baseBullets.length; i += 1) {
    if (usedIndices.has(i)) continue;
    const candidateTokens = new Set(tokenizeCompare(baseBullets[i]));
    if (candidateTokens.size === 0) continue;
    let shared = 0;
    for (const token of bulletTokens) {
      if (candidateTokens.has(token)) shared += 1;
    }
    const denominator = Math.min(bulletTokens.size, candidateTokens.size);
    const score = shared / denominator;
    if (score >= 0.35 && score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }
  if (bestIdx >= 0) {
    usedIndices.add(bestIdx);
    return { text: baseBullets[bestIdx]!, index: bestIdx };
  }
  return null;
}

function collectBaseProfileSkills(
  profile: CandidateProfile,
  baseDraft?: ResumeDraft | null,
): string[] {
  const fromDraft =
    baseDraft?.sections
      .filter(
        (section) =>
          (section.kind === "skills" || section.kind === "keywords") &&
          !isLanguageSkillsSection(section),
      )
      .flatMap((section) =>
        section.bullets
          .filter((bullet) => bullet.included)
          .map((bullet) => bullet.text),
      ) ?? [];
  return uniqueCaseInsensitive([
    ...profile.skills,
    ...profile.skillGroups.coreSkills,
    ...profile.skillGroups.tools,
    ...profile.skillGroups.languagesAndFrameworks,
    ...fromDraft,
  ]);
}

function resolveBaseProfileHeadline(profile: CandidateProfile): string {
  const own = profile.headline?.trim();
  if (own) return own;
  const current =
    profile.experiences.find((entry) => !entry.isDraft && entry.isCurrent) ??
    profile.experiences.find((entry) => !entry.isDraft);
  return current?.title?.trim() ?? "";
}

function resolveBaseProfileSummary(
  profile: CandidateProfile,
  baseDraft?: ResumeDraft | null,
): string {
  const draftSummary = baseDraft?.sections
    .find((section) => section.kind === "summary")
    ?.text?.trim();
  return (
    profile.summary?.trim() ||
    profile.professionalSummary.fullSummary?.trim() ||
    profile.professionalSummary.shortValueProposition?.trim() ||
    draftSummary ||
    ""
  );
}

/**
 * Annotates a freshly written draft with deterministic base-profile snapshots
 * and crisp 1-line per-edit change reasons across every mode identically
 * (Light, Tailored, Aggressive — ADR 0018 & ADR 0079 compliant, zero extra
 * model calls). Stored in `section/entry/bullet.sourceRefs` so it persists
 * directly inside `resumes.draft_json`.
 */
export function annotateDraftWithChangeReasons(input: {
  draft: ResumeDraft;
  baseDraft?: ResumeDraft | null;
  profile: CandidateProfile;
  job: SavedJob;
  rewriteNote?: string | null;
}): ResumeDraft {
  const { draft, baseDraft, profile, job } = input;
  const rewriteNote = input.rewriteNote?.trim()
    ? clampSnippet(input.rewriteNote, MAX_NOTE_CHARS)
    : null;
  const postingTerms = collectPostingTerms(job);
  const roleTitle = job.title.trim() || "this role";
  const baseHeadline = resolveBaseProfileHeadline(profile);
  const tailoredHeadline = draft.identity?.headline?.trim() ?? "";
  const headlineChanged =
    Boolean(tailoredHeadline) &&
    normalizeCompare(tailoredHeadline) !== normalizeCompare(baseHeadline);
  const baseSummary = resolveBaseProfileSummary(profile, baseDraft);
  const baseSkills = collectBaseProfileSkills(profile, baseDraft);
  const baseSkillKeys = new Set(baseSkills.map((s) => s.toLowerCase()));

  const experienceById = new Map(
    profile.experiences.map((experience) => [experience.id, experience]),
  );
  const projectById = new Map(
    profile.projects.map((project) => [project.id, project]),
  );

  const annotateEntry = (
    entry: ResumeDraftEntry,
    sectionKind: ResumeDraftSection["kind"],
  ): ResumeDraftEntry => {
    const cleanEntryRefs = stripTailorMetadataRefs(entry.sourceRefs);
    const baseExp =
      sectionKind === "experience" && entry.profileRecordId
        ? experienceById.get(entry.profileRecordId)
        : undefined;
    const baseProject =
      sectionKind === "projects" && entry.profileRecordId
        ? projectById.get(entry.profileRecordId)
        : undefined;
    const baseEntrySummary =
      (baseExp?.summary ?? baseProject?.summary ?? "")?.trim() ?? "";
    const baseBullets = baseExp?.achievements ?? [];

    const extraEntryRefs: ResumeDraftSourceRef[] = [];
    if (!entry.included && (baseExp || baseProject)) {
      extraEntryRefs.push(
        makeTailorRef(
          `${TAILOR_REASON_PREFIX}entry`,
          `Hidden to keep focus on roles most relevant to ${roleTitle}.`,
        ),
      );
    } else if (
      entry.summary?.trim() &&
      normalizeCompare(entry.summary) !== normalizeCompare(baseEntrySummary)
    ) {
      if (baseEntrySummary) {
        extraEntryRefs.push(
          makeTailorRef(`${TAILOR_BASE_PREFIX}entry_summary`, baseEntrySummary),
        );
      }
      extraEntryRefs.push(
        makeTailorRef(
          `${TAILOR_REASON_PREFIX}entry`,
          buildTextChangeReason({
            kind: "entry_summary",
            baseText: baseEntrySummary,
            tailoredText: entry.summary.trim(),
            postingTerms,
            roleTitle,
            rewriteNote,
          }),
        ),
      );
    }

    const usedIndices = new Set<number>();
    const bullets = entry.bullets.map((bullet): ResumeDraftBullet => {
      const cleanBulletRefs = stripTailorMetadataRefs(bullet.sourceRefs);
      const matched = matchBaseBullet(
        bullet,
        baseBullets,
        entry.profileRecordId,
        usedIndices,
      );
      const extraBulletRefs: ResumeDraftSourceRef[] = [];
      if (matched) {
        extraBulletRefs.push(
          makeTailorRef(`${TAILOR_BASE_PREFIX}bullet`, matched.text),
        );
      }
      if (!bullet.included) {
        extraBulletRefs.push(
          makeTailorRef(
            `${TAILOR_REASON_PREFIX}bullet`,
            "Hidden to stay concise and fit the page target.",
          ),
        );
      } else if (
        !matched ||
        normalizeCompare(bullet.text) !== normalizeCompare(matched.text)
      ) {
        extraBulletRefs.push(
          makeTailorRef(
            `${TAILOR_REASON_PREFIX}bullet`,
            buildTextChangeReason({
              kind: "bullet",
              baseText: matched?.text ?? "",
              tailoredText: bullet.text.trim(),
              postingTerms,
              roleTitle,
              rewriteNote,
            }),
          ),
        );
      }
      return {
        ...bullet,
        sourceRefs: [...cleanBulletRefs, ...extraBulletRefs],
      };
    });

    return {
      ...entry,
      sourceRefs: [...cleanEntryRefs, ...extraEntryRefs],
      bullets,
    };
  };

  const allSkillsSections = draft.sections.filter(
    (section) =>
      (section.kind === "skills" || section.kind === "keywords") &&
      !isLanguageSkillsSection(section),
  );
  const allVisibleSkills = uniqueCaseInsensitive(
    allSkillsSections
      .filter((section) => section.included)
      .flatMap((section) =>
        section.bullets
          .filter((bullet) => bullet.included)
          .map((bullet) => bullet.text),
      ),
  );

  function serializeBoundedSkillsList(
    skills: readonly string[],
    maxChars = 1_400,
  ): string {
    const kept: string[] = [];
    for (const skill of skills.slice(0, 60)) {
      const candidate = JSON.stringify([...kept, skill]);
      if (candidate.length > maxChars) break;
      kept.push(skill);
    }
    return JSON.stringify(kept);
  }

  let skillsAnnotated = false;
  const sections = draft.sections.map((section, index): ResumeDraftSection => {
    const cleanRefs = stripTailorMetadataRefs(section.sourceRefs);
    const extraRefs: ResumeDraftSourceRef[] = [];

    if (index === 0) {
      if (rewriteNote) {
        extraRefs.push(
          makeTailorRef(TAILOR_APPLIED_NOTE_SOURCE_ID, rewriteNote),
        );
      }
      if (headlineChanged) {
        if (baseHeadline) {
          extraRefs.push(
            makeTailorRef(`${TAILOR_BASE_PREFIX}headline`, baseHeadline),
          );
        }
        extraRefs.push(
          makeTailorRef(
            `${TAILOR_REASON_PREFIX}headline`,
            noteOverlap(rewriteNote, tailoredHeadline) && rewriteNote
              ? `Updated headline per your note: "${clampSnippet(rewriteNote, 80)}".`
              : `Aligned headline with ${roleTitle}.`,
          ),
        );
      }
    }

    if (section.kind === "summary") {
      const tailoredSummary = section.text?.trim() ?? "";
      if (baseSummary) {
        extraRefs.push(
          makeTailorRef(`${TAILOR_BASE_PREFIX}summary`, baseSummary),
        );
      }
      if (
        tailoredSummary &&
        normalizeCompare(tailoredSummary) !== normalizeCompare(baseSummary)
      ) {
        extraRefs.push(
          makeTailorRef(
            `${TAILOR_REASON_PREFIX}summary`,
            buildTextChangeReason({
              kind: "summary",
              baseText: baseSummary,
              tailoredText: tailoredSummary,
              postingTerms,
              roleTitle,
              rewriteNote,
            }),
          ),
        );
      }
    }

    if (
      !skillsAnnotated &&
      (section.kind === "skills" || section.kind === "keywords") &&
      !isLanguageSkillsSection(section)
    ) {
      skillsAnnotated = true;
      const visibleSkills = allVisibleSkills;
      const visibleKeys = new Set(visibleSkills.map((s) => s.toLowerCase()));
      const added = visibleSkills.filter(
        (skill) => !baseSkillKeys.has(skill.toLowerCase()),
      );
      const trimmed = baseSkills.filter(
        (skill) => !visibleKeys.has(skill.toLowerCase()),
      );
      const reordered =
        added.length === 0 &&
        trimmed.length === 0 &&
        visibleSkills.some(
          (skill, idx) =>
            baseSkills[idx]?.toLowerCase() !== skill.toLowerCase(),
        );
      if (baseSkills.length > 0) {
        extraRefs.push(
          makeTailorRef(
            `${TAILOR_BASE_PREFIX}skills`,
            serializeBoundedSkillsList(baseSkills),
          ),
        );
      }
      if (added.length > 0 || trimmed.length > 0 || reordered) {
        const parts: string[] = [];
        if (added.length > 0) {
          const shown = added.slice(0, MAX_REASON_TERMS).join(", ");
          const more =
            added.length > MAX_REASON_TERMS
              ? ` +${added.length - MAX_REASON_TERMS} more`
              : "";
          parts.push(`added ${shown}${more} from the posting`);
        } else if (reordered) {
          const top = visibleSkills.slice(0, MAX_REASON_TERMS).join(", ");
          parts.push(`moved ${top} to the front for ${roleTitle}`);
        }
        if (trimmed.length > 0) {
          parts.push(
            `trimmed ${trimmed.length} lower-priority ${trimmed.length === 1 ? "skill" : "skills"}`,
          );
        }
        const sentence = parts.join(" and ");
        extraRefs.push(
          makeTailorRef(
            `${TAILOR_REASON_PREFIX}skills`,
            `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}.`,
          ),
        );
      }
    }

    return {
      ...section,
      sourceRefs: [...cleanRefs, ...extraRefs],
      entries:
        section.kind === "experience" || section.kind === "projects"
          ? section.entries.map((entry) => annotateEntry(entry, section.kind))
          : section.entries,
    };
  });

  return {
    ...draft,
    sections,
  };
}
