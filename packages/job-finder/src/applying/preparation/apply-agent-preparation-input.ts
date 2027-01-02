import type { runApplyAgent } from "@nestor/browser-agent";
import { type LLMClient, type ApplyAgentResult } from "@nestor/browser-agent";
import type {
  ApplyPageSession,
  ApplicationAuthorityEnvelope,
  JobSearchPreferences,
  CandidateReusableAnswer,
  CandidateApplicationHistory,
  JobDetail,
  ApplicationReviewCard,
} from "@nestor/contracts";
import type { ApplyPreparationInput } from "./apply-preparation-authority";
import type { ApplicationLetterDependencies } from "../documents/application-letter-provider";
import type { ApplySubmissionHandoff } from "../sending/apply-submission-handoff";

/** The conversation key for one person's applications. */

/**
 * Runs one application through the agent loop and reports it the way the rest
 * of the product already expects.
 *
 * Workflow decisions live in `browser-agent` and browser mechanics live in
 * `browser-runtime`; this is the seam Job Finder owns between them. It
 * verifies the resume bytes, installs the guard that stops a prepare-only run
 * from transmitting anything, hands the agent a page, and turns what comes
 * back into the application record that gets persisted.
 */
export interface AgentApplicationPreparationInput {
  companion?: Parameters<typeof runApplyAgent>[0]["companion"];
  /**
   * The open application page, with its safety mechanics. Playwright's `Page`
   * never crosses this boundary: the browser layer keeps it.
   */
  session: ApplyPageSession;
  /** The runtime's live URL for this exact bound page. */
  currentUrl?: string;
  /** The saved permission this run works inside, when there is one. */
  envelope?: ApplicationAuthorityEnvelope | null;
  executionInput: ApplyPreparationInput;
  applicationRecordId?: string;
  searchPreferences?: JobSearchPreferences | undefined;
  llmClient: LLMClient;
  modelContextWindowTokens?: number;
  questionReadCacheScope?: object;
  initialQuestionContexts?: Parameters<
    typeof runApplyAgent
  >[0]["initialQuestionContexts"];
  initialPickerAttempts?: Parameters<
    typeof runApplyAgent
  >[0]["initialPickerAttempts"];
  initialUnansweredPickerQuestions?: Parameters<
    typeof runApplyAgent
  >[0]["initialUnansweredPickerQuestions"];
  startedAt: string;
  /** What the person would call this site. */
  siteLabel: string;
  /** Who the model is, for the privacy receipt: "OpenCode Go", "muse-spark-1.3". */
  providerLabel?: string | null;
  modelLabel?: string | null;
  /** Optional user-owned per-employer pacing facts for this application. */
  employerPacing?: Parameters<
    typeof runApplyAgent
  >[0]["sources"]["employerPacing"];
  /** Active site-level application quota cooldown for this origin, if any. */
  siteQuotaCooldown?: Parameters<
    typeof runApplyAgent
  >[0]["sources"]["siteQuotaCooldown"];
  onProgress?: Parameters<typeof runApplyAgent>[0]["onProgress"];
  submitApplication?: Parameters<typeof runApplyAgent>[0]["submitApplication"];
  recordSendOutcome?: Parameters<typeof runApplyAgent>[0]["recordSendOutcome"];
  readReusableAnswers?: Parameters<
    typeof runApplyAgent
  >[0]["readReusableAnswers"];
  reusableAnswers?: CandidateReusableAnswer[];
  history?: CandidateApplicationHistory;
  relatedPostings?: JobDetail["relatedPostings"];
  earlierApplications?: JobDetail["earlierApplications"];
  uploadsConfirmedByPerson?: readonly string[];
  earlierAttachments?: Parameters<
    typeof runApplyAgent
  >[0]["earlierAttachments"];
  priorUploadReceipts?: Parameters<
    typeof runApplyAgent
  >[0]["priorUploadReceipts"];
  earlierActivity?: Parameters<typeof runApplyAgent>[0]["earlierActivity"];
  earlierQuestionAnswers?: Parameters<
    typeof runApplyAgent
  >[0]["earlierQuestionAnswers"];
  pendingQuestions?: Parameters<typeof runApplyAgent>[0]["pendingQuestions"];
  openNeedsYouQuestions?: Parameters<
    typeof runApplyAgent
  >[0]["openNeedsYouQuestions"];
  earlierAttemptProgress?: Parameters<
    typeof runApplyAgent
  >[0]["earlierAttemptProgress"];
  uncertainSendObservations?: Parameters<
    typeof runApplyAgent
  >[0]["uncertainSendObservations"];
  reportedNonDeliveries?: Parameters<
    typeof runApplyAgent
  >[0]["reportedNonDeliveries"];
  priorUncertainSendIds?: Parameters<
    typeof runApplyAgent
  >[0]["priorUncertainSendIds"];
  receiptOnly?: Parameters<typeof runApplyAgent>[0]["receiptOnly"];
  priorWaitingSend?: Parameters<typeof runApplyAgent>[0]["priorWaitingSend"];
  readApplicationHistory?: Parameters<
    typeof runApplyAgent
  >[0]["readApplicationHistory"];
  readPriorSiteSendOutcomes?: Parameters<
    typeof runApplyAgent
  >[0]["readPriorSiteSendOutcomes"];
  saveAttemptProgress?: Parameters<
    typeof runApplyAgent
  >[0]["saveAttemptProgress"];
  siteProfile?: Parameters<typeof runApplyAgent>[0]["siteProfile"];
  saveSendObservation?: Parameters<
    typeof runApplyAgent
  >[0]["saveSendObservation"];
  /** What an earlier run left on this form, to bring a closed page back. */
  replay?: Parameters<typeof runApplyAgent>[0]["replay"];
  /**
   * The letter the earlier run put on this form. When the person approved a
   * different letter since, the replay carries theirs in its place.
   */
  earlierLetterText?: string | null;
  /**
   * Writes and renders the letter this application sends. Omitted when the
   * caller has no way to produce one, in which case a form that asks for a
   * letter pauses for the person.
   */
  letters?: Omit<ApplicationLetterDependencies, "application" | "signal">;
  /**
   * Told what the finished form amounts to, so the run loop can hand it to the
   * submission path without re-deriving it from the persisted record.
   */
  onPrepared?: (outcome: {
    result: ApplyAgentResult;
    handoff: ApplySubmissionHandoff;
    reviewCard: ApplicationReviewCard;
  }) => void;
  signal?: AbortSignal;
  now?: () => Date;
}
