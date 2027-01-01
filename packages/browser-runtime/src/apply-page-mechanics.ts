export {
  installPageMessageRecorderInPage,
  PAGE_MESSAGE_CONSOLE_PREFIX,
  pageMessageReadsAsFailure,
} from "./page/page-messages";

/**
 * Reading and writing an application form, and nothing else.
 *
 * This is the browser half of the apply seam. It knows how to find the
 * controls on a page, report what they say about themselves, and change one of
 * them. It does not know what a resume field is, which control should be
 * touched next, or whether a write is allowed; that is workflow policy and
 * lives above this layer.
 */

export { APPLY_CONTROL_SELECTOR } from "@nestor/contracts";
export { APPLY_PAGE_SELECTORS } from "./page-mechanics/observation/selectors";
export { collectApplyDocumentSnapshot } from "./page-mechanics/observation/collect-document-snapshot";

export { readVisibleVerificationInputs } from "./page/page-trace/verification-inputs";

export { personSubmissionObserverSource } from "./sending/person-submission-observer";

export {
  createPlaywrightApplyPageMechanics,
  createPlaywrightApplyPageSession,
} from "./apply-page/create-apply-page";
