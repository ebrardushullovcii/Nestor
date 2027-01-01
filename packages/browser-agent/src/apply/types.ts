import type {
  ApplyPersonRequest,
  ApplyAlreadyApplied,
  ApplyEligibilityConflictConfirmation,
  ApplySiteQuotaReached,
  ApplySendOutcomeDecision,
  ApplyFinishSendOutcome,
  ApplicationAfterPressObservation,
  EligibilityConflictBehavior,
  EmployerPageLocationEvidence,
  SiteQuotaCooldown,
  SubmissionActionRequest,
} from "@nestor/contracts";
import type {
  AiApplyingBehavior,
  ApplicationAttachmentReceipt,
  ApplicationAttemptCheckpoint,
  ApplicationAttemptProgress,
  ApplicationPrePressObservation,
  ApplicationAttemptQuestion,
  ApplicationAttestationKind,
  ApplicationAutomationMode,
  ApplicationQuestionKind,
  ApplicationResumeArtifact,
  ApplicationSalaryDisclosureRule,
  ApplyAgentTiming,
  ApplyBlockedAttempt,
  ApplyFormPathStep,
  ApplyPickerAttempt,
  ApplyServiceWorkerFinding,
  ApplyStepReceipt,
  ApplyUploadFile,
  CandidateAssetKind,
  CandidateProfile,
  CandidateApplicationHistory,
  CandidateReusableAnswer,
  CoverLetterPreference,
  JobDetail,
  JobSiteProfileReport,
  JobSearchPreferences,
  NeedsYouTask,
  StoredApplyPickerAttempt,
  SubmissionOutcomeRecord,
} from "@nestor/contracts";
import type { BrowserPermissionPolicy } from "../page/browser-permissions";
import type { FormReplay } from "./form-state/form-replay";
import type {
  ApplyControlKind,
  ApplyBlocker,
  ApplyPageHands,
  ApplyFormObservation,
} from "../page/page-types";

/** A file Job Finder already holds for this application. */
export interface ApplyDocument {
  id: string;
  /** Byte identity of a versioned résumé in the application catalog. */
  sha256?: string;
  fileName: string;
  mimeType: string;
  /** What the file is, in the person's words ("Your CV", "Cover letter"). */
  label: string;
  kind: CandidateAssetKind;
  loadBytes: () => Promise<Uint8Array>;
  reviewText?: { text: string; groundedIn: string[] };
}

/** Where an answer came from. Every written answer carries one. */
export type ApplyAnswerSourceKind =
  | "profile"
  | "resume"
  | "posting"
  | "answer_library"
  | "generated"
  | "observed"
  | "document";

export interface ApplyAnswer {
  value: string;
  kind: ApplicationQuestionKind;
  sourceKind: ApplyAnswerSourceKind;
  sourceId: string;
  /** One short phrase shown to the person: "from your profile". */
  provenanceLabel: string;
  /** What a written answer was built from. Always filled for generated text. */
  groundedIn: string[];
}

export interface ApplyAnswerSources {
  history?: CandidateApplicationHistory;
  relatedPostings?: JobDetail["relatedPostings"];
  applicationAutomationMode?: ApplicationAutomationMode;
  /** Person-owned task/site notes, never text read from the employer page. */
  taskInstructions?: readonly string[] | undefined;
  listingDiscovery?: { label: string; url: string };
  profile: CandidateProfile;
  preferences?: JobSearchPreferences | undefined;
  /** Plain text of the resume that goes with this application, when there is one. */
  resumeText: string | null;
  selectedResume?: Pick<
    ApplicationResumeArtifact,
    "source" | "level" | "skills" | "writerInferences"
  >;
  posting: {
    title: string;
    company: string;
    location: string;
    /** Listing country resolved by the product's shared location resolver. */
    resolvedCountry?: string | null;
    description: string;
  };
  /** Latest letter approved in this application's document library. */
  approvedLetterText?: string;
  /** User-owned per-employer pacing preference and recent/same-wave counts (ADR 0079 #6). */
  employerPacing?: {
    company: string;
    maxApplicationsPerEmployerPerWeek: number | null;
    submittedLast7Days: number;
    recentSubmissions: ReadonlyArray<{
      applicationId: number;
      title: string;
      submittedAt: string;
      state: "submitted" | "uncertain";
    }>;
    sameWaveActiveCount: number;
  };
  /** Active site-level quota cooldown observed on this origin, if any. */
  siteQuotaCooldown?: SiteQuotaCooldown | null;
  reusableAnswers: readonly CandidateReusableAnswer[];
  documents: readonly ApplyDocument[];
}

