import { createContextParts } from "@nestor/agent-runtime";
import type {
  ApplicationAfterPressObservation,
  ApplicationAttemptProgress,
  ApplicationUploadInvalidation,
  ApplyWriteResult,
  SubmissionFieldAction,
} from "@nestor/contracts";
import { withReasoningTask, type LLMClient } from "../../agent/contracts";
import { createApplyViewCompactionTracker } from "../conversation/view-history";
import { createApplyTiming } from "../timing/apply-clock";
import { createVerificationLookupTrace } from "./access-trace";
import { createApplyModelActivity } from "../conversation/model-activity";
import { buildCanonicalProfileIdentity } from "../sends/send-outcome-state";
import { createPrimaryUploadObservationTracker } from "../attachments/attachment-receipt";
import type { OwnBrowserAuxiliaryHandoffSnapshot } from "../tabs/own-browser-handoff";
import type { EmployerAuxiliaryPrePressResult } from "../sends/employer-auxiliary-send";
import type { PrimaryOutOfBandPrePress } from "../sends/pre-action-snapshots";
import { createFieldWriteLedger } from "../form-state/field-write-changes";
import { createApplyGuardState } from "../actions/execution";
import { createStepReceiptTracker } from "../form-state/step-receipts";
import type {
  ApplyAgentConfig,
  ApplyAgentResult,
  PrimarySendSnapshot,
  EmployerAuxiliarySendSnapshot,
} from "../types";
import type {
  RecordedSendPress,
  SendNetworkEvidence,
  SendMutationWatch,
  UploadAttemptRecord,
} from "./run-records";
import { createRunConfig } from "./run-config";
import { isPrivateReviewValue } from "../sends/send-outcome-state";
import { createChallengeAttemptLedger } from "../attempts/challenge-state";
import { createInteractionLoopLedger } from "../attempts/stall-state";
import { timedHands, timedModel } from "../timing/timed-calls";
import type {
  LiveUploadStatus,
  RetainedAttachmentSeen,
  TrackedAttemptedAttachment,
} from "../attachments/tracked-attachment";
import type {
  ReviewFormBucket,
  AuxiliaryTabFormState,
} from "../tabs/review-form";
import type { ApplyObservationView } from "../../page/page-view";
import { createQuestionOccurrences } from "../form-state/question-text";
import type {
  ApplyFormControl,
  ApplyFormObservation,
} from "../../page/page-types";
import { auxiliaryTab } from "../../page/page-view";

/** What one application was started with. */
class ApplyRunStart {
  readonly input: ApplyAgentConfig;
  readonly client: LLMClient;

  constructor(input: ApplyAgentConfig, client: LLMClient) {
    this.input = input;
    this.client = client;
  }
}

/** Everything one application remembers while the model works on it. */
export class ApplyRun extends ApplyRunStart {
  readonly now = this.input.now ?? (() => new Date());

  readonly timingRecord = createApplyTiming(this.now);

  readonly abort = new AbortController();

  readonly signal = this.input.signal
    ? AbortSignal.any([this.input.signal, this.abort.signal])
    : this.abort.signal;

  readonly documentCatalog = [...this.input.sources.documents];

  activeFieldAction: SubmissionFieldAction | undefined;

  latestSelectResult: ApplyWriteResult | null = null;

  readonly hands = timedHands(this.timingRecord, this.input.hands);

  readonly config = createRunConfig(this);

  readonly modelActivity = createApplyModelActivity(
    timedModel(this.timingRecord, withReasoningTask(this.client, "apply")),
  );

  readonly guardState = createApplyGuardState();

  readonly contextParts = createContextParts();

  readonly occurrences = createQuestionOccurrences(
    this.input.initialQuestionContexts,
  );

  readonly receipts = createStepReceiptTracker(
    this.input.application.resultId ?? this.input.application.applicationId,
  );

  readonly filled: ApplyAgentResult["filled"] = [];

  readonly attachments: ApplyAgentResult["attachments"] = [];

  readonly pauses: ApplyAgentResult["pauses"] = [];

  readonly reviewFilled = new Map<string, ApplyAgentResult["filled"][number]>();

  readonly reviewAttachments = new Map<
    string,
    ApplyAgentResult["attachments"][number]
  >();

  readonly primaryUploadTracker = createPrimaryUploadObservationTracker();

