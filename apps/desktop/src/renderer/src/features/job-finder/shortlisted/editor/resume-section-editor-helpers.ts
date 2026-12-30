import type {
  ResumeDraftBullet,
  ResumeDraftEntry,
  ResumeDraftOrigin,
  ResumeDraftPatch,
  ResumeDraftSection,
} from "@nestor/contracts";

let resumeDraftPatchCounter = 0;

export function normalizeNullableText(
  value: string | null | undefined,
): string | null {
  if (value == null || value.trim() === "") {
    return null;
  }

  return value;
}

interface CreateResumeDraftPatchInput {
  anchorBulletId?: string | null;
  anchorEntryId?: string | null;
  bulletId?: string | null;
  entryId?: string | null;
  idPrefix: string;
  newBullets?: ResumeDraftBullet[] | null;
  newIncluded?: boolean | null;
  newLocked?: boolean | null;
  newText?: string | null;
  operation: ResumeDraftPatch["operation"];
  position?: ResumeDraftPatch["position"];
  sectionId: string;
}

export function createResumeDraftPatch(input: CreateResumeDraftPatchInput) {
  const {
    anchorBulletId = null,
    anchorEntryId = null,
    bulletId = null,
    entryId = null,
    idPrefix,
    newBullets = null,
    newIncluded = null,
    newLocked = null,
    newText = null,
    operation,
    position = null,
    sectionId,
  } = input;

  resumeDraftPatchCounter += 1;
  const id = `${idPrefix}_${Date.now()}_${resumeDraftPatchCounter}`;

  return {
    id,
    draftId: "",
    operation,
    targetSectionId: sectionId,
    targetEntryId: entryId,
    anchorEntryId,
    targetBulletId: bulletId,
    anchorBulletId,
    position,
    newText,
    newIncluded,
    newLocked,
    newBullets,
    appliedAt: new Date().toISOString(),
    origin: "user" as const,
    conflictReason: null,
  } satisfies ResumeDraftPatch;
}

export function updateSectionEntry(
  section: ResumeDraftSection,
  entryId: string,
  updater: (entry: ResumeDraftEntry) => ResumeDraftEntry,
) {
  return {
    ...section,
    entries: section.entries.map((entry) =>
      entry.id === entryId ? updater(entry) : entry,
    ),
  };
}

type ResumeEntryTextField =
  | "dateRange"
  | "endDate"
  | "location"
  | "startDate"
  | "subtitle"
  | "summary"
  | "title";

type ResumeEntryFieldValue = {
  [K in ResumeEntryTextField]: string | null;
} & {
  isCurrent: boolean;
};

export function updateEntryField<TField extends keyof ResumeEntryFieldValue>(
  section: ResumeDraftSection,
  entryId: string,
  field: TField,
  value: ResumeEntryFieldValue[TField],
) {
  return updateSectionEntry(section, entryId, (entry) => ({
    ...entry,
    // A translated display range belongs to the old dates. Leaving it
    // behind can even populate cleared fields again on the next read.
    ...((field === "startDate" ||
      field === "endDate" ||
      field === "isCurrent") &&
    entry[field] !== value
      ? { dateRange: null }
      : {}),
    [field]: value,
  }));
}

/**
 * Deterministic provenance transition shared by the primary inline text
 * surfaces (bullet text, entry summary, section text): identical content
 * preserves the current origin, while any deliberate rewrite of generated
 * (`ai_generated`, `assistant_edited`, `deterministic_fallback`) or imported
 * wording becomes `user_edited` so provenance always reflects the visible
 * text. Already-`user_edited` content stays `user_edited`.
 */
function resolveUserEditedOrigin(
  origin: ResumeDraftOrigin,
  materiallyChanged: boolean,
): ResumeDraftOrigin {
  if (!materiallyChanged) {
    return origin;
  }

  return "user_edited";
}

/**
 * Applies the shared provenance transition to a single bullet's text edit.
 * Unchanged text keeps the current object (and origin); IDs, locks, evidence
 * refs, and timestamps are never touched here.
 */
function applyUserBulletText(
  bullet: ResumeDraftBullet,
  text: string,
): ResumeDraftBullet {
  if (bullet.text === text) {
    return bullet;
  }

  return {
    ...bullet,
    text,
    origin: resolveUserEditedOrigin(bullet.origin, true),
  };
}

export function updateBulletText(
  section: ResumeDraftSection,
  entryId: string | null,
  original: ResumeDraftBullet,
  text: string,
) {
  // Bullets require text. Clearing a line hides its original wording so
  // Show can restore it. Typing a replacement keeps the original visibility.
  const replacement = text.trim()
    ? applyUserBulletText(original, text)
    : { ...original, included: false };
  const replace = (bullet: ResumeDraftBullet) =>
    bullet.id === original.id ? replacement : bullet;
  return entryId
    ? updateSectionEntry(section, entryId, (entry) => ({
        ...entry,
        bullets: entry.bullets.map(replace),
      }))
    : { ...section, bullets: section.bullets.map(replace) };
}

export function updateEntrySummary(
  section: ResumeDraftSection,
  entryId: string,
  summary: string | null,
) {
  return updateSectionEntry(section, entryId, (entry) => {
    if (entry.summary === summary) {
      return entry;
    }

    return {
      ...entry,
      summary,
      origin: resolveUserEditedOrigin(entry.origin, true),
    };
  });
}

export function updateSectionText(
  section: ResumeDraftSection,
  text: string | null,
) {
  if (section.text === text) {
    return section;
  }

  return {
    ...section,
    text,
    origin: resolveUserEditedOrigin(section.origin, true),
  };
}
