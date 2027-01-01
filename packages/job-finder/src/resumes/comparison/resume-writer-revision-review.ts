import type { TailoredResumeDraft } from "@nestor/ai-providers";
import type { ResumeDraft, ResumeWriterReview } from "@nestor/contracts";

import type { describeHeadlineReview } from "../review/resume-writer-headline-review";
import type { RecordWriterCitation } from "../review/resume-writer-review-citation";
import { collectResumeRevisionFields } from "../content/resume-language-fields";

type WriterRevision = NonNullable<TailoredResumeDraft["revision"]>;
type RevisionEdit = WriterRevision["edits"][number];
type PreviousLine = ResumeWriterReview["lines"][number] | undefined;

export function recordWriterRevision(
  revision: WriterRevision,
  {
    previousDraft,
    previousReview,
  }: {
    previousDraft: ResumeDraft | null | undefined;
    previousReview: ResumeDraft["writerReview"];
  },
  headlineFacts: ReturnType<typeof describeHeadlineReview>,
  record: RecordWriterCitation,
) {
  const before = new Map(
    previousDraft
      ? collectResumeRevisionFields(previousDraft).map((field) => [
          field.id,
          field.text,
        ])
      : [],
  );
  const previousLinesByFieldId = new Map(
    (previousReview?.lines ?? []).map((line) => [line.fieldId, line]),
  );
  const edits = new Map(revision.edits.map((edit) => [edit.fieldId, edit]));
  const lastRevision: NonNullable<ResumeWriterReview["lastRevision"]> = [];
  for (const edit of edits.values()) {
    const originalText = before.get(edit.fieldId);
    if (originalText !== undefined && originalText !== edit.text)
      lastRevision.push({
        fieldId: edit.fieldId,
        before: originalText || "(empty)",
        after: edit.text,
      });
    const previousLine = previousLinesByFieldId.get(edit.fieldId);
    if (edit.fieldId === "headline") {
      recordRevisedHeadline(edit, previousLine, headlineFacts, record);
      continue;
    }
    recordRevisedLine(edit, previousLine, record);
  }
  return lastRevision;
}

function recordRevisedHeadline(
  edit: RevisionEdit,
  previousLine: PreviousLine,
  {
    request,
    recordedRole,
    fallbackHeadlineEvidenceRefs,
    fallbackHeadlineAssumption,
  }: ReturnType<typeof describeHeadlineReview>,
  record: RecordWriterCitation,
) {
  const trimmedHeadline = edit.text.trim();
  const recorded = recordedRole(trimmedHeadline);
  const matchesRecordedHeadline = Boolean(recorded);
  const trimmedAssumption = edit.assumption?.trim() || null;
  const changedFromPrevious =
    !previousLine ||
    previousLine.writtenText.trim().toLowerCase() !==
      trimmedHeadline.toLowerCase();
  if (
    edit.evidenceRefs === undefined &&
    edit.jobRef === undefined &&
    edit.inferred === undefined &&
    edit.assumption === undefined &&
    previousLine &&
    !changedFromPrevious
  )
    return;
  const inferred = inferRevisedHeadline(edit, previousLine, request, {
    trimmedAssumption,
    matchesRecordedHeadline,
  });
  const assumption = inferred
    ? (trimmedAssumption ??
      (!changedFromPrevious ? previousLine?.assumption : null) ??
      fallbackHeadlineAssumption(trimmedHeadline))
    : null;
  const { evidenceRefs, jobRefs } = revisedHeadlineReferences(
    edit,
    previousLine,
    { recorded, inferred, fallbackHeadlineEvidenceRefs },
  );
  record(edit.fieldId, edit.text, {
    text: edit.text,
    inferred,
    assumption,
    evidenceRefs,
    jobRefs,
  });
}

function recordRevisedLine(
  edit: RevisionEdit,
  previousLine: PreviousLine,
  record: RecordWriterCitation,
) {
  // Wording-only edits supply no new attribution. Keep the earlier line
  // with its own writtenText so the UI can identify its sources as historical.
  if (preservesEarlierAttribution(edit, previousLine)) return;
  const trimmedAssumption = edit.assumption?.trim() || null;
  const inferred =
    edit.inferred === false
      ? false
      : edit.inferred === true || Boolean(trimmedAssumption)
        ? true
        : (previousLine?.inferred ?? false);
  const assumption = inferred
    ? (trimmedAssumption ?? previousLine?.assumption ?? null)
    : null;
  record(edit.fieldId, edit.text, {
    text: edit.text,
    inferred,
    assumption,
    evidenceRefs: edit.evidenceRefs ?? previousLine?.evidenceRefs ?? [],
    jobRefs:
      edit.jobRef !== undefined ? [edit.jobRef] : (previousLine?.jobRefs ?? []),
  });
}

function inferRevisedHeadline(
  edit: RevisionEdit,
  previousLine: PreviousLine,
  request: ReturnType<typeof describeHeadlineReview>["request"],
  {
    trimmedAssumption,
    matchesRecordedHeadline,
  }: { trimmedAssumption: string | null; matchesRecordedHeadline: boolean },
): boolean {
  return edit.inferred === false
    ? false
    : edit.inferred === true || Boolean(trimmedAssumption)
      ? true
      : matchesRecordedHeadline
        ? false
        : previousLine
          ? previousLine.inferred || !matchesRecordedHeadline
          : request.searchPreferences.tailoringMode === "aggressive" &&
            !matchesRecordedHeadline;
}

function revisedHeadlineReferences(
  edit: RevisionEdit,
  previousLine: PreviousLine,
  {
    recorded,
    inferred,
    fallbackHeadlineEvidenceRefs,
  }: {
    recorded: string[] | undefined;
    inferred: boolean;
    fallbackHeadlineEvidenceRefs: string[];
  },
) {
  const evidenceRefs =
    edit.evidenceRefs ??
    recorded ??
    (previousLine?.evidenceRefs.length
      ? previousLine.evidenceRefs
      : inferred
        ? fallbackHeadlineEvidenceRefs
        : []);
  const jobRefs =
    edit.jobRef !== undefined
      ? [edit.jobRef]
      : previousLine?.jobRefs.length
        ? previousLine.jobRefs
        : inferred
          ? ["description"]
          : [];
  return { evidenceRefs, jobRefs };
}

function preservesEarlierAttribution(
  edit: RevisionEdit,
  previousLine: PreviousLine,
): boolean {
  return Boolean(
    edit.evidenceRefs === undefined &&
    edit.jobRef === undefined &&
    edit.inferred === undefined &&
    edit.assumption === undefined &&
    previousLine,
  );
}