/**
 * The saved permissions this run works inside.
 *
 * Job Finder derives every field before the run starts. Nothing the model says
 * can widen it.
 */
export interface ApplyAuthority {
  mode: ApplicationAutomationMode;
  /** Only ever true when the saved document covers this exact application. */
  submitAuthorized: boolean;
  /**
   * Explicit "Let Nestor represent me" preference covering drafting in the
   * person's voice, form filling, and accepting enabled declarations.
   */
  representMe?: boolean;
  /**
   * The person's optional standing instruction that their original resume and
   * Profile list every employer they have worked for ("My CV history is
   * complete — answer No for unlisted employers"). An instruction only.
   */
  workHistoryComplete?: boolean;
  /**
   * Effective eligibility-conflict policy for this application. Daily run
   * always uses "skip".
   */
  eligibilityConflictPolicy?: EligibilityConflictBehavior;
  /** True when the person already confirmed applying to this specific job despite a hard eligibility conflict. */
  eligibilityConflictConfirmed?: boolean;
  preApprovedAttestationKinds: readonly ApplicationAttestationKind[];
  salaryDisclosure: ApplicationSalaryDisclosureRule;
  /**
   * The person's Settings choice to convert saved pay into the currency and
   * period a form asks for and carry on. Absent means on; only `false` asks
   * once instead. An instruction to the model only.
   */
  convertSalaryCurrency?: boolean;
  /** Exact origins where the final application may be sent. */
  allowedOrigins: readonly string[];
}

/**
 * The safety mechanics that belong to the open page.
 *
 * Supplied by whoever owns the browser. Omitting them is only ever right in a
 * test: a real run installs the guard before it reads anything.
 */
export interface ApplySafetyHooks {
  /** The most recent thing the prepare-only guard stopped, or null. */
  readBlockedAttempt: () => Promise<ApplyBlockedAttempt | null>;
  /** Tells the guard an exact value is now in a field. */
  registerPreparedValue: (value: string) => Promise<void>;
  /** Opens the short window in which the site may save the field just filled. */
  openIntermediateWriteWindow: () => Promise<void>;
  closeIntermediateWriteWindow: () => Promise<void>;
  /**
   * Lets an upload on its way finish, then shuts the attachment window.
   * Called before every press that is not a field write.
   */
  closeUploadWindow?: () => Promise<void>;
  /** Rechecks for a background worker that could change the page. */
  checkServiceWorker: () => Promise<ApplyServiceWorkerFinding | null>;
}

/**
 * The one letter this application sends.
 *
 * Whoever owns documents provides it: generated once, rendered when a form
 * wants a file, and the same words when a form wants it typed into a box.
 */
export interface ApplyLetterProvider {
  preference: CoverLetterPreference;
  provide: (request: {
    /** The kind of application document being written. */
    purpose?: "cover_letter" | "motivation_letter" | "supporting_statement";
    /**
     * The actual field being answered; prompt below is drafting instructions.
     * Hint and maxLength are what the page itself says about the field.
     */
    formControl?: {
      ref: string;
      question: string;
      hint?: string;
      maxLength?: number;
    };
    prompt: string;
    groundedIn: string[];
    language: string | null;
    delivery: "file" | "text";
    /** Exact text the person approved for this application; render without rewriting. */
    approvedText?: string;
    /** A file type the form insists on, when it named one. */
    fileType: "pdf" | "docx" | "txt" | null;
    /** Cancel local drafting when this form run ends or the person stops it. */
    signal?: AbortSignal;
  }) => Promise<
    | { ok: true; text: string; document: ApplyDocument | null }
    | {
        ok: false;
        reason: string;
      }
  >;
}

