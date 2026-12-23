import type {
  CandidateProfile,
  ResumeDraft,
  ResumeLevel,
  ResumeWriterReview,
} from "@nestor/contracts";
import {
  Check,
  Maximize2,
  Minimize2,
  Pencil,
  RotateCcw,
  Sparkles,
  X,
} from "lucide-react";
import {
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";

import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import { findSkillMentions, SkillRemovalDialog } from "./resume-skill-removal";
import {
  ProposalCardActions,
  proposalFingerprint,
  useKeptProposals,
} from "./proposal-review-controls";
import { cn } from "@renderer/lib/cn";

import {
  computeResumeBaseDiff,
  removeSkillFromDraft,
  restoreSkillInDraft,
  setBulletIncludedInDraft,
  setEntryIncludedInDraft,
  updateBulletTextInDraft,
  updateEntrySummaryInDraft,
  updateHeadlineInDraft,
  updateSummaryInDraft,
  type ResumeBaseProfile,
} from "./resume-diff";

interface InlineTextEditorProps {
  label: string;
  value: string;
  disabled: boolean;
  multiline?: boolean;
  onSave: (next: string) => void;
  onCancel: () => void;
}

function InlineTextEditor(props: InlineTextEditorProps) {
  const [text, setText] = useState(props.value);
  const commit = () => {
    const trimmed = text.trim();
    if (trimmed) props.onSave(trimmed);
    props.onCancel();
  };
  const onKeyDown = (
    event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>,
  ) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      event.stopPropagation();
      commit();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      props.onCancel();
    }
  };
  return (
    <div
      className="mt-1.5 grid gap-1.5"
      data-inline-diff-editor
      data-unsaved-text={text.trim() !== props.value.trim() ? "edited" : undefined}
    >
      {props.multiline ? (
        <textarea
          aria-label={props.label}
          autoFocus
          className="min-h-24 [field-sizing:content] w-full rounded-(--radius-field) border border-(--control-border) bg-card px-3 py-2 text-sm leading-relaxed text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
          disabled={props.disabled}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={onKeyDown}
          rows={3}
          value={text}
        />
      ) : (
        <Input
          aria-label={props.label}
          autoFocus
          className="h-9 text-sm"
          disabled={props.disabled}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={onKeyDown}
          value={text}
        />
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          disabled={props.disabled || text.trim().length === 0}
          onClick={commit}
          size="toolbar"
          type="button"
        >
          Save edit
        </Button>
        <Button
          disabled={props.disabled}
          onClick={props.onCancel}
          size="toolbar"
          type="button"
          variant="ghost"
        >
          Cancel
        </Button>
        <span className="ml-auto text-xs text-foreground-muted">
          Ctrl+Enter to save · Esc to cancel
        </span>
      </div>
    </div>
  );
}

const LONG_SOURCE_COLLAPSE_CHARS = 240;

function profileEvidencePriority(id: string): number {
  const normalized = id.replace(/^previous:/u, "");
  if (normalized === "profile:yearsExperience") return 0;
  if (/^experience:[^:]+:role$/u.test(normalized)) return 1;
  if (normalized.startsWith("language:")) return 2;
  if (
    normalized.startsWith("education:") ||
    normalized.startsWith("certification:")
  ) {
    return 3;
  }
  if (
    normalized.startsWith("experience:") ||
    normalized.startsWith("project:") ||
    normalized.startsWith("proof:")
  ) {
    return 4;
  }
  if (normalized === "profile:headline") return 5;
  if (
    normalized === "profile:summary" ||
    normalized.startsWith("profile:professionalSummary")
  ) {
    return 6;
  }
  if (
    normalized === "profile:skills" ||
    normalized.startsWith("profile:skillGroup:")
  ) {
    return 7;
  }
  if (normalized === "baseResume:text") return 9;
  return 8;
}

function sortProfileEvidenceIds(ids: readonly string[]): string[] {
  return ids
    .map((id, index) => ({ id, index, priority: profileEvidencePriority(id) }))
    .sort((a, b) => a.priority - b.priority || a.index - b.index)
    .map((entry) => entry.id);
}

function ReviewSourceGroups({
  review,
  evidenceRefs,
  jobRefs,
}: {
  review: ResumeWriterReview | undefined;
  evidenceRefs: readonly string[];
  jobRefs: readonly string[];
}) {
  const renderSourceItem = (id: string, kind: "job" | "profile") => {
    const key = kind === "job" ? `job:${id}` : id;
    const source = review?.sources.find(
      (item) =>
        item.id === key && (kind === "job" || !item.id.startsWith("job:")),
    );
    const label =
      source?.label ??
      (kind === "job" ? "Listing reference unavailable" : "Source unavailable");
    const text = source?.text ?? id;
    const isLongDocumentSource =
      (key === "job:description" ||
        key === "job:previous:description" ||
        key === "baseResume:text" ||
        key === "previous:baseResume:text") &&
      text.length > LONG_SOURCE_COLLAPSE_CHARS;
    if (isLongDocumentSource) {
      return (
        <details
          key={key}
          className="rounded border border-(--surface-panel-border)/70 bg-background/60 px-2 py-1"
          data-collapsible-source={key}
        >
          <summary className="cursor-pointer font-medium text-foreground-soft">
            {label} · Show full text
          </summary>
          <p className="mt-1 whitespace-pre-wrap leading-relaxed text-foreground">
            {text}
          </p>
        </details>
      );
    }
    return (
      <div key={key} className="grid gap-0.5">
        <span className="font-medium text-foreground-soft">{label}</span>
        <p className="whitespace-pre-wrap leading-relaxed text-foreground">
          {text}
        </p>
      </div>
    );
  };

  const orderedEvidenceRefs = sortProfileEvidenceIds(evidenceRefs);
  return (
    <div className="grid gap-2">
      <div className="grid gap-1.5" data-writer-profile-sources>
        <span className="text-xs font-semibold text-foreground-muted">
          Recorded Profile evidence
        </span>
        {orderedEvidenceRefs.length > 0 ? (
          orderedEvidenceRefs.map((id) => renderSourceItem(id, "profile"))
        ) : (
          <p className="text-foreground-muted">No Profile source cited.</p>
        )}
      </div>
      {jobRefs.length > 0 ? (
        <div
          className="grid gap-1.5 border-t border-(--surface-panel-border)/60 pt-1.5"
          data-writer-job-sources
        >
          <span className="text-xs font-semibold text-foreground-muted">
            Target listing
          </span>
          {jobRefs.map((id) => renderSourceItem(id, "job"))}
        </div>
      ) : null}
    </div>
  );
}

function WriterSources({
  review,
  fieldId,
  text,
  onRevise,
  disabled,
}: {
  review: ResumeWriterReview | undefined;
  fieldId: string;
  text: string;
  onRevise?: (text: string) => void;
  disabled: boolean;
}) {
  const line =
    review?.lines.find((item) => item.fieldId === fieldId) ??
    review?.lines.find(
      (item) => draftFieldId(item.fieldId) === draftFieldId(fieldId),
    );
  const edited = line && line.writtenText !== text;
  return (
    <div className="grid min-w-0 gap-1 text-xs">
      {line?.inferred ? (
        <div
          className="relative grid gap-0.5 py-0.5 pl-2.5 text-foreground-soft before:absolute before:inset-y-0.5 before:left-0 before:w-0.5 before:rounded-full before:bg-(--warning-text)/60"
          data-proposed-assumption={fieldId}
        >
          <div className="flex flex-wrap items-center gap-1.5 font-medium text-foreground">
            <span>Proposed assumption</span>
            {edited ? (
              <span className="font-normal text-foreground-muted">
                · Edited by you
              </span>
            ) : null}
          </div>
          {line.assumption ? (
            <p className="leading-relaxed">{line.assumption}</p>
          ) : (
            <p className="leading-relaxed">
              Proposed beyond your saved Profile facts.
            </p>
          )}
        </div>
      ) : null}
      {line ? (
        <details className="rounded-(--radius-field) bg-muted/40 px-2 py-1.5">
          <summary className="cursor-pointer font-medium text-foreground-soft">
            {edited ? "Original writer sources" : "Writer sources"}
            {line.inferred ? " · Proposed assumption" : ""}
          </summary>
          <div className="mt-2 grid gap-2">
            {edited && (
              <div>
                <span className="font-medium">Earlier wording</span>
                <p>{line.writtenText}</p>
              </div>
            )}
            <p className="text-foreground-muted">
              {line.inferred
                ? "Draft-only proposal beyond explicitly recorded Profile facts."
                : "Backed by explicitly recorded Profile facts."}
            </p>
            <ReviewSourceGroups
              review={review}
              evidenceRefs={line.evidenceRefs}
              jobRefs={line.jobRefs}
            />
          </div>
        </details>
      ) : null}
      {text && onRevise && (
        <button
          type="button"
          disabled={disabled}
          onClick={() => onRevise(text)}
          className="justify-self-start rounded py-0.5 text-foreground-soft hover:text-foreground hover:underline disabled:opacity-50"
        >
          Request a revision
        </button>
      )}
    </div>
  );
}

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
function revisionLabel(draft: ResumeDraft, fieldId: string): string {
  if (fieldId === "headline") return "Headline";
  const parts = fieldId.split(":");
  if (parts[0] === "identity" && parts.length === 2) {
    return IDENTITY_FIELD_LABELS[parts[1] ?? ""] ?? humanizeIdSegment(parts[1] ?? "");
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
  if (parts[0] === "entry" && parts.length >= 4) {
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
      fieldName = ENTRY_FIELD_LABELS[parts[3] ?? ""] ?? humanizeIdSegment(parts[3] ?? "");
    }
    return [sectionName, entryName, fieldName].join(" · ");
  }
  for (const section of draft.sections) {
    if (
      fieldId === `${section.id}:text` ||
      fieldId === `${section.id}:label`
    )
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
  return humanizeIdSegment(fieldId);
}

function isLanguageSkillsSection(
  section: ResumeDraft["sections"][number],
): boolean {
  return (
    section.kind === "skills" &&
    (section.id === "section_languages" ||
      section.label.trim().toLowerCase().includes("language"))
  );
}

type ResolvedField =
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
function draftFieldId(fieldId: string): string {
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
  if (parts[0] === "entry" && parts.length === 4) return `${parts[2]}:${parts[3]}`;
  return fieldId;
}

function resolveCurrentField(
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
  }
  return { visible: false, kind: null, text: "" };
}

function normalizeProposalCompare(value: string | null | undefined): string {
  return (value ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/gu, " ")
    .trim();
}

function isCandidateProfile(
  profile: ResumeBaseProfile,
): profile is CandidateProfile {
  return "experiences" in profile && Array.isArray(profile.experiences);
}

function resolveRecordedBaseText(
  draft: ResumeDraft,
  baseProfile: ResumeBaseProfile | null | undefined,
  resolved: Extract<ResolvedField, { visible: true }>,
): string | null {
  const fromRef = (
    refs: readonly { sourceId?: string | null; snippet?: string | null }[],
    sourceId: string,
  ) => refs.find((ref) => ref.sourceId === sourceId)?.snippet?.trim() || null;

  if (resolved.kind === "headline") {
    const stored = fromRef(
      draft.sections.flatMap((section) => section.sourceRefs),
      "tailor_base:headline",
    );
    if (stored) return stored;
    if (!baseProfile) return null;
    if (isCandidateProfile(baseProfile)) {
      return (
        baseProfile.headline?.trim() ||
        baseProfile.experiences
          .find((e) => !e.isDraft && e.isCurrent)
          ?.title?.trim() ||
        baseProfile.experiences.find((e) => !e.isDraft)?.title?.trim() ||
        null
      );
    }
    return baseProfile.fields.headline?.trim() || null;
  }

  if (resolved.kind === "summary" && resolved.sectionId) {
    const section = draft.sections.find((s) => s.id === resolved.sectionId);
    const stored = section
      ? fromRef(section.sourceRefs, "tailor_base:summary")
      : null;
    if (stored) return stored;
    if (!baseProfile) return null;
    if (isCandidateProfile(baseProfile)) {
      return (
        baseProfile.summary?.trim() ||
        baseProfile.professionalSummary?.fullSummary?.trim() ||
        baseProfile.professionalSummary?.shortValueProposition?.trim() ||
        null
      );
    }
    return (
      baseProfile.fields.summary?.trim() ||
      baseProfile.fields["professionalSummary.fullSummary"]?.trim() ||
      baseProfile.fields["professionalSummary.shortValueProposition"]?.trim() ||
      null
    );
  }

  if (
    (resolved.kind === "entry_summary" || resolved.kind === "entry_bullet") &&
    resolved.sectionId &&
    resolved.entryId
  ) {
    const section = draft.sections.find((s) => s.id === resolved.sectionId);
    const entry = section?.entries.find((e) => e.id === resolved.entryId);
    if (!entry) return null;
    if (resolved.kind === "entry_summary") {
      const stored = fromRef(entry.sourceRefs, "tailor_base:entry_summary");
      if (stored) return stored;
      if (baseProfile && isCandidateProfile(baseProfile) && entry.profileRecordId) {
        const match =
          baseProfile.experiences.find((e) => e.id === entry.profileRecordId) ??
          baseProfile.projects.find((p) => p.id === entry.profileRecordId);
        return match?.summary?.trim() || null;
      }
      return null;
    }
    const bullet = entry.bullets.find((b) => b.id === resolved.bulletId);
    if (!bullet) return null;
    const stored = fromRef(bullet.sourceRefs, "tailor_base:bullet");
    if (stored) return stored;
    if (baseProfile && isCandidateProfile(baseProfile) && entry.profileRecordId) {
      const exp = baseProfile.experiences.find(
        (e) => e.id === entry.profileRecordId,
      );
      const prefix = `experience:${entry.profileRecordId}:achievement:`;
      for (const ref of bullet.sourceRefs) {
        if (ref.sourceId?.startsWith(prefix)) {
          const idx = Number(ref.sourceId.slice(prefix.length));
          if (
            exp &&
            Number.isInteger(idx) &&
            idx >= 0 &&
            idx < exp.achievements.length
          ) {
            return exp.achievements[idx]?.trim() || null;
          }
        }
      }
    }
  }

  return null;
}

interface ActiveProposalItem {
  fieldId: string;
  kind: Exclude<ResolvedField["kind"], null>;
  label: string;
  assumption: string | null;
  text: string;
  edited: boolean;
  sectionId?: string;
  entryId?: string;
  bulletId?: string;
  evidenceRefs: string[];
  jobRefs: string[];
}

interface GroupedProposalNote {
  key: string;
  assumption: string | null;
  items: ActiveProposalItem[];
}

function groupProposalsByNote(
  items: readonly ActiveProposalItem[],
): GroupedProposalNote[] {
  const groups: GroupedProposalNote[] = [];
  const byNote = new Map<string, GroupedProposalNote>();
  for (const item of items) {
    const trimmed = item.assumption?.trim() || null;
    if (!trimmed) {
      groups.push({ key: `single:${item.fieldId}`, assumption: null, items: [item] });
      continue;
    }
    const noteKey = normalizeProposalCompare(trimmed);
    const existing = byNote.get(noteKey);
    if (existing) {
      existing.items.push(item);
    } else {
      const group: GroupedProposalNote = {
        key: `note:${noteKey}`,
        assumption: trimmed,
        items: [item],
      };
      byNote.set(noteKey, group);
      groups.push(group);
    }
  }
  return groups;
}

export function ResumeDiffPanel(props: {
  draft: ResumeDraft;
  expanded?: boolean;
  onExpandChange?: (open: boolean) => void;
  reviewActions?: ReactNode;
  level?: ResumeLevel | null;
  baseProfile?: ResumeBaseProfile | null;
  disabled: boolean;
  regenerating: boolean;
  onChange: (draft: ResumeDraft) => void;
  onRegenerateWithNote: (
    note: string,
  ) => Promise<boolean | void> | boolean | void;
  className?: string;
}) {
  const { draft, level, baseProfile, disabled, regenerating, onChange } = props;
  const diff = useMemo(
    () => computeResumeBaseDiff(draft, baseProfile),
    [draft, baseProfile],
  );
  const revision = draft.writerReview?.lastRevision;
  const hasTrackedReview = Boolean(
    draft.writerReview && draft.writerReview.lines.length > 0,
  );
  const {
    trackedProseProposals,
    trackedSkillProposals,
    recordedSkillKeys,
  } = useMemo(() => {
    const seen = new Set<string>();
    const prose: ActiveProposalItem[] = [];
    const skills: ActiveProposalItem[] = [];
    const recordedSkills = new Set<string>();
    for (const line of draft.writerReview?.lines ?? []) {
      const fieldId = draftFieldId(line.fieldId);
      if (seen.has(fieldId)) continue;
      seen.add(fieldId);
      const current = resolveCurrentField(draft, line.fieldId);
      if (!current.visible) continue;
      if (!line.inferred) {
        if (current.kind === "skill") {
          recordedSkills.add(current.text.trim().toLowerCase());
        }
        continue;
      }
      if (current.kind !== "skill") {
        const baseText = resolveRecordedBaseText(draft, baseProfile, current);
        if (
          baseText &&
          normalizeProposalCompare(current.text) ===
            normalizeProposalCompare(baseText)
        ) {
          continue;
        }
      }
      const item: ActiveProposalItem = {
        fieldId,
        kind: current.kind,
        label:
          current.kind === "skill"
            ? `Skill · ${current.text}`
            : revisionLabel(draft, line.fieldId),
        assumption: line.assumption ?? null,
        text: current.text,
        edited: current.text !== line.writtenText,
        ...(current.sectionId ? { sectionId: current.sectionId } : {}),
        ...(current.entryId ? { entryId: current.entryId } : {}),
        ...(current.bulletId ? { bulletId: current.bulletId } : {}),
        evidenceRefs: line.evidenceRefs,
        jobRefs: line.jobRefs,
      };
      if (current.kind === "skill") {
        skills.push(item);
      } else {
        prose.push(item);
      }
    }
    return {
      trackedProseProposals: prose,
      trackedSkillProposals: skills,
      recordedSkillKeys: recordedSkills,
    };
  }, [draft, baseProfile]);
  const trackedSkillKeys = useMemo(
    () =>
      new Set(
        trackedSkillProposals.map((item) => item.text.trim().toLowerCase()),
      ),
    [trackedSkillProposals],
  );
  const untrackedAddedSkills = useMemo(() => {
    if (level !== "aggressive") return [];
    return (diff.skills?.addedSkills ?? []).filter((skill) => {
      const key = skill.trim().toLowerCase();
      return !trackedSkillKeys.has(key) && !recordedSkillKeys.has(key);
    });
  }, [diff.skills, level, recordedSkillKeys, trackedSkillKeys]);
  const nonProposedAddedSkills = useMemo(() => {
    if (level === "aggressive") return [];
    return (diff.skills?.addedSkills ?? []).filter(
      (skill) => !trackedSkillKeys.has(skill.trim().toLowerCase()),
    );
  }, [diff.skills, level, trackedSkillKeys]);
  const groupedSummaryProposals = useMemo(
    () =>
      groupProposalsByNote([
        ...trackedProseProposals,
        ...trackedSkillProposals,
      ]),
    [trackedProseProposals, trackedSkillProposals],
  );
  const groupedTrackedSkillProposals = useMemo(
    () => groupProposalsByNote(trackedSkillProposals),
    [trackedSkillProposals],
  );
  const totalAssumptions =
    groupedSummaryProposals.length + untrackedAddedSkills.length;
  const { isKept, setKept } = useKeptProposals(draft.id);
  const keptCount = groupedSummaryProposals.filter((group) =>
    isKept(group.key, proposalFingerprint(group)),
  ).length;
  const showAssumptionsSummary =
    level === "aggressive" ||
    trackedProseProposals.length > 0 ||
    trackedSkillProposals.length > 0;
  const fallbackSkillsSectionId = useMemo(
    () =>
      diff.skills?.sectionId ??
      draft.sections.find(
        (section) =>
          (section.kind === "skills" || section.kind === "keywords") &&
          !isLanguageSkillsSection(section),
      )?.id ??
      null,
    [diff.skills, draft.sections],
  );
  // Titles, dates and other fields without a base comparison still have
  // citations. Show them with the revision, once per field.
  const comparedFields = new Set<string>();
  if (diff.headline) comparedFields.add("headline");
  if (diff.summary) comparedFields.add(`${diff.summary.sectionId}:text`);
  for (const group of diff.entries) {
    if (group.summaryChange) comparedFields.add(`${group.entryId}:summary`);
    for (const bullet of group.bulletChanges)
      if (bullet.kind !== "hidden") comparedFields.add(bullet.bulletId);
  }
  for (const item of trackedSkillProposals) {
    comparedFields.add(item.fieldId);
  }
  const [removal, setRemoval] = useState<{
    draft: ResumeDraft;
    skill: string;
    sectionId: string;
    matches: ReturnType<typeof findSkillMentions>;
  } | null>(null);
  const removalProps = (skill: string) => {
    const locked = draft.sections.some(
      (section) =>
        section.included &&
        (section.kind === "skills" || section.kind === "keywords") &&
        !isLanguageSkillsSection(section) &&
        section.bullets.some(
          (bullet) =>
            bullet.included &&
            (bullet.locked || section.locked) &&
            bullet.text.trim().toLowerCase() === skill.trim().toLowerCase(),
        ),
    );
    return {
      disabled: disabled || locked,
      title: locked
        ? "Unlock this skill in Edit to remove it"
        : "Remove skill and review mentions",
    };
  };
  const removeSkill = (sectionId: string, skill: string) => {
    const matches = findSkillMentions(draft, skill);
    if (matches.length) setRemoval({ draft, skill, sectionId, matches });
    else onChange(removeSkillFromDraft(draft, sectionId, skill));
  };
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [highlightedFieldId, setHighlightedFieldId] = useState<string | null>(
    null,
  );
  const [note, setNote] = useState("");
  const noteInput = useRef<HTMLTextAreaElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const editorKeyForProposal = (item: ActiveProposalItem): string | null => {
    if (item.kind === "headline") return "headline";
    if (item.kind === "summary") return "summary";
    if (item.kind === "entry_summary" && item.entryId)
      return `entry-summary:${item.entryId}`;
    if (item.kind === "entry_bullet" && item.bulletId)
      return `bullet:${item.bulletId}`;
    return null;
  };
  const jumpToProposal = (item: ActiveProposalItem, openEditor = false) => {
    const nextEditKey = openEditor ? editorKeyForProposal(item) : null;
    if (nextEditKey) setEditingKey(nextEditKey);
    setHighlightedFieldId(item.fieldId);
    const container = scrollContainerRef.current;
    if (!container) return;
    const candidates = container.querySelectorAll<HTMLElement>(
      "[data-diff-field]",
    );
    for (const node of candidates) {
      const exact = node.dataset.diffField === item.fieldId;
      const list = node.dataset.diffFields?.split(" ") ?? [];
      if (exact || list.includes(item.fieldId)) {
        node.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
        break;
      }
    }
  };
  const reviewLine = (fieldId: string, text: string) => (
    <WriterSources
      review={draft.writerReview}
      fieldId={fieldId}
      text={text}
      disabled={disabled || regenerating}
      onRevise={(passage) => {
        setNote(
          (current) =>
            `${current.trim() ? current.trim() + "\n" : ""}Revise “${passage}” — `,
        );
        noteInput.current?.focus();
      }}
    />
  );

  const submitNote = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = note.trim();
    if (!trimmed || disabled || regenerating) return;
    void Promise.resolve(props.onRegenerateWithNote(trimmed)).then((ok) => {
      if (ok !== false) setNote("");
    });
  };

  return (
    <aside
      aria-label="Changed from your base"
      className={cn(
        "@container/changes flex min-h-0 flex-col overflow-hidden rounded-(--radius-panel) border border-(--surface-panel-border) bg-card/40",
        props.className,
      )}
      data-resume-diff-panel
      onKeyDown={(event) => {
        if (event.key === "Escape" && props.expanded && !event.defaultPrevented) {
          event.preventDefault();
          event.stopPropagation();
          props.onExpandChange?.(false);
        }
      }}
    >
      {removal?.draft === draft ? (
        <SkillRemovalDialog
          {...removal}
          disabled={disabled || regenerating}
          onChange={onChange}
          onClose={() => setRemoval(null)}
        />
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-(--surface-panel-border) px-2.5 py-1.5">
        <div className="min-w-0">
          <h3 className="text-xs font-semibold tracking-tight text-foreground">
            Changed from your base
          </h3>
          <p className="text-xs text-foreground-muted">
            {diff.totalChanges === 0
              ? revision?.length
                ? "Latest edits shown below"
                : "No recorded changes"
              : `${diff.totalChanges.toLocaleString()} ${diff.totalChanges === 1 ? "change" : "changes"} in this draft${
                  totalAssumptions > 0
                    ? ` · ${totalAssumptions.toLocaleString()} proposed ${totalAssumptions === 1 ? "assumption" : "assumptions"}`
                    : ""
                }`}
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-1.5">
          {props.expanded && props.reviewActions ? props.reviewActions : null}
          {props.onExpandChange ? (
            <Button
              aria-expanded={props.expanded}
              onClick={() => props.onExpandChange?.(!props.expanded)}
              size="toolbar"
              type="button"
              variant="ghost"
            >
              {props.expanded ? <Minimize2 aria-hidden /> : <Maximize2 aria-hidden />}
              {props.expanded ? "Collapse review" : "Expand review"}
            </Button>
          ) : null}
        </div>
      </div>

      <div
        ref={scrollContainerRef}
        className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-2.5 pt-2 pb-6 text-xs [overflow-wrap:anywhere] scroll-edge-shadow"
        data-review-changes
      >
        {/* One flat section in ordinary ink: the header's amber dot and each
            unreviewed item's 2px rule carry "needs review". Amber text on an
            amber card, around a disclosure around more amber cards, read as
            a wall of warning and buried the one sentence to check. */}
        {showAssumptionsSummary ? (
          <section
            className="grid rounded-(--radius-field) border border-(--surface-panel-border) text-foreground-soft"
            data-aggressive-assumptions-summary
          >
            {!hasTrackedReview && level === "aggressive" ? (
              <div className="grid gap-0.5 px-2.5 py-2">
                <span className="flex items-center gap-1.5 font-semibold text-foreground">
                  <span
                    aria-hidden
                    className="size-1.5 shrink-0 rounded-full bg-(--warning-text)"
                  />
                  Aggressive draft — proposal notes unavailable
                </span>
                <p className="leading-relaxed">
                  This older draft has no saved per-claim proposal notes. Compare
                  it with your Profile before approving, or rewrite it to see
                  what the writer inferred.
                </p>
              </div>
            ) : (
              <div className="grid gap-0.5 px-2.5 py-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 font-semibold text-foreground">
                    {totalAssumptions > keptCount ? (
                      <span
                        aria-hidden
                        className="size-1.5 shrink-0 rounded-full bg-(--warning-text)"
                        data-assumptions-unreviewed
                      />
                    ) : null}
                    {totalAssumptions > 0
                      ? keptCount > 0 && keptCount === totalAssumptions
                        ? `All ${totalAssumptions.toLocaleString()} ${totalAssumptions === 1 ? "assumption" : "assumptions"} kept`
                        : `Proposed assumptions (${totalAssumptions.toLocaleString()})${
                            keptCount > 0
                              ? ` · ${keptCount.toLocaleString()} kept`
                              : ""
                          }`
                      : "No proposed assumptions left"}
                  </span>
                  {totalAssumptions > keptCount && !disabled ? (
                    <div className="flex items-center gap-1.5">
                      {groupedSummaryProposals.some(
                        (group) =>
                          !isKept(group.key, proposalFingerprint(group)) &&
                          group.items.some((item) =>
                            comparedFields.has(item.fieldId),
                          ),
                      ) ? (
                        <Button
                          onClick={() => {
                            const nextUnkept = groupedSummaryProposals.find(
                              (group) =>
                                !isKept(group.key, proposalFingerprint(group)),
                            );
                            const targetItem = nextUnkept?.items.find((item) =>
                              comparedFields.has(item.fieldId),
                            );
                            if (targetItem) jumpToProposal(targetItem, false);
                          }}
                          size="xs"
                          title="Jump to the next unreviewed assumption in the diff below"
                          type="button"
                          variant="ghost"
                        >
                          Next unreviewed
                        </Button>
                      ) : null}
                      {totalAssumptions >= 2 ? (
                        <Button
                          data-keep-all-assumptions
                          onClick={() => {
                            for (const group of groupedSummaryProposals) {
                              setKept(
                                group.key,
                                proposalFingerprint(group),
                                true,
                              );
                            }
                            for (const skill of untrackedAddedSkills) {
                              setKept(
                                `untracked-skill:${skill.trim().toLowerCase()}`,
                                skill.trim(),
                                true,
                              );
                            }
                          }}
                          size="xs"
                          title="Mark all proposed assumptions as kept for this draft"
                          type="button"
                          variant="outline"
                        >
                          Keep all
                        </Button>
                      ) : null}
                    </div>
                  ) : null}
                </div>
                <p className="leading-relaxed text-foreground-muted">
                  {totalAssumptions > 0
                    ? "These suggestions are never saved to your Profile. Check each place they appear."
                    : "Every proposed assumption was removed or matches your base. Review the draft before approving."}
                </p>
              </div>
            )}
            {groupedSummaryProposals.length > 0 ? (
              <ul className="grid divide-y divide-(--surface-panel-border) border-t border-(--surface-panel-border)">
                {groupedSummaryProposals.map((group) => {
                  const fingerprint = proposalFingerprint(group);
                  const kept = isKept(group.key, fingerprint);
                  const lone = group.items.length === 1 ? group.items[0] : null;
                  const skillSectionId =
                    lone?.kind === "skill"
                      ? (lone.sectionId ?? fallbackSkillsSectionId)
                      : null;
                  return (
                    <li
                      key={group.key}
                      className={cn(
                        "relative grid gap-1.5 px-2.5 py-3",
                        !kept &&
                          "before:absolute before:inset-y-2 before:left-0 before:w-0.5 before:rounded-full before:bg-(--warning-text)/60",
                      )}
                      data-proposal-kept={kept ? "true" : undefined}
                      data-shared-assumption-group={
                        group.items.length > 1 ? "true" : undefined
                      }
                    >
                      {group.assumption ? (
                        <p
                          className={cn(
                            "leading-relaxed",
                            kept ? "text-foreground-muted" : "text-foreground",
                          )}
                        >
                          {group.assumption}
                        </p>
                      ) : null}
                      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                        <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-foreground-soft">
                          {kept ? (
                            <span className="inline-flex shrink-0 items-center gap-1 font-medium text-foreground-muted">
                              <Check aria-hidden className="size-3" />
                              Kept
                            </span>
                          ) : null}
                          {group.items.map((item, idx) => {
                            const hasDiffSection = comparedFields.has(
                              item.fieldId,
                            );
                            const canInlineEdit =
                              hasDiffSection &&
                              editorKeyForProposal(item) !== null;
                            return (
                              <span
                                key={item.fieldId}
                                className="inline-flex max-w-full items-center gap-1"
                              >
                                {idx > 0 ? (
                                  <span
                                    aria-hidden
                                    className="shrink-0 text-foreground-muted"
                                  >
                                    ·
                                  </span>
                                ) : null}
                                {hasDiffSection ? (
                                  <button
                                    className="inline-flex min-h-6 min-w-0 items-center rounded px-1 py-0.5 text-left font-medium text-foreground-soft underline-offset-2 hover:bg-muted hover:text-foreground hover:underline"
                                    data-jump-to-field={item.fieldId}
                                    onClick={() => jumpToProposal(item, false)}
                                    title="Jump to this item below"
                                    type="button"
                                  >
                                    {item.label}
                                  </button>
                                ) : (
                                  <span className="min-w-0 font-medium">
                                    {item.label}
                                  </span>
                                )}
                                {canInlineEdit && !disabled ? (
                                  <button
                                    aria-label={`Edit ${item.label}`}
                                    className="inline-flex min-h-6 shrink-0 items-center gap-0.5 whitespace-nowrap [overflow-wrap:normal] rounded px-1 py-0.5 text-xs text-foreground-muted hover:bg-muted hover:text-foreground"
                                    data-edit-proposal={item.fieldId}
                                    onClick={() => jumpToProposal(item, true)}
                                    title="Jump to and edit this item"
                                    type="button"
                                  >
                                    <Pencil
                                      className="size-2.5 shrink-0"
                                      aria-hidden
                                    />
                                    Edit
                                  </button>
                                ) : null}
                                {item.edited ? (
                                  <span className="shrink-0 whitespace-nowrap font-normal text-foreground-muted">
                                    (edited)
                                  </span>
                                ) : null}
                              </span>
                            );
                          })}
                        </div>
                        <ProposalCardActions
                          disabled={disabled}
                          kept={kept}
                          labels={group.items.map((item) => item.label)}
                          onRegenerateWithNote={props.onRegenerateWithNote}
                          onToggleKept={() =>
                            setKept(group.key, fingerprint, !kept)
                          }
                          regenerating={regenerating}
                          remove={
                            lone && skillSectionId
                              ? {
                                  ...removalProps(lone.text),
                                  onRemove: () =>
                                    removeSkill(skillSectionId, lone.text),
                                }
                              : null
                          }
                        />
                      </div>
                    </li>
                  );
                })}
              </ul>
            ) : null}
            {untrackedAddedSkills.length > 0 ? (
              <div className="grid gap-0.5 border-t border-(--surface-panel-border) px-2.5 py-2">
                <span className="font-medium text-foreground">
                  Skills not in your Profile ({untrackedAddedSkills.length}):{" "}
                  {untrackedAddedSkills.join(", ")}
                </span>
                <p className="text-foreground-muted">
                  Manage these skills and review matching text in Skills below.
                </p>
              </div>
            ) : null}
          </section>
        ) : null}

        {diff.appliedNote ? (
          <div
            className="rounded-(--radius-field) border border-(--surface-panel-border) bg-muted/40 px-2.5 py-1.5 text-xs text-foreground-soft"
            data-applied-rewrite-note
          >
            <span className="font-medium text-foreground">
              Your rewrite request
            </span>{" "}
            {diff.appliedNote}
          </div>
        ) : null}

        {revision ? (
          <details
            open
            className="grid gap-2 rounded-(--radius-field) border border-(--surface-panel-border) px-2.5 py-2"
            data-last-resume-revision
          >
            <summary className="cursor-pointer font-medium text-foreground">
              Last revision ·{" "}
              {revision.length === 0
                ? "No wording changed"
                : `${revision.length} ${revision.length === 1 ? "field" : "fields"} changed`}
            </summary>
            {revision.map((edit) => (
              <div
                key={edit.fieldId}
                className="mt-2 grid gap-1 leading-relaxed"
              >
                <p className="font-medium text-foreground-soft">
                  {revisionLabel(draft, edit.fieldId)}
                </p>
                {/* Before and after read apart at a glance: the old words
                    quiet on a hairline, the new ones on the paper well with
                    the accent bar, each under its own small label. */}
                <div
                  className="grid gap-0.5 border-l-2 border-(--surface-panel-border) py-0.5 pl-2.5"
                  data-revision-before
                >
                  <span className="text-(length:--text-tiny) font-semibold text-foreground-muted">
                    Before
                  </span>
                  <p className="whitespace-pre-wrap text-foreground-soft">
                    {edit.before}
                  </p>
                </div>
                <div
                  className="grid gap-0.5 rounded-r-(--radius-small) border-l-2 border-primary-fill bg-(--surface-well) py-1 pr-2 pl-2.5"
                  data-revision-after
                >
                  <span className="text-(length:--text-tiny) font-semibold text-foreground-soft">
                    After
                  </span>
                  <p className="whitespace-pre-wrap text-foreground">
                    {edit.after}
                  </p>
                </div>
                {!comparedFields.has(draftFieldId(edit.fieldId)) && (
                  <WriterSources
                    review={draft.writerReview}
                    fieldId={edit.fieldId}
                    text={edit.after}
                    disabled={disabled}
                  />
                )}
              </div>
            ))}
          </details>
        ) : diff.appliedNote && draft.writerReview ? (
          <p className="text-foreground-soft">
            The writer composed a full resume for this request.
          </p>
        ) : null}

        {diff.totalChanges === 0 && !revision?.length ? (
          <p className="py-2 text-xs text-foreground-muted">
            No differences found in the available source text. Add a note to
            steer the next rewrite.
          </p>
        ) : null}

        {diff.headline ? (
          <section
            className={cn(
              "grid gap-1.5 rounded-(--radius-field) transition-shadow",
              highlightedFieldId === "headline" && "ring-1 ring-ring p-1.5",
            )}
            data-diff-field="headline"
            data-diff-section="headline"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-foreground-muted">
                Headline
              </span>
              <div className="flex items-center gap-1">
                <button
                  aria-label="Edit headline"
                  className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap [overflow-wrap:normal] rounded px-1.5 py-0.5 text-xs text-foreground-soft hover:bg-muted hover:text-foreground disabled:opacity-50"
                  disabled={disabled}
                  onClick={() =>
                    setEditingKey((current) =>
                      current === "headline" ? null : "headline",
                    )
                  }
                  type="button"
                >
                  <Pencil className="size-3" aria-hidden />
                  Edit
                </button>
                {diff.headline.before ? (
                  <button
                    aria-label="Use base headline"
                    className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-foreground-soft hover:bg-muted hover:text-foreground disabled:opacity-50"
                    disabled={disabled}
                    onClick={() => {
                      setEditingKey(null);
                      onChange(
                        updateHeadlineInDraft(draft, diff.headline!.before),
                      );
                    }}
                    type="button"
                  >
                    <RotateCcw className="size-3" aria-hidden />
                    Use base
                  </button>
                ) : null}
              </div>
            </div>
            {diff.headline.before ? (
              <p className="text-xs text-foreground-muted line-through decoration-foreground-muted/60">
                {diff.headline.before}
              </p>
            ) : null}
            {editingKey === "headline" ? (
              <InlineTextEditor
                disabled={disabled}
                label="Edit headline text"
                onCancel={() => setEditingKey(null)}
                onSave={(next) => onChange(updateHeadlineInDraft(draft, next))}
                value={diff.headline.after}
              />
            ) : (
              <p className="text-foreground">
                {diff.headline.after || "Headline cleared"}
              </p>
            )}
            {reviewLine("headline", diff.headline.after)}
          </section>
        ) : null}

        {diff.summary ? (
          <section
            className={cn(
              "grid gap-1.5 border-t border-(--surface-panel-border) pt-2.5 first:border-t-0 first:pt-0",
              highlightedFieldId === `${diff.summary.sectionId}:text` &&
                "rounded-(--radius-field) ring-1 ring-ring p-1.5",
            )}
            data-diff-field={`${diff.summary.sectionId}:text`}
            data-diff-section="summary"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-foreground-muted">
                Summary
              </span>
              <div className="flex items-center gap-1">
                <button
                  aria-label="Edit summary"
                  className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap [overflow-wrap:normal] rounded px-1.5 py-0.5 text-xs text-foreground-soft hover:bg-muted hover:text-foreground disabled:opacity-50"
                  disabled={disabled}
                  onClick={() =>
                    setEditingKey((current) =>
                      current === "summary" ? null : "summary",
                    )
                  }
                  type="button"
                >
                  <Pencil className="size-3" aria-hidden />
                  Edit
                </button>
                {diff.summary.before ? (
                  <button
                    aria-label="Use base summary"
                    className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-foreground-soft hover:bg-muted hover:text-foreground disabled:opacity-50"
                    disabled={disabled}
                    onClick={() => {
                      setEditingKey(null);
                      onChange(
                        updateSummaryInDraft(
                          draft,
                          diff.summary!.sectionId,
                          diff.summary!.before,
                        ),
                      );
                    }}
                    type="button"
                  >
                    <RotateCcw className="size-3" aria-hidden />
                    Use base
                  </button>
                ) : null}
              </div>
            </div>
            {diff.summary.before ? (
              <p className="rounded-(--radius-field) bg-muted/35 px-2 py-1 text-xs leading-relaxed text-foreground-muted">
                <span className="font-medium">Base:</span> {diff.summary.before}
              </p>
            ) : null}
            {editingKey === "summary" ? (
              <InlineTextEditor
                disabled={disabled}
                label="Edit summary text"
                multiline
                onCancel={() => setEditingKey(null)}
                onSave={(next) =>
                  onChange(
                    updateSummaryInDraft(draft, diff.summary!.sectionId, next),
                  )
                }
                value={diff.summary.after}
              />
            ) : (
              <p className="leading-relaxed text-foreground">
                {diff.summary.after || "Summary cleared"}
              </p>
            )}
            {reviewLine(`${diff.summary.sectionId}:text`, diff.summary.after)}
          </section>
        ) : null}

        {diff.entries.length > 0 ? (
          <section
            className="grid gap-2.5 border-t border-(--surface-panel-border) pt-2.5 first:border-t-0 first:pt-0"
            data-diff-section="experience"
          >
            <span className="text-xs font-medium text-foreground-muted">
              Experience &amp; Projects
            </span>
            {diff.entries.map((group) => (
              <div
                className="grid gap-2 rounded-(--radius-field) border border-(--surface-panel-border)/80 bg-background/50 p-2"
                key={`${group.sectionId}:${group.entryId}`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate font-medium text-foreground">
                      {group.title}
                    </p>
                    {group.subtitle ? (
                      <p className="truncate text-xs text-foreground-muted">
                        {group.subtitle}
                      </p>
                    ) : null}
                  </div>
                  {group.hidden ? (
                    <button
                      aria-label={`Restore ${group.title}`}
                      className="shrink-0 rounded px-1.5 py-0.5 text-xs text-foreground-soft hover:bg-muted hover:text-foreground disabled:opacity-50"
                      disabled={disabled}
                      onClick={() =>
                        onChange(
                          setEntryIncludedInDraft(
                            draft,
                            group.sectionId,
                            group.entryId,
                            true,
                          ),
                        )
                      }
                      type="button"
                    >
                      {group.sectionLabel === "Projects"
                        ? "Restore project"
                        : "Restore role"}
                    </button>
                  ) : null}
                </div>

                {group.hidden ? (
                  <p className="text-xs text-foreground-soft">
                    {group.hiddenReason ?? "Hidden from this tailored resume."}
                  </p>
                ) : null}

                {group.summaryChange ? (
                  <div
                    className={cn(
                      "grid gap-1 border-t border-(--surface-panel-border)/60 pt-1.5",
                      highlightedFieldId === `${group.entryId}:summary` &&
                        "rounded-(--radius-field) ring-1 ring-ring p-1.5",
                    )}
                    data-diff-field={`${group.entryId}:summary`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-xs text-foreground-muted">
                        {group.sectionLabel === "Projects"
                          ? "Project summary"
                          : "Role summary"}
                      </span>
                      <div className="flex items-center gap-1">
                        <button
                          aria-label={`Edit role summary for ${group.title}`}
                          className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap [overflow-wrap:normal] rounded px-1 py-0.5 text-xs text-foreground-soft hover:bg-muted hover:text-foreground disabled:opacity-50"
                          disabled={disabled}
                          onClick={() => {
                            const key = `entry-summary:${group.entryId}`;
                            setEditingKey((current) =>
                              current === key ? null : key,
                            );
                          }}
                          type="button"
                        >
                          <Pencil className="size-3" aria-hidden />
                          Edit
                        </button>
                        {group.summaryChange.before ? (
                          <button
                            aria-label={`Use base role summary for ${group.title}`}
                            className="inline-flex items-center gap-1 rounded px-1 py-0.5 text-xs text-foreground-soft hover:bg-muted hover:text-foreground disabled:opacity-50"
                            disabled={disabled}
                            onClick={() => {
                              setEditingKey(null);
                              onChange(
                                updateEntrySummaryInDraft(
                                  draft,
                                  group.sectionId,
                                  group.entryId,
                                  group.summaryChange!.before,
                                ),
                              );
                            }}
                            type="button"
                          >
                            <RotateCcw className="size-3" aria-hidden />
                            Use base
                          </button>
                        ) : null}
                      </div>
                    </div>
                    {group.summaryChange.before ? (
                      <p className="text-xs text-foreground-muted line-through decoration-foreground-muted/60">
                        {group.summaryChange.before}
                      </p>
                    ) : null}
                    {editingKey === `entry-summary:${group.entryId}` ? (
                      <InlineTextEditor
                        disabled={disabled}
                        label={`Edit role summary text for ${group.title}`}
                        multiline
                        onCancel={() => setEditingKey(null)}
                        onSave={(next) =>
                          onChange(
                            updateEntrySummaryInDraft(
                              draft,
                              group.sectionId,
                              group.entryId,
                              next,
                            ),
                          )
                        }
                        value={group.summaryChange.after}
                      />
                    ) : (
                      <p className="leading-relaxed text-foreground">
                        {group.summaryChange.after || "Summary cleared"}
                      </p>
                    )}
                    {reviewLine(
                      `${group.entryId}:summary`,
                      group.summaryChange.after,
                    )}
                  </div>
                ) : null}

                {group.bulletChanges.map((item) => {
                  const key = `bullet:${item.bulletId}`;
                  return (
                    <div
                      className={cn(
                        "grid gap-1 border-t border-(--surface-panel-border)/60 pt-1.5",
                        highlightedFieldId === item.bulletId &&
                          "rounded-(--radius-field) ring-1 ring-ring p-1.5",
                      )}
                      data-diff-bullet={item.bulletId}
                      data-diff-field={item.bulletId}
                      key={item.bulletId}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-xs font-medium text-foreground-muted">
                          {item.kind === "added"
                            ? "Added"
                            : item.kind === "hidden"
                              ? "Hidden"
                              : "Edited"}
                        </span>
                        <div className="flex items-center gap-1">
                          {item.kind === "hidden" ? (
                            <button
                              aria-label="Restore bullet"
                              className="inline-flex items-center gap-1 rounded px-1 py-0.5 text-xs text-foreground-soft hover:bg-muted hover:text-foreground disabled:opacity-50"
                              disabled={disabled}
                              onClick={() =>
                                onChange(
                                  setBulletIncludedInDraft(
                                    draft,
                                    item.sectionId,
                                    item.entryId,
                                    item.bulletId,
                                    true,
                                  ),
                                )
                              }
                              type="button"
                            >
                              <RotateCcw className="size-3" aria-hidden />
                              Restore
                            </button>
                          ) : (
                            <>
                              <button
                                aria-label="Edit bullet"
                                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap [overflow-wrap:normal] rounded px-1 py-0.5 text-xs text-foreground-soft hover:bg-muted hover:text-foreground disabled:opacity-50"
                                disabled={disabled}
                                onClick={() =>
                                  setEditingKey((current) =>
                                    current === key ? null : key,
                                  )
                                }
                                type="button"
                              >
                                <Pencil className="size-3" aria-hidden />
                                Edit
                              </button>
                              {item.before ? (
                                <button
                                  aria-label="Use base bullet"
                                  className="inline-flex items-center gap-1 rounded px-1 py-0.5 text-xs text-foreground-soft hover:bg-muted hover:text-foreground disabled:opacity-50"
                                  disabled={disabled}
                                  onClick={() => {
                                    setEditingKey(null);
                                    onChange(
                                      updateBulletTextInDraft(
                                        draft,
                                        item.sectionId,
                                        item.entryId,
                                        item.bulletId,
                                        item.before,
                                      ),
                                    );
                                  }}
                                  type="button"
                                >
                                  <RotateCcw className="size-3" aria-hidden />
                                  Use base
                                </button>
                              ) : (
                                <button
                                  aria-label="Hide bullet"
                                  className="inline-flex items-center gap-1 rounded px-1 py-0.5 text-xs text-foreground-soft hover:bg-muted hover:text-foreground disabled:opacity-50"
                                  disabled={disabled}
                                  onClick={() => {
                                    setEditingKey(null);
                                    onChange(
                                      setBulletIncludedInDraft(
                                        draft,
                                        item.sectionId,
                                        item.entryId,
                                        item.bulletId,
                                        false,
                                      ),
                                    );
                                  }}
                                  type="button"
                                >
                                  <X className="size-3" aria-hidden />
                                  Hide
                                </button>
                              )}
                            </>
                          )}
                        </div>
                      </div>
                      {item.before ? (
                        <p className="whitespace-pre-line text-xs leading-relaxed text-foreground-muted">
                          {item.before}
                        </p>
                      ) : null}
                      {item.kind !== "hidden" ? (
                        editingKey === key ? (
                          <InlineTextEditor
                            disabled={disabled}
                            label="Edit bullet text"
                            multiline
                            onCancel={() => setEditingKey(null)}
                            onSave={(next) =>
                              onChange(
                                updateBulletTextInDraft(
                                  draft,
                                  item.sectionId,
                                  item.entryId,
                                  item.bulletId,
                                  next,
                                ),
                              )
                            }
                            value={item.after}
                          />
                        ) : (
                          <p className="leading-relaxed text-foreground">
                            {item.after}
                          </p>
                        )
                      ) : null}
                      {item.kind !== "hidden" &&
                        reviewLine(item.bulletId, item.after)}
                    </div>
                  );
                })}
              </div>
            ))}
          </section>
        ) : null}

        {diff.skills || trackedSkillProposals.length > 0 ? (
          <section
            className="grid gap-1.5 border-t border-(--surface-panel-border) pt-2.5 first:border-t-0 first:pt-0"
            data-diff-section="skills"
          >
            <span className="text-xs font-medium text-foreground-muted">
              Skills
            </span>
            {groupedTrackedSkillProposals.length > 0 ||
            untrackedAddedSkills.length > 0 ? (
              <div className="grid gap-1.5">
                <div className="grid gap-0.5">
                  <span className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                    <span
                      aria-hidden
                      className="size-1.5 shrink-0 rounded-full bg-(--warning-text)"
                    />
                    Proposed skills (not in your Profile)
                  </span>
                  <p className="text-xs text-foreground-muted">
                    Select a skill to remove it and review mentions in your resume.
                  </p>
                </div>
                {groupedTrackedSkillProposals.map((group) => {
                  const primaryItem = group.items[0]!;
                  const groupJobRefs = [
                    ...new Set(group.items.flatMap((item) => item.jobRefs)),
                  ];
                  const groupEvidenceRefs = [
                    ...new Set(
                      group.items.flatMap((item) => item.evidenceRefs),
                    ),
                  ];
                  return (
                    <div
                      key={group.key}
                      className={cn(
                        "grid gap-1.5 rounded-(--radius-field) border border-(--surface-panel-border) px-2 py-1.5 text-xs text-foreground-soft",
                        group.items.some(
                          (item) => highlightedFieldId === item.fieldId,
                        ) && "ring-1 ring-ring",
                      )}
                      data-diff-field={primaryItem.fieldId}
                      data-diff-fields={group.items
                        .map((item) => item.fieldId)
                        .join(" ")}
                      data-proposed-assumption={primaryItem.fieldId}
                      data-proposed-skill-group
                    >
                      <div className="flex flex-wrap gap-1">
                        {group.items.map((item) => (
                          <button
                            aria-label={`Remove proposed skill ${item.text}`}
                            className="inline-flex items-center gap-1 rounded-full border border-(--warning-border) bg-background px-2 py-0.5 text-xs text-foreground hover:bg-muted disabled:opacity-50"
                            data-proposed-skill={item.fieldId}
                            {...removalProps(item.text)}
                            key={item.fieldId}
                            onClick={() => {
                              const sectionId =
                                item.sectionId ?? fallbackSkillsSectionId;
                              if (sectionId) removeSkill(sectionId, item.text);
                            }}
                            type="button"
                          >
                            <span>+ {item.text}</span>
                            <X
                              className="size-2.5 text-foreground-muted"
                              aria-hidden
                            />
                          </button>
                        ))}
                      </div>
                      <p className="leading-relaxed">
                        {group.assumption ??
                          "Proposed beyond your saved Profile facts."}
                      </p>
                      <div className="flex flex-wrap items-center gap-2 text-foreground">
                        {groupJobRefs.length > 0 ||
                        groupEvidenceRefs.length > 0 ? (
                          <details className="w-full rounded-(--radius-field) bg-background/70 px-2 py-1">
                            <summary className="cursor-pointer font-medium text-foreground-soft">
                              Writer sources · Proposed skill
                              {group.items.length > 1 ? "s" : ""}
                            </summary>
                            <div className="mt-1.5 grid gap-1.5">
                              <ReviewSourceGroups
                                review={draft.writerReview}
                                evidenceRefs={groupEvidenceRefs}
                                jobRefs={groupJobRefs}
                              />
                            </div>
                          </details>
                        ) : null}
                        <button
                          type="button"
                          disabled={disabled || regenerating}
                          onClick={() => {
                            const names = group.items
                              .map((item) => item.text)
                              .join(", ");
                            setNote(
                              (current) =>
                                `${current.trim() ? current.trim() + "\n" : ""}Revise skill proposal (${names}) — `,
                            );
                            noteInput.current?.focus();
                          }}
                          className="justify-self-start rounded py-0.5 font-medium text-foreground-soft underline-offset-2 hover:text-foreground hover:underline disabled:opacity-50"
                        >
                          Request a revision
                        </button>
                      </div>
                    </div>
                  );
                })}
                {untrackedAddedSkills.length > 0 && fallbackSkillsSectionId ? (
                  <div className="grid gap-1">
                    {!hasTrackedReview ? (
                      <p className="text-xs text-foreground-muted">
                        Untracked additions (no saved writer note).
                      </p>
                    ) : null}
                    <div className="flex flex-wrap gap-1">
                      {untrackedAddedSkills.map((skill) => (
                        <button
                          aria-label={`Remove proposed skill ${skill}`}
                          className="inline-flex items-center gap-1 rounded-full border border-(--warning-border) bg-background px-2 py-0.5 text-xs text-foreground hover:bg-muted disabled:opacity-50"
                          {...removalProps(skill)}
                          key={`added:${skill}`}
                          onClick={() =>
                            removeSkill(fallbackSkillsSectionId, skill)
                          }
                          type="button"
                        >
                          <span>+ {skill}</span>
                          <X
                            className="size-2.5 text-foreground-muted"
                            aria-hidden
                          />
                        </button>
                      ))}
                    </div>
                  </div>
                ) : null}
              </div>
            ) : null}
            {nonProposedAddedSkills.length > 0 && diff.skills ? (
              <div className="grid gap-1">
                <span className="text-xs text-foreground-muted">
                  Added to the skills list
                </span>
                <div className="flex flex-wrap gap-1">
                  {nonProposedAddedSkills.map((skill) => (
                    <button
                      aria-label={`Remove skill ${skill}`}
                      className="inline-flex items-center gap-1 rounded-full border border-(--control-border) bg-background px-2 py-0.5 text-xs text-foreground hover:border-(--control-border-hover) hover:bg-muted disabled:opacity-50"
                      {...removalProps(skill)}
                      key={`added:${skill}`}
                      onClick={() =>
                        removeSkill(diff.skills!.sectionId, skill)
                      }
                      type="button"
                    >
                      <span>+ {skill}</span>
                      <X
                        className="size-2.5 text-foreground-muted"
                        aria-hidden
                      />
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
            {diff.skills && diff.skills.trimmedSkills.length > 0 ? (
              <div className="grid gap-1">
                <span className="text-xs text-foreground-muted">
                  Trimmed from base
                </span>
                <div className="flex flex-wrap gap-1">
                  {diff.skills.trimmedSkills.map((skill) => (
                    <button
                      aria-label={`Restore skill ${skill}`}
                      className="inline-flex items-center gap-1 rounded-full border border-dashed border-(--control-border) px-2 py-0.5 text-xs text-foreground-muted hover:border-foreground-soft hover:text-foreground disabled:opacity-50"
                      disabled={disabled}
                      key={`trimmed:${skill}`}
                      onClick={() =>
                        onChange(
                          restoreSkillInDraft(
                            draft,
                            diff.skills!.sectionId,
                            skill,
                          ),
                        )
                      }
                      title="Restore to this resume"
                      type="button"
                    >
                      <span>{skill}</span>
                      <span aria-hidden>+</span>
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
            {diff.skills?.reordered ? (
              <p className="text-xs text-foreground-muted">
                Leading with: {diff.skills.visibleSkills.slice(0, 5).join(", ")}
              </p>
            ) : null}
          </section>
        ) : null}
      </div>

      <form
        className="grid gap-2 border-t border-(--surface-panel-border) bg-background/60 px-3 pt-2 pb-3"
        data-rewrite-note-form
        data-unsaved-text={note.trim() ? "edited" : undefined}
        onSubmit={submitNote}
      >
        <label className="sr-only" htmlFor={`rewrite-note-${draft.id}`}>
          Describe the changes to your resume
        </label>
        <div className="grid min-w-0 items-center gap-1.5 @min-[24rem]/changes:grid-cols-[minmax(0,1fr)_auto]">
          <textarea
            ref={noteInput}
            rows={1}
            aria-label="Rewrite note"
            className="min-h-8 max-h-28 [field-sizing:content] min-w-0 resize-none rounded-(--radius-field) border border-(--control-border) bg-card px-2 py-1.5 text-xs text-foreground placeholder:text-foreground-soft focus:ring-1 focus:ring-ring"
            disabled={disabled || regenerating}
            id={`rewrite-note-${draft.id}`}
            onChange={(event) => setNote(event.target.value)}
            placeholder={`What should change? e.g. "mostly fine, just don't mention C++"`}
            value={note}
          />
          <Button
            disabled={disabled || regenerating || note.trim().length === 0}
            pending={regenerating}
            size="toolbar"
            type="submit"
            variant="outline"
          >
            <Sparkles aria-hidden />
            Revise draft
          </Button>
        </div>
      </form>
    </aside>
  );
}
