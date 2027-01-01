import type { AgentLoopTool } from "@nestor/agent-runtime";
import { sanitizeRecordedUrl } from "@nestor/core/run-trace";
import { accountDraftFacts } from "../../page-tools/saved-login-tools";
import { signInSessionFacts } from "../../page-tools/tab-tools";
import { createApplySharedGuidance } from "../prompts/apply-prompts";
import type { ApplyRun } from "../run/apply-run";
import {
  buildTurnFacts,
  type TurnFacts,
  type HistorySnapshot,
} from "./turn-facts";
import { countPriorOriginFailedSends } from "../sends/send-evidence";
import type { ApplyPageHands } from "../../page/page-types";
import {
  applicationSavedAnswers,
  serializeApplicationData,
} from "../facts/application-facts";

/** What the conversation starts from. */
export interface ConversationInput {
  vaultHands: ApplyPageHands;
  initialOrigin: string | null;
  opening: string;
  domainTools: AgentLoopTool[];
  modelCallIds: Map<string, string[]>;
}

type OpeningSends = Awaited<
  ReturnType<NonNullable<ApplyRun["config"]["readPriorSiteSendOutcomes"]>>
>;

/** Everything the conversation with the model remembers between turns. */
export class ApplyConversation {
  /** The facts the model opened with. Later turns keep their unrelated history as it was. */
  readonly openingFacts: TurnFacts;
  turnFacts: TurnFacts;
  readonly openingSources: ApplyRun["config"]["sources"];
  readonly sharedGuidance: string;
  readonly openingAnswers: Map<string, string>;
  sentAnswers: Map<string, string>;
  /** Keeps each update at its original position so later turns can reuse the prefix. */
  readonly answerUpdates: Array<{ after: number; content: string }> = [];
  historyLength = 0;
  lastSendFact = "";
  lastLineageFact = "";

  constructor(
    readonly run: ApplyRun,
    readonly input: ConversationInput,
    readonly origin: string,
    readonly signInSessions: string,
    readonly accountDrafts: string | null,
    public snapshot: HistorySnapshot,
    public formUrl: string | undefined,
    readonly openingSends: OpeningSends | undefined,
  ) {
    this.openingSources = { ...run.config.sources };
    this.sharedGuidance = createApplySharedGuidance(run.config);
    this.openingFacts = buildTurnFacts(this, snapshot, formUrl);
    run.config.openNeedsYouQuestions = this.openingFacts.openQuestions;
    this.turnFacts = this.openingFacts;
    this.openingAnswers = savedAnswerRecords(run);
    this.sentAnswers = new Map(this.openingAnswers);
  }
}

export async function openApplyConversation(
  run: ApplyRun,
  input: ConversationInput,
) {
  const { initialOrigin } = input;
  const signInSessions = await signInSessionFacts(run.config.hands);
  const drafts = await accountDraftFacts(input.vaultHands);
  await refreshAnswers(run);
  const origin =
    initialOrigin ??
    URL.parse(run.config.application.startingUrl)?.origin ??
    "";
  const snapshot = await run.config.readApplicationHistory?.(origin);
  const formUrl = observedFormUrl(run);
  const openingSends =
    !snapshot && initialOrigin
      ? await run.config.readPriorSiteSendOutcomes?.(initialOrigin)
      : undefined;
  // Count only failures predating this run. A new refusal by this run
  // also appears in its tool history and must not count as a second one.
  run.priorOriginFailedSends = countPriorOriginFailedSends(
    snapshot?.priorSiteSendOutcomes ?? openingSends,
  );
  return new ApplyConversation(
    run,
    input,
    origin,
    signInSessions,
    drafts,
    snapshot,
    formUrl,
    openingSends,
  );
}

export function observedFormUrl(run: ApplyRun) {
  return sanitizeRecordedUrl(run.lastSafePrimaryObservation?.url) ?? undefined;
}

function savedAnswerRecords(run: ApplyRun) {
  return new Map(
    applicationSavedAnswers(run.config.sources.reusableAnswers).map(
      (answer) => [answer.storedFactId, serializeApplicationData(answer)],
    ),
  );
}

export async function refreshAnswers(run: ApplyRun) {
  if (run.input.readReusableAnswers) {
    // The service reads the complete library and this application's local
    // answers. Merging the opening snapshot would resurrect deleted facts.
    const current = await run.input.readReusableAnswers([]);
    run.config.sources.reusableAnswers = [
      ...new Map(current.map((answer) => [answer.id, answer])).values(),
    ];
  }
}
