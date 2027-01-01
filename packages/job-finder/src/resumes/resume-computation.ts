// Pure document work for hosts that run it outside their UI thread.
export {
  sanitizeResumeDraft,
  validateResumeDraft,
} from "./editing/resume-workspace-helpers";
export {
  buildResumeDraftStateHash,
  buildResumeDraftRevision,
} from "./comparison/resume-draft-revision";