export type ApplyPauseCode =
  | "question_needs_you"
  | "declaration_needs_you"
  | "document_needs_you"
  | "page_blocked"
  | "site_tried_to_send";

export interface ApplyPause {
  reviewDraft?: { text: string; reason: string; groundedIn: string[] };
  code: ApplyPauseCode;
  /** One plain sentence for the Needs you list. */
  summary: string;
  /**
   * The first question this pause is about, kept so everything that read one
   * question still works.
   */
  question: ApplicationAttemptQuestion | null;
  /**
   * Every question the run could not answer, in the order they appear on the
   * page. A form is worked to the end before it stops, so the person answers
   * once rather than once per field.
   */
  questions?: ApplicationAttemptQuestion[];
  blocker: ApplyBlocker | null;
  /** A button that may send the form, handed to the person in either mode. */
  formSend?: true;
  /** A step press Nestor made once whose result the page did not confirm. */
  unconfirmedStep?: true;
}

export interface ApplyFilledControl {
  fieldKey?: string;
  ref: string;
  label: string;
  /** The control the answer went into; the review shows a choice as one. */
  control?: ApplyControlKind;
  questionKind: ApplicationQuestionKind;
  answer: ApplyAnswer;
  at: string;
}

export interface EarlierAttachment {
  fieldKey?: string | undefined;
  documentId?: string | undefined;
  savedSha256?: string | undefined;
  origin?: string | undefined;
  uploadedAt?: string | undefined;
  label: string;
  fileName: string;
  /** The field's question, as the review card names it. */
  field: string;
}

export interface PriorUploadReceipt extends EarlierAttachment {
  /** Page origin on which the upload was verified in an earlier attempt. */
  origin?: string | undefined;
  /** Sanitized page URL (origin + path) where the upload was verified. */
  pageUrl?: string | undefined;
}

export interface ApplyAttachedDocument {
  fieldKey?: string;
  savedSha256?: string;
  /** Page origin where the upload was captured (privacy-isolated for private tabs). */
  origin?: string;
  /** Older review cards can identify the retained file without its catalog ID. */
  documentId?: string;
  retained?: true;
  fileName: string;
  label: string;
  controlLabel: string;
  at: string;
  reviewText?: { text: string; groundedIn: string[] };
}

export type ApplyAgentOutcome =
  | "submitted"
  | "skipped"
  | "failed"
  | "uncertain"
  | "prepared"
  | "closed"
  | "declined"
  /** Complete, with the send button identified. Nobody has pressed it. */
  | "ready_to_send"
  | "awaiting_your_review"
  | "paused"
  | "interrupted"
  | "stuck";

