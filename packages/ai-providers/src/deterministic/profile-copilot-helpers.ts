export {
  createUniqueId,
  normalizeFactText,
  getMatchingResolutionStatus,
  buildNoChangeReply,
  findPendingRelevantReviewItem,
  findPendingRelevantReviewItems,
  formatPatchGroupSummaryList,
} from "./profile-edit-assistance/profile-edit-review";

export {
  trimNonEmptyString,
  extractRequestUrls,
  type IdentityUrlField,
  inferIdentityUrlField,
  formatIdentityFieldLabel,
  looksLikeExplicitAnswer,
  deriveRequestedDetail,
} from "./profile-edit-assistance/profile-contact-editing";

export {
  parseIsoLikeMonth,
  formatDurationMonths,
  buildDateRangeLabel,
  findMentionedExperience,
  detectRequestedYearsExperience,
} from "./profile-edit-assistance/profile-experience-editing";

export {
  detectRequestedWorkMode,
  detectRequestedVisaSponsorship,
  detectRequestedRemoteEligibility,
  requestLooksLikeWorkModePreferenceEdit,
  requestLooksLikeLocationListEdit,
} from "./profile-edit-assistance/profile-eligibility-editing";
