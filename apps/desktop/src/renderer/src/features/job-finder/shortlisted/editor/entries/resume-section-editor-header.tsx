import {
  ArrowDownAZ,
  ChevronRight,
  Eye,
  EyeOff,
  Lock,
  LockOpen,
  MoveUp,
  MoveDown,
  Trash2,
} from "lucide-react";
import type { ResumeDraftSection } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { cn } from "@renderer/lib/cn";
import { ShortlistStatusMark } from "../../job/shortlist-status-mark";
import { createResumeDraftPatch } from "./resume-section-editor-helpers";

export interface SectionMoves {
  up: (() => void) | null;
  down: (() => void) | null;
}

interface ResumeSectionHeaderActionsProps {
  move?: SectionMoves | undefined;
  bodyId: string;
  disabled: boolean;
  isExpanded: boolean;
  section: ResumeDraftSection;
  onDelete?: (() => void) | undefined;
  onPatch: (
    patch: ReturnType<typeof createResumeDraftPatch>,
    revisionReason?: string | null,
  ) => void;
  onToggleExpanded: () => void;
}

// Hide and lock keep visible labels. The directional controls share
// the same icons as entry and bullet moves.
const sectionActionClassName = "text-foreground-soft";

/**
 * The app's own default section names in sentence case, like every other
 * heading ("Core Skills" reads "Core skills"). Display only: the stored
 * label, which the resume renderer and writer match on, never changes, and
 * a heading the person typed shows as typed.
 */
const DEFAULT_SECTION_LABELS: Record<string, string> = {
  "Core Skills": "Core skills",
  "Additional Skills": "Additional skills",
};
function displaySectionLabel(label: string): string {
  return DEFAULT_SECTION_LABELS[label] ?? label;
}

export function ResumeSectionHeaderActions(
  props: ResumeSectionHeaderActionsProps,
) {
  const { bodyId, disabled, isExpanded, section, onPatch, onToggleExpanded } =
    props;
  const includeLabel = section.included ? "Hide section" : "Show section";
  const lockLabel = section.locked ? "Unlock section" : "Lock section";
  const hasEntries = section.entries.length > 0;
  const isManualOrder = section.entryOrderMode === "manual";
  const resetOrderDisabled = disabled || section.locked || !isManualOrder;
  const hasLockedContent =
    section.locked ||
    section.bullets.some((bullet) => bullet.locked) ||
    section.entries.some(
      (entry) => entry.locked || entry.bullets.some((bullet) => bullet.locked),
    );
  const deleteLabel = `Delete ${section.label} section`;

  return (
    <header className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        {/* The section title is the disclosure control. A one-page resume had
            roughly ten viewports of always-open field editors below it; only
            the section being reviewed needs to be open. */}
        <h3 className="min-w-0">
          <button
            aria-controls={bodyId}
            aria-expanded={isExpanded}
            className="flex min-h-6 min-w-0 items-center gap-1.5 rounded-(--radius-field) font-display text-(length:--text-item) font-semibold text-(--text-headline) outline-none focus-ring"
            data-resume-section-toggle={section.id}
            onClick={onToggleExpanded}
            type="button"
          >
            <ChevronRight
              aria-hidden="true"
              className={cn(
                "size-4 shrink-0 transition-transform duration-(--duration-base) motion-reduce:transition-none",
                isExpanded && "rotate-90",
              )}
            />
            <span className="min-w-0 truncate">
              {displaySectionLabel(section.label)}
            </span>
          </button>
        </h3>
        {/* Only non-default states earn a chip: "Shown", "Editable", and
            "Chronology" repeat the default on every header and turned the
            section list into a wall of status noise. */}
        {section.included ? null : (
          <ShortlistStatusMark tone="muted" label="Hidden" />
        )}
        {section.locked ? (
          <ShortlistStatusMark tone="muted" label="Locked" />
        ) : null}
        {hasEntries && isManualOrder ? (
          <ShortlistStatusMark tone="muted" label="Manual order" />
        ) : null}
      </div>
      <ResumeSectionToolbar
        props={props}
        section={section}
        disabled={disabled}
        includeLabel={includeLabel}
        onPatch={onPatch}
        lockLabel={lockLabel}
        deleteLabel={deleteLabel}
        hasLockedContent={hasLockedContent}
        hasEntries={hasEntries}
        isManualOrder={isManualOrder}
        resetOrderDisabled={resetOrderDisabled}
      />
    </header>
  );
}