export interface ApplyAgentResult {
  employerPageLocation?: EmployerPageLocationEvidence;
  /** One-time confirmation requested on an explicitly selected job with a hard eligibility conflict where the form accepts honest answers. */
  eligibilityConflictConfirmation?: ApplyEligibilityConflictConfirmation;
  /** Account-wide or site-wide application quota refusal observed on the site. */
  siteQuotaReached?: ApplySiteQuotaReached;
  /** The original send is consumed; its open email-verification step is unfinished. */
  verificationPending?: boolean;
  /** The model reported that this posting no longer accepts applications. */
  applicationClosed?: boolean;
  /** Nestor failed to read; keep this attempt's usable page for an explicit retry. */
  technicalFailure?: {
    code:
      | "question_classification_unavailable"
      | "answer_grounding_unavailable";
    retryable: true;
    pageDisposition: "retain";
  };
  /** Confirmed-step and final-observation receipts of this attempt (send evidence). */
  stepReceipts?: ApplyStepReceipt[];
  /** The recorded application the model found already sent this posting. */
  duplicateOfApplication?: number;
  alreadyApplied?: ApplyAlreadyApplied;
  settledQuestionIds?: number[];
  questionContexts?: Array<{ prompt: string; step: string }>;
  /** Choices pickers on this application refused, for the next run. */
  pickerAttempts?: ApplyPickerAttempt[];
  /** The moves this run made between the form's screens, for a restore. */
  formPath?: ApplyFormPathStep[];
  timing?: ApplyAgentTiming;
  outcome: ApplyAgentOutcome;
  /** One plain sentence about how the run ended. Shown to the person as-is. */
  reason: string;
  steps: number;
  finalUrl: string | null;
  /** Earliest observed public entry URL on the active employer route for own_browser handoffs when finalUrl lands on a session sub-step. */
  handoffEntryUrl?: string | null;
  /** A pending/consumed send stays on its page. Only an explicit new
   * decision can continue on a fresh page after a recorded rejection. */
  companionContinuation?: "keep_page" | { failedSendIds: string[] };
  filled: ApplyFilledControl[];
  attachments: ApplyAttachedDocument[];
  reviewFilled?: ApplyFilledControl[];
  reviewObservedFieldKeys?: string[];
  reviewAttachments?: ApplyAttachedDocument[];
  attachmentReceipt?: ApplicationAttachmentReceipt;
  postSendClearedFieldKeys?: string[];
  postSendClearedLabels?: string[];
  pauses: ApplyPause[];
  /** Plain-sentence trail of what happened, oldest first. */
  notes: string[];
  /** The same trail with the moment each line was written. */
  timeline: { at: string; text: string; label?: string }[];
  /** How many times the model was asked. Zero means no model was used. */
  modelTurns: number;
  /**
   * The button that sends this application, once the form is complete and the
   * checks passed. Null whenever the application is not ready to go.
   */
  readyToSend: {
    actionRef: string;
    actionLabel: string;
    callId?: string;
  } | null;
}

/**
 * One thing the model asked to do.
 *
 * These are the ordinary powers a person has in a browser. The executor binds
 * each one to the page as it is now and to what the person allowed, but it
 * does not second-guess which of them is appropriate: that is the model's job.
 */
export type ApplyProposal =
  | { tool: "observe" }
  | { tool: "inspect_pickers"; refs: string[]; query?: string }
  | { tool: "read_text"; ref?: string }
  | { tool: "navigate"; url: string; reason?: string; fresh?: boolean }
  | { tool: "follow_link"; ref: string; reason?: string }
  | { tool: "click"; ref: string; reason?: string }
  | {
      tool: "type";
      ref: string;
      text: string;
      groundedIn?: string[];
      storedFactId?: string;
    }
  | {
      tool: "select";
      ref: string;
      option: string;
      groundedIn?: string[];
      storedFactId?: string;
    }
  | {
      tool: "set_checkbox";
      ref: string;
      checked: boolean;
      groundedIn?: string[];
      storedFactId?: string;
    }
  | {
      tool: "upload";
      ref: string;
      documentId: string;
      method?: ApplyUploadFile["method"];
    }
  | { tool: "scroll"; direction: "down" | "up" | "top" | "bottom" }
  | { tool: "wait"; milliseconds: number }
  | { tool: "go_back" }
  | { tool: "submit_application"; ref: string; savedResume?: string }
  | {
      tool: "finish";
      outcome?: "declined";
      sendOutcome?: ApplyFinishSendOutcome;
      continueInCompanion?: boolean;
      employerPageLocation?: EmployerPageLocationEvidence;
      eligibilityConflictConfirmation?: ApplyEligibilityConflictConfirmation;
      siteQuotaReached?: ApplySiteQuotaReached;
      reason: string;
      stuck?: boolean;
      applicationClosed?: boolean;
      duplicateOfApplication?: number;
      alreadyApplied?: ApplyAlreadyApplied;
      needsPerson?: boolean;
      /** Each question or task for the person, apart from the reason. */
      forPerson?: ApplyPersonRequest[];
      settledQuestionIds?: number[];
    };