  preSendReviewSnapshot: {
    url?: string | null | undefined;
    filled: ApplyAgentResult["filled"];
    attachments: ApplyAgentResult["attachments"];
  } | null = null;

  readonly postSendClearedFieldKeys = new Set<string>();

  readonly postSendClearedLabels = new Set<string>();

  readonly siteRejectedFilled = new Map<
    string,
    ApplyAgentResult["filled"][number]
  >();

  readonly receiptOnly = this.input.receiptOnly === true;

  readonly profileIdentity = buildCanonicalProfileIdentity(
    this.input.sources.profile,
  );

  readonly auxiliaryTabForms = new Map<string, AuxiliaryTabFormState>();

  readonly knownAuxTabIds = new Set<string>();

  readonly employerBoundAuxiliaryTabs = new Set<string>();

  readonly observedEmployerUrls = new Set<string>();

  readonly visitedProfilePages = new Set<string>();

  primaryEntryUrl: string | null = null;

  auxWorkOrder = 0;

  handoffAuxiliaryTabSnapshot: OwnBrowserAuxiliaryHandoffSnapshot | null = null;

  readonly employerAuxiliarySendSnapshots = new Map<
    string,
    EmployerAuxiliarySendSnapshot
  >();

  readonly primarySendSnapshots = new Map<string, PrimarySendSnapshot>();

  lastPrimaryPreActionSnapshot: PrimaryOutOfBandPrePress | null = null;

  readonly lastAuxPreActionSnapshots = new Map<
    string,
    EmployerAuxiliaryPrePressResult
  >();

  lastClosedAuxPreActionSnapshot: EmployerAuxiliaryPrePressResult | null = null;

  readonly attemptedAttachments = new Map<string, TrackedAttemptedAttachment>();

  readonly awaitingConfirmation = new Map<
    TrackedAttemptedAttachment["entry"],
    () => void
  >();

  readonly fieldOwners = new Map<
    string,
    {
      formIndex: number | undefined;
      scopeKey?: string | undefined;
      frame: string;
      frameOrigin?: string | null;
      nativeIdentity?: string | undefined;
      label?: string | undefined;
      kind?: ApplyFormControl["kind"] | undefined;
    }
  >();

  readonly observedFields = new Set<string>();

  readonly notes: string[] = [];

  readonly fieldKeys = new Map<string, string>();

  readonly refFieldKeys = new Map<string, string>();

  readonly agentSetControlValues = new Map<string, string>();

  readonly agentSetKeysByScreen = new Map<string, Set<string>>();

  readonly ambiguousControlValues = new Map<string, string>();

  readonly seenScreenControlKeys = new Map<string, Set<string>>();

  readonly unmatchedWriteOnScreen = new Set<string>();

  // A page that reverts or replaces an answer is told to the model as a
  // fact; the provenance tags alone used to drop the write silently.
  readonly fieldWrites = createFieldWriteLedger({
    isPrivate: (value, field) => isPrivateReviewValue(this, value, field),
  });

  readonly challengeAttempts = createChallengeAttemptLedger();

  readonly interactionLoops = createInteractionLoopLedger();

  readonly reviewLabels = new Map<string, string>();

  readonly primaryBucket: ReviewFormBucket = {
    reviewFilled: this.reviewFilled,
    reviewLabels: this.reviewLabels,
    observedFields: this.observedFields,
    siteRejectedFilled: this.siteRejectedFilled,
    postSendClearedFieldKeys: this.postSendClearedFieldKeys,
    postSendClearedLabels: this.postSendClearedLabels,
    fieldOwners: this.fieldOwners,
    preSendReviewSnapshot: null,
  };

  readonly observationIdentityCache = new WeakMap<
    ApplyFormObservation,
    {
      byControl: Map<ApplyFormControl, string[]>;
      ownersByIdentity: Map<string, Set<string>>;
    }
  >();

  readonly earlierAttachments = new Set(this.input.earlierAttachments);

  readonly priorUploadReceipts = new Set(this.input.priorUploadReceipts);

  retainedScreen: string | undefined;

  readonly timeline = (this.input.earlierActivity ?? []).map((entry) => ({
    at: entry.at,
    text: entry.detail,
    label: entry.label,
  }));

  sendingForm: {
    sendCallId: string;
    url: string | undefined;
    formIndex: number | undefined;
    frame: string;
    scopeKey?: string | undefined;
  } | null = null;

