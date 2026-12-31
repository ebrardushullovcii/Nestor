import type { TailoredResumeDraft } from "@nestor/ai-providers";
import type { ResumeWriterReview } from "@nestor/contracts";
type Line = NonNullable<TailoredResumeDraft["summarySource"]>;
type ReviewCitation = Omit<Line, "jobRef"> & {
  jobRef?: string | null;
  jobRefs?: readonly string[];
};

export type RecordWriterCitation = ReturnType<
  typeof createWriterCitationRecorder
>;

export function createWriterCitationRecorder(
  lines: ResumeWriterReview["lines"],
) {
  return (
    fieldId: string,
    writtenText: string | null,
    ...citations: Array<ReviewCitation | undefined>
  ) => {
    const cited = citations.filter((item): item is ReviewCitation =>
      Boolean(item),
    );
    if (!writtenText || !cited.length) return;
    const assumptions = [
      ...new Set(
        cited.flatMap((item) =>
          item.assumption?.trim() ? [item.assumption.trim()] : [],
        ),
      ),
    ];
    const inferred = cited.some((item) => item.inferred);
    lines.push({
      fieldId,
      writtenText,
      inferred,
      ...(inferred && assumptions.length
        ? { assumption: assumptions.join("; ") }
        : {}),
      evidenceRefs: [...new Set(cited.flatMap((item) => item.evidenceRefs))],
      jobRefs: [
        ...new Set(
          cited.flatMap((item) => [
            ...(item.jobRef ? [item.jobRef] : []),
            ...(item.jobRefs ?? []),
          ]),
        ),
      ],
    });
  };
}
