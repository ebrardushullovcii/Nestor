export {
  type ResumeGenerationInput,
  type ResumeGenerationEvidenceScope,
  type ResumeGenerationEvidenceItem,
  buildResumeGenerationEvidenceCatalog,
} from "./resume-grounding/resume-evidence-catalog";

export {
  type ParsedEvidenceLinkedText,
  parseEvidenceLinkedText,
} from "./resume-grounding/resume-evidence-text";

export {
  type CareerTimelineSkillSpan,
  type CareerTimelineRoleSpan,
  type CareerTimelineFacts,
  buildCareerTimelineFacts,
} from "./resume-grounding/career-timeline";

export {
  type DraftTimelineSkillSpan,
  type DraftTimelineRoleSpan,
  type DraftTimelineFacts,
  buildDraftTimelineFacts,
} from "./resume-grounding/draft-timeline";

export {
  buildGroundedResumeRewriteModelPayload,
  compactJobDescriptionForModel,
} from "./resume-grounding/resume-rewrite-payload";

export {
  collectListingRequestedSkills,
  describeAggressiveResumeEditPolicy,
} from "./resume-grounding/listing-requested-skills";
