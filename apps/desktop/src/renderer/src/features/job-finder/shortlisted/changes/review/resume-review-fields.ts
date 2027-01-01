import type { ResumeDraftEntry } from "@nestor/contracts";
import {
  isCandidateProfile,
  resolveProfileSummary,
} from "../diff/resume-diff-profile";
import type { CandidateProfile, ResumeDraft } from "@nestor/contracts";
import { type ResumeBaseProfile } from "../diff/resume-diff-types";

const IDENTITY_FIELD_LABELS: Record<string, string> = {
  fullName: "Name",
  headline: "Headline",
  location: "Location",
  email: "Email",
  phone: "Phone",
  portfolioUrl: "Portfolio link",
  linkedinUrl: "LinkedIn link",
  githubUrl: "GitHub link",
  personalWebsiteUrl: "Website link",
  additionalLinks: "Links",
};

const ENTRY_FIELD_LABELS: Record<string, string> = {
  title: "Title",
  subtitle: "Subtitle",
  location: "Location",
  dateRange: "Dates",
  startDate: "Start date",
  endDate: "End date",
  isCurrent: "Current role",
  summary: "Role summary",
  label: "Heading",
  text: "Text",
};

function decodeTargetSegment(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Turns an internal id fragment ("exp_1", "section_languages") into words. */
function humanizeIdSegment(value: string): string {
  const cleaned = decodeTargetSegment(value)
    .replace(/^(section|entry|bullet)[_-]/i, "")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_:.-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "Item";
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

function bulletPosition(
  bullets: ReadonlyArray<{ id: string }>,
  bulletId: string,
): string {
  const index = bullets.findIndex((bullet) => bullet.id === bulletId);
  return index >= 0 ? `Bullet ${index + 1}` : "Bullet";
}

/**
 * Human label for a writer field id. Accepts both the legacy ids
 * ("headline", "<sectionId>:text", bullet ids) and the preview target ids
 * ("identity:headline", "section:<id>:text", "entry:<s>:<e>:bullet:<b>").
 * Never returns a colon-delimited internal key.
 */
export function revisionLabel(draft: ResumeDraft, fieldId: string): string {
  if (fieldId === "headline") return "Headline";
  const parts = fieldId.split(":");
  if (parts[0] === "identity" && parts.length === 2) {
    return (
      IDENTITY_FIELD_LABELS[parts[1] ?? ""] ?? humanizeIdSegment(parts[1] ?? "")
    );
  }
  if (parts[0] === "section" && parts.length >= 3) {
    const sectionId = decodeTargetSegment(parts[1] ?? "");
    const section = draft.sections.find((item) => item.id === sectionId);
    const sectionName = section?.label?.trim() || humanizeIdSegment(sectionId);
    if (parts[2] === "bullet" && parts[3]) {
      const bulletId = decodeTargetSegment(parts[3]);
      return section
        ? `${sectionName} · ${bulletPosition(section.bullets, bulletId)}`
        : `${sectionName} · Bullet`;
    }
    return sectionName;
  }
  if (parts[0] === "entry" && parts.length >= 4)
    return entryRevisionLabel(draft, parts);
  return legacyRevisionLabel(draft, fieldId) ?? humanizeIdSegment(fieldId);
}

function entryRevisionLabel(draft: ResumeDraft, parts: string[]) {
  const sectionId = decodeTargetSegment(parts[1] ?? "");
  const entryId = decodeTargetSegment(parts[2] ?? "");
  const section = draft.sections.find((item) => item.id === sectionId);
  const entry = section?.entries.find((item) => item.id === entryId);
  const sectionName = section?.label?.trim() || humanizeIdSegment(sectionId);
  const entryName =
    [entry?.title, entry?.subtitle]
      .map((value) => value?.trim())
      .filter(Boolean)
      .join(" · ") || humanizeIdSegment(entryId);
  let fieldName: string;
  if (parts[3] === "bullet" && parts[4]) {
    const bulletId = decodeTargetSegment(parts[4]);
    fieldName = entry ? bulletPosition(entry.bullets, bulletId) : "Bullet";
  } else {
    fieldName =
      ENTRY_FIELD_LABELS[parts[3] ?? ""] ?? humanizeIdSegment(parts[3] ?? "");
  }
  return [sectionName, entryName, fieldName].join(" · ");
}

function legacyRevisionLabel(draft: ResumeDraft, fieldId: string) {
  for (const section of draft.sections) {
    if (fieldId === `${section.id}:text` || fieldId === `${section.id}:label`)
      return section.label;
    if (section.bullets.some((bullet) => bullet.id === fieldId))
      return `${section.label} · ${bulletPosition(section.bullets, fieldId)}`;
    const entry = section.entries.find(
      (item) =>
        fieldId.startsWith(`${item.id}:`) ||
        item.bullets.some((bullet) => bullet.id === fieldId),
    );
    if (entry) {
      const base = [section.label, entry.title, entry.subtitle]
        .filter(Boolean)
        .join(" · ");
      if (entry.bullets.some((bullet) => bullet.id === fieldId))
        return `${base} · ${bulletPosition(entry.bullets, fieldId)}`;
      const field = fieldId.slice(entry.id.length + 1);
      const fieldName = ENTRY_FIELD_LABELS[field];
      return fieldName ? `${base} · ${fieldName}` : base;
    }
  }
}

export function isLanguageSkillsSection(
  section: ResumeDraft["sections"][number],
): boolean {
  return (
    section.kind === "skills" &&
    (section.id === "section_languages" ||
      section.label.trim().toLowerCase().includes("language"))
  );
}

export type ResolvedField =
  | {
      visible: true;
      kind: "headline" | "summary" | "entry_summary" | "entry_bullet" | "skill";
      text: string;
      sectionId?: string;
      entryId?: string;
      bulletId?: string;
    }
  | { visible: false; kind: null; text: "" };

/**
 * Writer review lines and revisions may name a field by its preview target id
 * ("identity:headline", "section:<id>:text", "entry:<s>:<e>:bullet:<b>").
 * The diff cards use the shorter draft ids. Map both onto the draft ids so a
 * proposal is counted and linked wherever it is shown.
 */
export function draftFieldId(fieldId: string): string {
  const parts = fieldId.split(":").map(decodeTargetSegment);
  if (parts[0] === "identity" && parts.length === 2) return parts[1] ?? fieldId;
  if (parts[0] === "section" && parts.length === 3 && parts[2] === "text")
    return `${parts[1]}:text`;
  if (parts[0] === "section" && parts.length === 3 && parts[2] === "label")
    return `${parts[1]}:label`;
  if (parts[0] === "section" && parts.length === 4 && parts[2] === "bullet")
    return parts[3] ?? fieldId;
  if (parts[0] === "entry" && parts.length === 5 && parts[3] === "bullet")
    return parts[4] ?? fieldId;
  if (parts[0] === "entry" && parts.length === 4)
    return `${parts[2]}:${parts[3]}`;
  return fieldId;
}

export function resolveCurrentField(
  draft: ResumeDraft,
  rawFieldId: string,
): ResolvedField {
  const fieldId = draftFieldId(rawFieldId);
  if (fieldId === "headline") {
    const text = draft.identity?.headline?.trim() ?? "";
    return text.length > 0
      ? { visible: true, kind: "headline", text }
      : { visible: false, kind: null, text: "" };
  }
  for (const section of draft.sections) {
    if (fieldId === `${section.id}:text`) {
      const text = section.text?.trim() ?? "";
      return section.included && text.length > 0
        ? { visible: true, kind: "summary", text, sectionId: section.id }
        : { visible: false, kind: null, text: "" };
    }
    const sectionBullet = section.bullets.find(
      (bullet) => bullet.id === fieldId,
    );
    if (sectionBullet) {
      const isSkill =
        (section.kind === "skills" || section.kind === "keywords") &&
        !isLanguageSkillsSection(section);
      return section.included && sectionBullet.included
        ? {
            visible: true,
            kind: isSkill ? "skill" : "entry_bullet",
            text: sectionBullet.text,
            sectionId: section.id,
            bulletId: sectionBullet.id,
          }
        : { visible: false, kind: null, text: "" };
    }
    const entryField = findEntryField(section, fieldId);
    if (entryField) return entryField;
  }
  return { visible: false, kind: null, text: "" };
}

function findEntryField(
  section: ResumeDraft["sections"][number],
  fieldId: string,
): ResolvedField | null {
  for (const entry of section.entries) {
    if (fieldId === `${entry.id}:summary`) {
      const text = entry.summary?.trim() ?? "";
      return section.included && entry.included && text.length > 0
        ? {
            visible: true,
            kind: "entry_summary",
            text,
            sectionId: section.id,
            entryId: entry.id,
          }
        : { visible: false, kind: null, text: "" };
    }
    const entryBullet = entry.bullets.find((bullet) => bullet.id === fieldId);
    if (entryBullet) {
      return section.included && entry.included && entryBullet.included
        ? {
            visible: true,
            kind: "entry_bullet",
            text: entryBullet.text,
            sectionId: section.id,
            entryId: entry.id,
            bulletId: entryBullet.id,
          }
        : { visible: false, kind: null, text: "" };
    }
  }
  return null;
}

export function resolveRecordedBaseText(
  draft: ResumeDraft,
  baseProfile: ResumeBaseProfile | null | undefined,
  resolved: Extract<ResolvedField, { visible: true }>,
): string | null {
  if (resolved.kind === "headline") {
    return (
      readSourceText(
        draft.sections.flatMap((section) => section.sourceRefs),
        "tailor_base:headline",
      ) ?? recordedHeadline(baseProfile)
    );
  }
  if (resolved.kind === "summary" && resolved.sectionId) {
    const section = draft.sections.find(
      (section) => section.id === resolved.sectionId,
    );
    return (
      readSourceText(section?.sourceRefs, "tailor_base:summary") ??
      (resolveProfileSummary(baseProfile) || null)
    );
  }
  if (!resolved.sectionId || !resolved.entryId) return null;
  const section = draft.sections.find(
    (section) => section.id === resolved.sectionId,
  );
  const entry = section?.entries.find((entry) => entry.id === resolved.entryId);
  if (!entry) return null;
  const profile =
    baseProfile && isCandidateProfile(baseProfile) ? baseProfile : null;
  if (resolved.kind === "entry_summary")
    return recordedEntrySummary(entry, profile);
  if (resolved.kind === "entry_bullet")
    return recordedEntryBullet(entry, profile, resolved.bulletId);
  return null;
}

function readSourceText(
  refs:
    | readonly { sourceId?: string | null; snippet?: string | null }[]
    | undefined,
  sourceId: string,
) {
  return (
    refs?.find((ref) => ref.sourceId === sourceId)?.snippet?.trim() || null
  );
}

function recordedEntrySummary(
  entry: ResumeDraftEntry,
  profile: CandidateProfile | null,
) {
  const stored = readSourceText(entry.sourceRefs, "tailor_base:entry_summary");
  if (stored) return stored;
  if (!profile || !entry.profileRecordId) return null;
  const match =
    profile.experiences.find((item) => item.id === entry.profileRecordId) ??
    profile.projects.find((item) => item.id === entry.profileRecordId);
  return match?.summary?.trim() || null;
}

function recordedEntryBullet(
  entry: ResumeDraftEntry,
  profile: CandidateProfile | null,
  bulletId: string | undefined,
) {
  const bullet = entry.bullets.find((bullet) => bullet.id === bulletId);
  if (!bullet) return null;
  const stored = readSourceText(bullet.sourceRefs, "tailor_base:bullet");
  if (stored) return stored;
  if (!profile || !entry.profileRecordId) return null;
  const experience = profile.experiences.find(
    (item) => item.id === entry.profileRecordId,
  );
  if (!experience) return null;
  const prefix = `experience:${entry.profileRecordId}:achievement:`;
  for (const ref of bullet.sourceRefs) {
    if (!ref.sourceId?.startsWith(prefix)) continue;
    const index = Number(ref.sourceId.slice(prefix.length));
    if (
      Number.isInteger(index) &&
      index >= 0 &&
      index < experience.achievements.length
    ) {
      return experience.achievements[index]?.trim() || null;
    }
  }
  return null;
}

function recordedHeadline(profile: ResumeBaseProfile | null | undefined) {
  if (!profile) return null;
  if (!isCandidateProfile(profile))
    return profile.fields.headline?.trim() || null;
  return (
    profile.headline?.trim() ||
    profile.experiences
      .find((entry) => !entry.isDraft && entry.isCurrent)
      ?.title?.trim() ||
    profile.experiences.find((entry) => !entry.isDraft)?.title?.trim() ||
    null
  );
}
