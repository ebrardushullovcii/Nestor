export {
  createUniqueId,
  normalizeFactText,
  getMatchingResolutionStatus,
  describeContext,
  buildReviewSummary,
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
  sanitizeDerivedDetail,
  deriveRequestedDetail,
} from "./profile-edit-assistance/profile-contact-editing";

export {
  normalizeCompanyName,
  parseIsoLikeMonth,
  formatDurationMonths,
  buildDateRangeLabel,
  findMentionedExperience,
  extractTrailingInteger,
  detectRequestedYearsExperience,
} from "./profile-edit-assistance/profile-experience-editing";

export {
  detectRequestedWorkMode,
  detectRequestedVisaSponsorship,
  detectRequestedRemoteEligibility,
  requestLooksLikeWorkModePreferenceEdit,
  requestLooksLikeLocationListEdit,
} from "./profile-edit-assistance/profile-eligibility-editing";
