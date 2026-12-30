import type { ResumeWriterReview, ResumeDraft } from "@nestor/contracts";
import type { ResumeBaseDiff } from "./resume-diff-types";
import { WriterSources } from "./resume-review-sources";
import { revisionLabel, draftFieldId } from "./resume-review-fields";

interface ResumeWriterRevisionProps {
  revision: NonNullable<ResumeWriterReview["lastRevision"]> | undefined;
  draft: ResumeDraft;
  comparedFields: Set<string>;
  disabled: boolean;
  diff: ResumeBaseDiff;
}

export function ResumeWriterRevision({
  revision,
  draft,
  comparedFields,
  disabled,
  diff,
}: ResumeWriterRevisionProps) {
  return revision ? (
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
        <div key={edit.fieldId} className="mt-2 grid gap-1 leading-relaxed">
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
            <p className="whitespace-pre-wrap text-foreground">{edit.after}</p>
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
  ) : null;
}
