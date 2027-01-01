/** A full read cannot omit supplied evidence to fit the model budget. */
export class FullFitEvidenceBudgetError extends Error {}
export class ResumeImportBudgetError extends Error {}

export {
  type OpenAiCompatibleJsonOperation,
  fitsOpenAiCompatibleUserPayload,
  compactOpenAiCompatibleUserPayload,
} from "./request-compaction/model-payload-compaction";
