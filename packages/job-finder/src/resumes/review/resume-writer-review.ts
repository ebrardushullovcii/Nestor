import type {
  CreateResumeDraftInput,
  TailoredResumeDraft,
} from "@nestor/ai-providers";
import type { ResumeDraft, ResumeWriterReview } from "@nestor/contracts";
import { createWriterCitationRecorder } from "./resume-writer-review-citation";
import {
  describeHeadlineReview,
  recordGeneratedHeadline,
} from "./resume-writer-headline-review";
import { recordWriterRevision } from "../comparison/resume-writer-revision-review";
import { recordGeneratedSections } from "./resume-writer-generated-review";
import {
  collectWriterReviewSources,
  carryWriterReviewSources,
} from "./resume-writer-review-sources";

/** Keep the sources the writer actually named, once per draft. The linkage
 * follows stable field IDs through translation and never enters the PDF. */
export function buildResumeWriterReview(
  request: CreateResumeDraftInput,
  written: TailoredResumeDraft,
  draft: ResumeDraft,
  previousDraft?: ResumeDraft | null,
): ResumeWriterReview {
  const lines: ResumeWriterReview["lines"] = [];
  const record = createWriterCitationRecorder(lines);
  const headlineFacts = describeHeadlineReview(request);
  const previousReview = previousDraft?.writerReview ?? draft.writerReview;
  let lastRevision: ResumeWriterReview["lastRevision"];
  if (written.revision) {
    lastRevision = recordWriterRevision(
      written.revision,
      { previousDraft, previousReview },
      headlineFacts,
      record,
    );
  } else {
    recordGeneratedSections(written, draft, record);
    recordGeneratedHeadline(written, draft, headlineFacts, record);
  }
  const sources = collectWriterReviewSources(request, lines);
  if (written.revision && previousReview) {
    carryWriterReviewSources(lines, sources, previousReview);
  }
  return { lines, sources, ...(lastRevision ? { lastRevision } : {}) };
}
