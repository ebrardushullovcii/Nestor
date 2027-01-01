import type {
  ResumeDocumentBundle,
  ResumeImportFieldCandidate,
  ResumeImportFieldCandidateDraft,
} from "@nestor/contracts";
import {
  readLiteralHeader,
  appendLiteralName,
  appendLiteralLocation,
} from "./resume-import-literal-header";
import {
  appendLiteralEmails,
  appendLiteralPhones,
} from "./resume-import-literal-contact";
import {
  appendHeaderWorkModes,
  appendWorkPreferences,
} from "./resume-import-literal-work-preferences";
import { appendWorkEligibility } from "./resume-import-literal-work-eligibility";
import { appendLiteralLinks } from "./resume-import-literal-links";
import { toCandidate } from "../adjudication/resume-import-candidate-utils";

export function extractLiteralCandidates(
  runId: string,
  documentBundle: ResumeDocumentBundle,
  createdAt: string,
): ResumeImportFieldCandidate[] {
  const text = documentBundle.fullText ?? "";
  const drafts: ResumeImportFieldCandidateDraft[] = [];
  const header = readLiteralHeader(documentBundle, text);
  appendLiteralName(header, drafts);
  appendLiteralEmails(documentBundle, drafts, header.headerLines);
  appendLiteralPhones(documentBundle, drafts, header.headerLines);
  appendLiteralLocation(documentBundle, drafts, header.locationLine);
  appendHeaderWorkModes(documentBundle, drafts);
  appendWorkPreferences(documentBundle, drafts);
  appendWorkEligibility(documentBundle, drafts);
  appendLiteralLinks(documentBundle, drafts, header);

  return drafts.map((draft, index) =>
    toCandidate({
      documentBundle,
      runId,
      sourceKind: "parser_literal",
      createdAt,
      draft,
      index,
    }),
  );
}