  sendingAuxiliaryTab: { sendCallId: string; tabId: string } | null = null;

  readonly privateAuxiliaryTabs = new Set<string>();

  readonly sendAttachmentSnapshots = new Map<
    string,
    ApplyAgentResult["attachments"]
  >();

  page: ApplyFormObservation | null = null;

  sendOutcome: "submitted" | "failed" | "uncertain" | "waiting" | null = null;

  readonly sendDecisions = new Map<
    string,
    "submitted" | "failed" | "uncertain" | "waiting"
  >();

  readonly failedSends = new Map<
    string,
    { pageUrl: string | null; evidence: string }
  >();

  readonly sendNetworkEvidence = new Map<string, SendNetworkEvidence>();

  readonly retainedAttachmentsSeen = new Map<string, RetainedAttachmentSeen>();

  readonly screenUploadStatuses = new Map<string, LiveUploadStatus[]>();

  readonly uploadResets: RetainedAttachmentSeen[] = [];

  readonly invalidatedUploads = new Map<
    string,
    ApplicationUploadInvalidation
  >();

  priorOriginFailedSends = 0;

  readonly uploadAttempts = new Map<string, UploadAttemptRecord[]>();

  lastUploadFactsSignature: string | null = null;

  // Each press of a send control, by call ID: when, and the page it was on.
  readonly pressedSends = new Map<string, RecordedSendPress>();

  readonly sendToolCalls = new Map<string, string>();

  readonly sendWatches = new Map<string, SendMutationWatch>();

  readonly lateSendRequests = new Map<
    string,
    ApplicationAfterPressObservation["requests"]
  >();

  readonly verificationLookup = createVerificationLookupTrace(() =>
    auxiliaryTab(this.page),
  );

  primaryObservation: ApplyFormObservation | null = null;

  lastSafePrimaryObservation: ApplyFormObservation | null = null;

  // What each open send's later page reads already recorded, so an unchanged
  // page is not stored twice.
  readonly sendEvidenceSeen = new Map<string, string>();

  readonly recordedSends = new Set<string>();

  readonly priorUncertainIds = new Set<string>(
    [
      ...(this.input.priorUncertainSendIds ?? []),
      ...(this.input.uncertainSendObservations?.map(
        (entry) => entry.sendCallId,
      ) ?? []),
    ].filter((id) => id && id !== this.input.priorWaitingSend?.sendCallId),
  );

  applicationClosed = false;

  continueInCompanion = false;

  retainedPopupId: string | undefined;

  duplicateOfApplication: number | undefined;

  alreadyApplied: ApplyAgentResult["alreadyApplied"];

  declined = false;

  settledQuestionIds: number[] | undefined;

  employerPageLocation: ApplyAgentResult["employerPageLocation"];

  eligibilityConflictConfirmation: ApplyAgentResult["eligibilityConflictConfirmation"];

  siteQuotaReached: ApplyAgentResult["siteQuotaReached"];

  readyToSend: ApplyAgentResult["readyToSend"] = null;

  formObservationSeq = 0;

  pageObservationFresh = false;

  // Every page view written into the conversation, tracked by self-contained
  // full-view epochs so superseded DOM snapshots fold at cache-preserving
  // checkpoints without breaking delta references or losing action ledgers.
  readonly views = createApplyViewCompactionTracker();

  appendOnlyHistory = false;

  lastView: ApplyObservationView | undefined;

  lastSavedProgress = "";

  readonly investigations: NonNullable<
    ApplicationAttemptProgress["investigations"]
  > = [];

  // A dropdown draws its choices only while open, so the page read shows none.
  // A dropdown handed to the person carries the choices its list offers.
  readonly handedOptions = new Map<string, string[]>();

  readonly priorSendCallIds = new Set<string>(
    [
      ...(this.input.priorUncertainSendIds ?? []),
      ...(this.input.uncertainSendObservations?.map(
        (entry) => entry.sendCallId,
      ) ?? []),
      ...(this.input.reportedNonDeliveries?.map((entry) => entry.sendCallId) ??
        []),
      ...(this.input.priorWaitingSend
        ? [this.input.priorWaitingSend.sendCallId]
        : []),
      ...(this.input.earlierAttemptProgress?.flatMap(
        (entry) => entry.sends?.map((send) => send.sendCallId) ?? [],
      ) ?? []),
    ].filter(Boolean),
  );
}
