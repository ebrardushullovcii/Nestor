import { useResumeProposals } from "../review/use-resume-proposals";

import { useResumeReviewEditing } from "../review/use-resume-review-editing";
import { ResumeProseDiff } from "./resume-prose-diff";
import { ResumeDiffHeading } from "./resume-diff-heading";
import { ResumeAssumptions } from "../review/resume-assumptions";
import { ResumeWriterRevision } from "../review/resume-writer-revision";
import { ResumeSkillDiff } from "./resume-skill-diff";
import { ResumeRewriteNote } from "../review/resume-rewrite-note";
import type { ResumeDraft, ResumeLevel } from "@nestor/contracts";
import { useMemo, type ReactNode, useState } from "react";

import { SkillRemovalDialog, findSkillMentions } from "./resume-skill-removal";
import { cn } from "@renderer/lib/cn";

import { computeResumeBaseDiff } from "./resume-diff";
import { type ResumeBaseProfile } from "./resume-diff-types";
import { isLanguageSkillsSection } from "../review/resume-review-fields";
import { removeSkillFromDraft } from "./resume-diff-edits";

interface ResumeDiffPanelProps {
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
}

export function ResumeDiffPanel(props: ResumeDiffPanelProps) {
  const { draft, level, baseProfile, disabled, regenerating, onChange } = props;
  const diff = useMemo(
    () => computeResumeBaseDiff(draft, baseProfile),
    [draft, baseProfile],
  );
  const revision = draft.writerReview?.lastRevision;
  const proposals = useResumeProposals({ draft, baseProfile, level, diff });
  const { removal, setRemoval, removalProps, removeSkill } =
    useDiffSkillRemoval({ draft, disabled, onChange });
  const {
    editingKey,
    setEditingKey,
    highlightedFieldId,
    note,
    setNote,
    noteInput,
    scrollContainerRef,
    editorKeyForProposal,
    jumpToProposal,
    reviewLine,
    submitNote,
  } = useResumeReviewEditing({ draft, disabled, regenerating, props });
  return (
    <aside
      aria-label="Changed from your base"
      className={cn(
        "@container/changes flex min-h-0 flex-col overflow-hidden bg-card",
        props.className,
      )}
      data-resume-diff-panel
      onKeyDown={(event) => {
        if (
          event.key === "Escape" &&
          props.expanded &&
          !event.defaultPrevented
        ) {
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
      <ResumeDiffHeading
        diff={diff}
        revision={revision}
        totalAssumptions={proposals.totalAssumptions}
        props={props}
      />

      <div
        ref={scrollContainerRef}
        className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-2 pt-2 pb-6 text-xs [overflow-wrap:anywhere] scroll-edge-shadow"
        data-review-changes
      >
        {/* One flat section in ordinary ink: the header's amber dot and each
            unreviewed item's 2px rule carry "needs review". Amber text on an
            amber card, around a disclosure around more amber cards, read as
            a wall of warning and buried the one sentence to check. */}

        <ResumeAssumptions
          {...proposals}
          level={level}
          totalAssumptions={proposals.totalAssumptions}
          disabled={disabled}
          comparedFields={proposals.comparedFields}
          jumpToProposal={jumpToProposal}
          editorKeyForProposal={editorKeyForProposal}
          props={props}
          regenerating={regenerating}
          removalProps={removalProps}
          removeSkill={removeSkill}
        />

        {diff.appliedNote ? (
          <div
            className="rounded-(--radius-field) bg-(--surface-well) px-3 py-2 text-xs text-foreground-soft"
            data-applied-rewrite-note
          >
            <span className="font-medium text-foreground">
              Your rewrite request
            </span>{" "}
            {diff.appliedNote}
          </div>
        ) : null}

        <ResumeWriterRevision
          revision={revision}
          draft={draft}
          comparedFields={proposals.comparedFields}
          disabled={disabled}
          diff={diff}
        />

        {diff.totalChanges === 0 && !revision?.length ? (
          <p className="py-2 text-xs text-foreground-muted">
            No differences found in the available source text. Add a note to
            steer the next rewrite.
          </p>
        ) : null}

        <ResumeProseDiff
          diff={diff}
          highlightedFieldId={highlightedFieldId}
          disabled={disabled}
          setEditingKey={setEditingKey}
          onChange={onChange}
          draft={draft}
          editingKey={editingKey}
          reviewLine={reviewLine}
        />

        <ResumeSkillDiff
          {...proposals}
          diff={diff}
          highlightedFieldId={highlightedFieldId}
          removalProps={removalProps}
          removeSkill={removeSkill}
          draft={draft}
          disabled={disabled}
          regenerating={regenerating}
          setNote={setNote}
          noteInput={noteInput}
          onChange={onChange}
        />
      </div>

      <ResumeRewriteNote
        note={note}
        submitNote={submitNote}
        draft={draft}
        noteInput={noteInput}
        disabled={disabled}
        regenerating={regenerating}
        setNote={setNote}
      />
    </aside>
  );
}

function useDiffSkillRemoval({
  draft,
  disabled,
  onChange,
}: {
  draft: ResumeDraft;
  disabled: boolean;
  onChange: (draft: ResumeDraft) => void;
}) {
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

  return { removal, setRemoval, removalProps, removeSkill };
}
