import type { ResumeWriterReview } from "@nestor/contracts";
import { draftFieldId } from "./resume-review-fields";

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

export function ReviewSourceGroups({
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

interface WriterSourcesProps {
  review: ResumeWriterReview | undefined;
  fieldId: string;
  text: string;
  onRevise?: (text: string) => void;
  disabled: boolean;
}

export function WriterSources({
  review,
  fieldId,
  text,
  onRevise,
  disabled,
}: WriterSourcesProps) {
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