export interface ApplyPrePressSnapshot {
  observation: ApplicationPrePressObservation;
  review: Pick<
    ApplyAgentResult,
    | "reviewFilled"
    | "reviewAttachments"
    | "reviewObservedFieldKeys"
    | "attachmentReceipt"
  >;
}

export interface ApplyAgentConfig extends BrowserPermissionPolicy {
  companion?:
    | { state: "available" }
    | {
        state: "active";
        previous?: { reason: string; failedSendIds: string[] };
      };
  openNeedsYouQuestions?:
    | ReadonlyArray<
        Pick<
          NeedsYouTask,
          | "id"
          | "prompt"
          | "input"
          | "options"
          | "answerScope"
          | "profileTarget"
          | "factKey"
          | "sameAsTaskId"
        > & {
          siteOrigin: string;
          country?: string;
          eligibilityKind?: "work_authorization" | "visa_sponsorship";
          roleSpecific?: boolean;
          applications: ReadonlyArray<{
            id: number;
            jobId: number;
            title: string;
            company: string;
            location?: string;
          }>;
        }
      >
    | undefined;
  pendingQuestions?:
    | ReadonlyArray<
        Pick<
          NeedsYouTask,
          | "id"
          | "prompt"
          | "input"
          | "options"
          | "askReason"
          | "scope"
          | "openedAt"
        > & {
          description: string | null;
          previousField?: Pick<
            ApplicationAttemptQuestion,
            | "prompt"
            | "answerControlType"
            | "inputConstraints"
            | "isRequired"
            | "kind"
          > & {
            siteOrigin?: string;
            /** Null means no choices were recorded on this field. */
            answerOptions: string[] | null;
          };
        }
      >
    | undefined;
  /** Dated responses without a current field binding. Prior roles at this
   * employer keep their provenance separate from the current application. */
  earlierQuestionAnswers?:
    | readonly {
        priorRole?: { company: string; title: string };
        /** The person kept this answer to priorRole alone. It is dated
         * context for this role, never consent the person gave here. */
        scope?: "one_role_only";
        /** Pass as storedFactId when this answer is used on the form. */
        storedFactId?: string;
        prompt: string;
        answer: string;
        options: string[];
        siteOrigin: string;
        country: string;
        savedAt: number;
        /** The person corrected the answer for later forms at this time. */
        correctedAt?: number;
        /** The person withdrew it from later forms at this time. */
        withdrawnAt?: number;
      }[]
    | undefined;
  /** Existing local checkpoints retained when this application is continued. */
  earlierActivity?: readonly ApplicationAttemptCheckpoint[];
  earlierAttemptProgress?:
    | readonly (Omit<ApplicationAttemptProgress, "sends"> & {
        attempt: number;
        sends?: ReadonlyArray<
          Pick<
            NonNullable<ApplicationAttemptProgress["sends"]>[number],
            "sendCallId" | "observation" | "afterPress"
          > & {
            filledValues?: ApplicationAttemptProgress["filledValues"];
          }
        >;
      })[]
    | undefined;
  uncertainSendObservations?:
    | readonly {
        sendCallId: string;
        observation: ApplicationPrePressObservation;
        afterPress?: readonly ApplicationAfterPressObservation[] | undefined;
        filledValues?: ApplicationAttemptProgress["filledValues"];
      }[]
    | undefined;
  /** Earlier delivery reports by the person, distinct from a site rejection. */
  reportedNonDeliveries?:
    | readonly {
        sendCallId: string;
        attemptedAt: string;
        reportedAt: string;
        actionIssued: boolean | null;
        destination: SubmissionOutcomeRecord["evidence"][number]["destination"];
      }[]
    | undefined;
  /** Unresolved non-waiting send call IDs from earlier attempts for this posting. */
  priorUncertainSendIds?: readonly string[] | undefined;
  /** Verification-only receipt check: never execute fresh sends or send continuations. */
  receiptOnly?: boolean | undefined;
  /** A waiting intent on the exact primary form retained from an earlier attempt. */
  priorWaitingSend?:
    | {
        sendCallId: string;
        pressedAt: string;
        pageUrl?: string;
        verificationForm?: NonNullable<
          SubmissionOutcomeRecord["browserAction"]
        >["verificationForm"];
      }
    | undefined;
  /** A coherent application and ledger snapshot, reused while unchanged. */
  readApplicationHistory?:
    | ((origin: string) => Promise<{
        history: CandidateApplicationHistory;
        openNeedsYouQuestions?: ApplyAgentConfig["openNeedsYouQuestions"];
        priorSiteSendOutcomes: Awaited<
          ReturnType<NonNullable<ApplyAgentConfig["readPriorSiteSendOutcomes"]>>
        >;
      }>)
    | undefined;
  readPriorSiteSendOutcomes?:
    | ((origin: string) => Promise<
        readonly {
          outcome: SubmissionOutcomeRecord["outcome"];
          attemptedAt: string;
          evidence: string[];
          sendCallId?: string;
          idempotencyKey?: string;
          preflightId?: string;
          applicationId?: number;
          company?: string;
          title?: string;
          submittedAt?: string | null;
          postingUrl?: string;
          state?: string;
        }[]
      >)
    | undefined;
  /** Persist the primary form's progress while the attempt is still running. */
  saveAttemptProgress?:
    | ((progress: ApplicationAttemptProgress) => void)
    | undefined;
  /** The saved job board associated with this listing, which can differ from
   * the employer hosting the actual application. */
  siteProfile?:
    | {
        label: string;
        url: string;
        original?: ApplyDocument | undefined;
        save: (
          report: JobSiteProfileReport,
          uploadedDocumentId?: string,
        ) => boolean;
      }
    | undefined;
  saveSendObservation?:
    | ((
        sendCallId: string,
        observation: ApplicationAfterPressObservation,
      ) => void)
    | undefined;
  initialQuestionContexts?: ReadonlyArray<{ prompt: string; step: string }>;
  /** What earlier runs of this application learned about its pickers. */
  initialPickerAttempts?: readonly StoredApplyPickerAttempt[];
  initialUnansweredPickerQuestions?: ReadonlyArray<{
    prompt: string;
    options: readonly string[];
  }>;
  recordSendOutcome?: (
    decision: ApplySendOutcomeDecision & {
      pageUrl: string | null;
      verificationForm?: NonNullable<
        SubmissionOutcomeRecord["browserAction"]
      >["verificationForm"];
      /** Pre-press snapshot captured for an out-of-band auxiliary employer send. */
      prePressSnapshot?: ApplyPrePressSnapshot;
      /** The call ID identifies the finish report because no send ID was given. */
      inferSendCallId?: true;
    },
  ) => Promise<{
    recorded: boolean;
    content: string;
    sendCallId?: string;
    /** True when the matched ledger entry belongs to an earlier attempt. */
    priorAttempt?: boolean;
  }>;
  submitApplication?: (
    decision: { actionRef: string; actionLabel: string; callId?: string },
    prePress?: ApplyPrePressSnapshot,
    /** Called when preparation hands the action to the browser. */
    onBrowserActionStarted?: () => void,
  ) => Promise<{
    sendCallId?: string;
    requestsAfterClick?: SubmissionActionRequest[];
    outcome: "submitted" | "outcome_uncertain" | "not_submitted" | null;
    content: string;
  }>;
  hands: ApplyPageHands;
  /** Route context window, when supplied by the host (64k conservative fallback). */
  modelContextWindowTokens?: number;
  /** Published route output maximum; absent routes let the provider choose. */
  /** Legacy replay option. The apply model reads the page directly. */
  modelQuestionClassification?: boolean;
  /** Reuse complete, identical model question reads within this AI client. */
  questionReadCacheScope?: object;
  /** With no questions, returns the complete current library and application answers, including edits and excluding deletions. */
  readReusableAnswers?: (
    questions: readonly Pick<
      ApplicationAttemptQuestion,
      | "prompt"
      | "kind"
      | "answerControlType"
      | "answerOptions"
      | "inputConstraints"
      | "repeatedAtDifferentStep"
    >[],
  ) => Promise<readonly CandidateReusableAnswer[]>;
  /**
   * The file fields the person said are attached on the page they held, for
   * this attempt only. Settles page and field text about those uploads; a
   * server refusal still counts.
   */
  uploadsConfirmedByPerson?: readonly string[];
  /**
   * The files an earlier attempt attached on this same page, which a continue
   * keeps. A widget that replaced its field with the file's name leaves this
   * run no field to see; the storage's word the page still reports for that
   * file settles it.
   */
  earlierAttachments?: readonly EarlierAttachment[];
  /**
   * Verified upload receipts persisted from earlier attempts of this
   * application, independent of whether the browser page was kept. Retained
   * only when the exact filename is visibly present on the same-origin form
   * and neither replaced nor removed.
   */
  priorUploadReceipts?: readonly PriorUploadReceipt[];
  /**
   * What an earlier run left on this form, for a page that was closed: each
   * screen's answers, its files and the path between screens. They go back
   * without the model; only what changed reaches the model or the person.
   */
  replay?: FormReplay;
  /** How long an upload may stay in progress before the person gets it. */
  uploadWaitMs?: number;
  /** The guard and worker checks for this page. Absent only in tests. */
  safety?: ApplySafetyHooks;
  /** Writes and renders the letter this application sends, when it needs one. */
  letters?: ApplyLetterProvider;
  /**
   * Whether the person authorized the site to save fields as they are filled.
   * When false, nothing is transmitted at all.
   */
  intermediateWritesAuthorized?: boolean;
  /**
   * Whether the run may press the form's own buttons (Next, Save and
   * continue). Send for me may; Fill in for me presses only parts of a field
   * and leaves every form button to the person, even where the site may save
   * fields as they are filled. Defaults to `intermediateWritesAuthorized`.
   */
  pressesFormButtons?: boolean;
  /** Whether this exact run may enter an account-creation flow. */
  accountCreationAuthorized?: boolean;
  authority: ApplyAuthority;
  sources: ApplyAnswerSources;
  /** Identity of the application record every write is bound to. */
  application: {
    jobId: string;
    applicationId: string;
    resultId?: string;
    applicationRecordId?: string;
    startingUrl: string;
    /** Origin of the selected posting's application link, independent of
     * the tab retained from a previous receipt investigation. */
    applicationOrigin?: string;
    /** Current application guidance and the person's exact answers on resumption. */
    instructions?: readonly string[];
    /** The live page belongs to a paused application that is being continued. */
    continuation?: { sourceUrls: readonly string[] };
  };
  /** Site name in the person's words, used in the copy: "Greenhouse", "the careers site". */
  siteLabel: string;
  /**
   * The saved AI applying behavior (Settings): when to write a letter and how
   * long written answers run. Shapes the writing, never the permissions.
   */
  writing?: Partial<AiApplyingBehavior>;
  /** Emitted even if a provider or tool throws. */
  onTiming?: (timing: ApplyAgentTiming) => void;
  onProgress?: (progress: {
    step: number;
    note: string;
    progressSteps: number;
    elapsedMs: number;
  }) => void | Promise<void>;
  now?: () => Date;
  signal?: AbortSignal;
}

export interface PrimarySendSnapshot {
  finalUrl: string | null;
  reviewFilled: ApplyAgentResult["filled"];
  observedFieldKeys: string[];
  attachments: ApplyAgentResult["attachments"];
  attachmentReceipt?: ApplicationAttachmentReceipt;
}

export interface EmployerAuxiliarySendSnapshot {
  tabId: string;
  finalUrl: string;
  observation: ApplyFormObservation;
  filled: ApplyAgentResult["filled"];
  reviewFilled: ApplyAgentResult["filled"];
  observedFieldKeys: string[];
  attachments: ApplyAgentResult["attachments"];
  attachmentReceipt?: ApplicationAttachmentReceipt;
}
