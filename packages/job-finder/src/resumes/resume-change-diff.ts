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

const MAX_REASON_TERMS = 3;

function normalizeCompare(value: string | null | undefined): string {
  return (value ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/gu, " ")
    .trim();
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

function makeTailorRef(
  sourceId: string,
  snippet: string,
): ResumeDraftSourceRef {
  return {
    id: `meta:${sourceId}`,
    sourceKind: "job",
    sourceId,
    snippet: snippet.trim(),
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
  const trimmed = note.trim();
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

/** A targeted revision keeps the original comparison, even when the profile
 * has since changed. Only the pending instruction becomes the applied note. */
export function recordAppliedRevision(
  draft: ResumeDraft,
  note: string,
): ResumeDraft {
  return {
    ...draft,
    sections: draft.sections.map((section, index) => {
      const sourceRefs = section.sourceRefs.filter(
        (ref) =>
          ref.sourceId !== TAILOR_REWRITE_NOTE_SOURCE_ID &&
          ref.sourceId !== TAILOR_APPLIED_NOTE_SOURCE_ID,
      );
      if (index === 0 && note.trim())
        sourceRefs.push(makeTailorRef(TAILOR_APPLIED_NOTE_SOURCE_ID, note));
      return { ...section, sourceRefs };
    }),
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
  const cleanNote = rewriteNote?.trim();
  const domainVocabulary = uniqueCaseInsensitive(job.keySkills ?? []);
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
    `Choose the strongest accomplishments for ${roleLabel}. Open with the best evidence of doing the work this employer needs done. Let the lead bullets add detail about how the person did it.`,
    "Keep decisive qualifications and exact language proficiencies unambiguous, separate career-wide tenure from narrower tool or role durations, keep visible experience chronology consistent with the summary's years-of-experience claim (do not prune an earlier role leaving an unexplained multi-year gap after graduation while still claiming those years), use consistent implied-first-person English resume voice (no 'I' and no third-person '-s' verbs, with past tense for every ended role and every completed build or project with achieved metrics, and no internal review words like 'recorded' or 'proposed' in public text), preserve distinct prior achievements and hard numbers with natural grammar when tightening, and keep real metrics and scale figures strictly attached to the recorded actions and stack that produced them rather than newly proposed frameworks. Avoid overreaching a target-role headline on a career pivot unless the candidate's approved profile or selected mode framing supports it. Cut repetition before cutting evidence.",
    "Order core and additional skills with the posting's own technologies first, followed only by candidate skills relevant to this posting, with clean resume capitalization. Explain a proposed extension on the skill itself and on any prose line using it. Keep the work in each employer's own industry when demonstrating transferable skills.",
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

/** Describe an observable difference only. The writer's actual links
 * to the listing and source material live in writerReview. */
function buildTextChangeReason(
  text: string,
  postingTerms: readonly string[],
): string {
  const named = postingTerms
    .filter((term) => termAppearsInText(text, term))
    .slice(0, MAX_REASON_TERMS);
  return named.length
    ? `Also in the listing: ${named.join(", ")}.`
    : "Wording changed.";
}

function baseBulletText(
  bullet: ResumeDraftBullet,
  baseBullets: readonly string[],
  profileRecordId: string | null,
): string {
  const linked = baseBullets.filter((_, index) =>
    bullet.sourceRefs.some(
      (ref) =>
        ref.sourceKind === "profile" &&
        ref.sourceId === `experience:${profileRecordId}:achievement:${index}`,
    ),
  );
  return linked.length
    ? linked.join("\n")
    : (baseBullets.find(
        (text) => normalizeCompare(text) === normalizeCompare(bullet.text),
      ) ?? "");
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
  const rewriteNote = input.rewriteNote?.trim();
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
    const baseEntrySummary = baseProject
      ? (baseDraft?.sections
          .find((section) => section.kind === "projects")
          ?.entries.find(
            (item) => item.profileRecordId === entry.profileRecordId,
          )
          ?.summary?.trim() ?? "")
      : (baseExp?.summary?.trim() ?? "");
    const baseBullets = baseExp?.achievements ?? [];

    const extraEntryRefs: ResumeDraftSourceRef[] = [];
    if (baseEntrySummary) {
      extraEntryRefs.push(
        makeTailorRef(`${TAILOR_BASE_PREFIX}entry_summary`, baseEntrySummary),
      );
    }
    if (!entry.included && (baseExp || baseProject)) {
      extraEntryRefs.push(
        makeTailorRef(
          `${TAILOR_REASON_PREFIX}entry`,
          "Hidden from this resume.",
        ),
      );
    } else if (
      entry.summary?.trim() &&
      normalizeCompare(entry.summary) !== normalizeCompare(baseEntrySummary)
    ) {
      extraEntryRefs.push(
        makeTailorRef(
          `${TAILOR_REASON_PREFIX}entry`,
          buildTextChangeReason(entry.summary, postingTerms),
        ),
      );
    }

    const bullets = entry.bullets.map((bullet): ResumeDraftBullet => {
      const cleanBulletRefs = stripTailorMetadataRefs(bullet.sourceRefs);
      const matched = baseBulletText(
        bullet,
        baseBullets,
        entry.profileRecordId,
      );
      const extraBulletRefs: ResumeDraftSourceRef[] = [];
      if (matched) {
        extraBulletRefs.push(
          makeTailorRef(`${TAILOR_BASE_PREFIX}bullet`, matched),
        );
      }
      if (!bullet.included) {
        extraBulletRefs.push(
          makeTailorRef(
            `${TAILOR_REASON_PREFIX}bullet`,
            "Hidden from this resume.",
          ),
        );
      } else if (
        !matched ||
        normalizeCompare(bullet.text) !== normalizeCompare(matched)
      ) {
        extraBulletRefs.push(
          makeTailorRef(
            `${TAILOR_REASON_PREFIX}bullet`,
            buildTextChangeReason(bullet.text, postingTerms),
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
      if (baseHeadline) {
        extraRefs.push(
          makeTailorRef(`${TAILOR_BASE_PREFIX}headline`, baseHeadline),
        );
      }
      if (headlineChanged) {
        extraRefs.push(
          makeTailorRef(`${TAILOR_REASON_PREFIX}headline`, "Headline changed."),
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
            buildTextChangeReason(tailoredSummary, postingTerms),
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
            JSON.stringify(baseSkills),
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
          parts.push(`added ${shown}${more}`);
        } else if (reordered) {
          const top = visibleSkills.slice(0, MAX_REASON_TERMS).join(", ");
          parts.push(`moved ${top} to the front for ${roleTitle}`);
        }
        if (trimmed.length > 0) {
          parts.push(
            `trimmed ${trimmed.length} ${trimmed.length === 1 ? "skill" : "skills"}`,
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