interface ResumeSectionToolbarProps {
  props: Parameters<typeof ResumeSectionHeaderActions>[0];
  section: {
    label: string;
    text: string | null;
    entries: {
      summary: string | null;
      title: string | null;
      id: string;
      location: string | null;
      origin:
        | "imported"
        | "ai_generated"
        | "user_edited"
        | "assistant_edited"
        | "deterministic_fallback";
      locked: boolean;
      included: boolean;
      sourceRefs: {
        id: string;
        sourceKind:
          | "resume"
          | "profile"
          | "proof"
          | "job"
          | "research"
          | "user";
        sourceId: string | null;
        snippet: string | null;
      }[];
      updatedAt: string;
      bullets: {
        text: string;
        id: string;
        origin:
          | "imported"
          | "ai_generated"
          | "user_edited"
          | "assistant_edited"
          | "deterministic_fallback";
        locked: boolean;
        included: boolean;
        sourceRefs: {
          id: string;
          sourceKind:
            | "resume"
            | "profile"
            | "proof"
            | "job"
            | "research"
            | "user";
          sourceId: string | null;
          snippet: string | null;
        }[];
        lastGeneratedContentHash: string | null;
        updatedAt: string;
      }[];
      entryType:
        | "language"
        | "experience"
        | "education"
        | "project"
        | "certification"
        | "skill_group";
      subtitle: string | null;
      dateRange: string | null;
      startDate: string | null;
      endDate: string | null;
      isCurrent: boolean;
      sortOrder: number;
      profileRecordId: string | null;
    }[];
    id: string;
    kind:
      | "header"
      | "summary"
      | "skills"
      | "experience"
      | "projects"
      | "education"
      | "certifications"
      | "keywords";
    origin:
      | "imported"
      | "ai_generated"
      | "user_edited"
      | "assistant_edited"
      | "deterministic_fallback";
    locked: boolean;
    included: boolean;
    sourceRefs: {
      id: string;
      sourceKind: "resume" | "profile" | "proof" | "job" | "research" | "user";
      sourceId: string | null;
      snippet: string | null;
    }[];
    updatedAt: string;
    bullets: {
      text: string;
      id: string;
      origin:
        | "imported"
        | "ai_generated"
        | "user_edited"
        | "assistant_edited"
        | "deterministic_fallback";
      locked: boolean;
      included: boolean;
      sourceRefs: {
        id: string;
        sourceKind:
          | "resume"
          | "profile"
          | "proof"
          | "job"
          | "research"
          | "user";
        sourceId: string | null;
        snippet: string | null;
      }[];
      lastGeneratedContentHash: string | null;
      updatedAt: string;
    }[];
    sortOrder: number;
    profileRecordId: string | null;
    entryOrderMode: "manual" | "chronology";
  };
  disabled: boolean;
  includeLabel: "Hide section" | "Show section";
  onPatch: (
    patch: ReturnType<typeof createResumeDraftPatch>,
    revisionReason?: string | null,
  ) => void;
  lockLabel: "Unlock section" | "Lock section";
  deleteLabel: string;
  hasLockedContent: boolean;
  hasEntries: boolean;
  isManualOrder: boolean;
  resetOrderDisabled: boolean;
}

function ResumeSectionToolbar({
  props,
  section,
  disabled,
  includeLabel,
  onPatch,
  lockLabel,
  deleteLabel,
  hasLockedContent,
  hasEntries,
  isManualOrder,
  resetOrderDisabled,
}: ResumeSectionToolbarProps) {
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-1">
      {props.move &&
        (["up", "down"] as const).map((direction) => {
          const label = `Move ${section.label} section ${direction}`;
          const Icon = direction === "up" ? MoveUp : MoveDown;
          return (
            <Button
              aria-label={label}
              className={sectionActionClassName}
              disabled={disabled || section.locked || !props.move?.[direction]}
              key={direction}
              onClick={() => props.move?.[direction]?.()}
              size="icon-xs"
              title={label}
              type="button"
              variant="ghost"
            >
              <Icon aria-hidden />
            </Button>
          );
        })}
      <Button
        aria-label={includeLabel}
        className={sectionActionClassName}
        disabled={disabled || section.locked}
        onClick={() =>
          onPatch(
            createResumeDraftPatch({
              idPrefix: `resume_patch_section_include_${section.id}`,
              newIncluded: !section.included,
              operation: "toggle_include",
              sectionId: section.id,
            }),
            `${section.included ? "Hidden" : "Shown"} section`,
          )
        }
        size="xs"
        title={
          section.locked ? "Unlock this section before hiding it" : includeLabel
        }
        type="button"
        variant="ghost"
      >
        {section.included ? (
          <EyeOff className="size-3.5" />
        ) : (
          <Eye className="size-3.5" />
        )}
        {section.included ? "Hide" : "Show"}
      </Button>
      <Button
        aria-label={lockLabel}
        aria-pressed={section.locked}
        className={sectionActionClassName}
        disabled={disabled}
        onClick={() =>
          onPatch(
            createResumeDraftPatch({
              idPrefix: `resume_patch_section_lock_${section.id}`,
              newLocked: !section.locked,
              operation: "set_lock",
              sectionId: section.id,
            }),
            `${section.locked ? "Unlocked" : "Locked"} section`,
          )
        }
        size="xs"
        title={lockLabel}
        type="button"
        variant="ghost"
      >
        {section.locked ? (
          <LockOpen className="size-3.5" />
        ) : (
          <Lock className="size-3.5" />
        )}
        {section.locked ? "Unlock" : "Lock"}
      </Button>
      {props.onDelete ? (
        <Button
          aria-label={deleteLabel}
          className={sectionActionClassName}
          disabled={disabled || hasLockedContent}
          onClick={() => props.onDelete?.()}
          size="icon-xs"
          title={
            hasLockedContent
              ? "Unlock this section and its items before deleting it"
              : deleteLabel
          }
          type="button"
          variant="ghost"
        >
          <Trash2 aria-hidden />
        </Button>
      ) : null}
      {/* The per-section "Rewrite" was one of three unlabelled-blast-radius
            AI entry points on this screen. Every AI action now belongs to the
            single Assistant, which states what it replaces before it runs. */}
      {/* Only offered once the order has actually been changed: a disabled
            "Reset order" on every untouched section was a dead control. */}
      {hasEntries && isManualOrder ? (
        <Button
          aria-label="Reset to chronology"
          className={sectionActionClassName}
          disabled={resetOrderDisabled}
          onClick={() => {
            if (resetOrderDisabled) {
              return;
            }

            onPatch(
              createResumeDraftPatch({
                idPrefix: `resume_patch_section_entry_order_reset_${section.id}`,
                operation: "reset_entry_order",
                sectionId: section.id,
              }),
              "Reset entry order to chronology",
            );
          }}
          size="xs"
          title="Reset to chronology"
          type="button"
          variant="ghost"
        >
          <ArrowDownAZ className="size-3.5" />
          Reset order
        </Button>
      ) : null}
    </div>
  );
}
