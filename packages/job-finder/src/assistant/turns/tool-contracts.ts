import type { ModelImageInput } from "@nestor/contracts";
import type {
  AssistantNavigationDisplay,
  AssistantChangeEntry,
  AssistantChangeReceipt,
  AssistantChangeTarget,
  AssistantContextReference,
  AssistantInstructionGrant,
  AssistantMessage,
  AssistantMessagePart,
  AssistantProposal,
  AssistantResultSet,
  AssistantRunRef,
  AssistantTaskPlan,
  JobSelectionInput,
  BatchManageJobSourcesInput,
  BatchManageJobSourcesResult,
  CandidateAsset,
  JobPosting,
  SaveFoundJobsResult,
  SiteChange,
} from "@nestor/contracts";
import type { z, ZodTypeAny } from "zod";

import type { AssistantWorkspaceCommands } from "../actions/workspace-commands";
import type {
  AssistantBrowserLease,
  AssistantBrowserPort,
} from "../assistant-browser-port";

import type {
  AssistantPersonalState,
  RunAssistantReadCommand,
} from "../session-state/store-reads";
import type { JobSourceProbeResult } from "../../job-sites/probing/source-probe-evidence";
import type { ProbeJobSourcesInput } from "../../job-sites/probing/source-probe";

export const assistantToolGroupValues = [
  "workspace",
  "profile",
  "files",
  "resume",
  "jobs",
  "applications",
  "tracking",
  "settings",
  "browser",
] as const;
export type AssistantToolGroup = (typeof assistantToolGroupValues)[number];

/**
 * What the assistant needs from the host that is not a workspace-service
 * call: the same orchestration the screens use (a search with its activity
 * feed, an apply batch with its authority, a send), files, and the browser.
 * The desktop main process implements these with the exact functions its
 * IPC routes call, so the assistant and the buttons take one path.
 */
export interface AssistantHostPorts {
  readCommand: RunAssistantReadCommand;
  readPersonalState(): Promise<AssistantPersonalState>;
  /** Store commands registered by the host, shared with the screens. */
  commands?: readonly AssistantToolDefinition[];
  /** Loads store commands on first turn or undo when not provided eagerly. */
  loadCommands?: () => Promise<readonly AssistantToolDefinition[]>;
  /** Saves verified page postings (see `savePageJobs`); never a model tool. */
  savePageJobs(input: {
    postings: readonly JobPosting[];
    pageUrl: string;
    applyOnThisPage?: boolean;
    /** The page's complete vacancy was read, rather than a results card. */
    fullListingRead?: boolean;
  }): Promise<SaveFoundJobsResult>;
  /** Only registered desktop actions; never raw IPC or arbitrary file access. */
  executeAction?(actionId: string, input: unknown): Promise<unknown>;
  /** Includes reading the file before the domain import run is stored. */
  isResumeImportActive?(): boolean;
  /** Freeze an Apply selection (including on-demand resumes) behind a sidebar instruction, without model pagination. */
  resolveReadyJobs?(selection: JobSelectionInput): Promise<number[]>;
  /** Runs a source check (the same as Check this source). */
  checkSource(
    targetId: string,
    options?: { signal?: AbortSignal },
  ): Promise<void>;
  /** Idempotently adds or removes a batch of job sites with provenance and Undo. */
  batchManageJobSources?(
    input: BatchManageJobSourcesInput,
  ): Promise<BatchManageJobSourcesResult & SiteChange>;
  /** Optional override for probing candidate job-source URLs (offline evals/tests). */
  probeJobSources?(
    input: ProbeJobSourcesInput,
  ): Promise<JobSourceProbeResult[]>;
  listDocuments(): Promise<readonly CandidateAsset[]>;
  /** Plain text of one document, bounded; null when it has none. */
  readDocumentText(documentId: string): Promise<string | null>;
  /** The file's bytes for an upload into a page; the model never sees a path. */
  loadDocumentFile(documentId: string): Promise<{
    name: string;
    mimeType: string;
    bytes: Uint8Array;
  }>;
  /** Imports a document into the profile as a resume. */
  importResumeDocument(
    documentId: string,
    options?: { signal?: AbortSignal },
  ): Promise<void>;
  /** The browser, when the host has one. */
  browser?: AssistantBrowserPort;
  /** Makes app navigation visible while preserving every browser tab. */
  prepareAppNavigation?(): Promise<void>;
  /** Tells mounted screens to refresh after the assistant changed something. */
  publishWorkspaceUpdate(): void;
}

export interface AssistantToolResult {
  images?: ModelImageInput[];
  /** A complete, verified action can use its receipt as the reply. */
  canFinish?: boolean;
  /** One plain line: what happened. */
  summary: string;
  /** Compact facts for the model (ids, revisions, changed fields). */
  data?: unknown;
  status?: "done" | "refused" | "failed";
  /** Parts attached to the reply the person sees (change summaries, rows). */
  parts?: AssistantMessagePart[];
  /** Ends the turn after this tool (a question for the person). */
  endTurn?: { reason: string };
}

export interface AssistantHandleStore {
  put(
    summary: string,
    items: readonly unknown[],
  ): {
    handle: string;
    total: number;
  };
  read(
    handle: string,
    cursor: number,
    limit: number,
  ): {
    summary: string;
    items: unknown[];
    total: number;
    next: number | null;
  } | null;
}

/** What one turn offers its tools. Implemented by the session host. */
export interface AssistantTurnSession {
  /** Current provider tool call identity; send effects use it durably. */
  readonly callId?: string | undefined;
  conversationId: string;
  turnId: string;
  /** The person's sidebar message this turn serves; null for continuations. */
  sourceMessage: AssistantMessage | null;
  /** Bound when the message was accepted; switching screens does not change it. */
  context: AssistantContextReference | null;
  signal: AbortSignal;
  /** Throws when the turn was stopped or superseded; call right before a commit. */
  assertCurrent(): void;
  now(): string;
  createId(prefix: string): string;
  handles: AssistantHandleStore;
  /** Page size for reading structured records on the current model route. */
  readonly readPageChars?: number;
  createResultSet(input: {
    kind: AssistantResultSet["kind"];
    label: string;
    itemIds: readonly string[];
    source: AssistantResultSet["source"];
    coverage?: string | null;
    pageItems?: readonly unknown[];
    pageUrl?: string | null;
  }): Promise<AssistantResultSet>;
  /** Replaces a result set's items (collection across pages grows one set). */
  saveResultSet(resultSet: AssistantResultSet): Promise<void>;
  /** The tab lent for this turn, leased on first use (ADR 0038). */
  browserLease(options?: {
    openUrl?: string | null;
    newTab?: boolean;
    tabId?: string;
    applicationResultId?: string;
  }): Promise<AssistantBrowserLease>;
  releaseBrowserLease?(): Promise<void>;
  getResultSet(id: string): Promise<AssistantResultSet | null>;
  listResultSets(): Promise<AssistantResultSet[]>;
  recordChange(input: {
    target: AssistantChangeTarget;
    targetId: string | null;
    summary: string;
    entries: readonly AssistantChangeEntry[];
    undoCommand?: AssistantChangeReceipt["undoCommand"];
  }): Promise<{ receipt: AssistantChangeReceipt; part: AssistantMessagePart }>;
  getReceipt(id: string): Promise<AssistantChangeReceipt | null>;
  listReceipts(): Promise<AssistantChangeReceipt[]>;
  saveReceipt(receipt: AssistantChangeReceipt): Promise<void>;
  createProposal(
    input: Omit<
      AssistantProposal,
      | "id"
      | "conversationId"
      | "messageId"
      | "status"
      | "createdAt"
      | "resolvedAt"
    >,
  ): Promise<{ proposal: AssistantProposal; part: AssistantMessagePart }>;
  grants: {
    list(): Promise<AssistantInstructionGrant[]>;
    save(grant: AssistantInstructionGrant): Promise<void>;
  };
  plans: {
    active(): Promise<AssistantTaskPlan | null>;
    save(plan: AssistantTaskPlan): Promise<void>;
  };
  /** Registers a background run whose end continues this conversation. */
  /**
   * Continues the conversation when the run ends. `resumed` is for a run that
   * paused and is carrying on again (a Needs you step was answered): its end
   * is taken only after it has been seen working again, or after a grace
   * period, so the paused state it is leaving does not count as the end.
   *
   * `follow` is for a run the person started elsewhere that the chat only
   * follows for them, and that the caller has just read as pending or under
   * way: its first end is reported without a grace period, and Stop or
   * deleting the chat ends the follow-up without cancelling the run. Without
   * it the chat owns the run, and Stop cancels it.
   */
  watchRun(
    run: AssistantRunRef,
    note: string,
    options?: { resumed?: boolean; follow?: boolean },
  ): Promise<void>;
  askQuestion(
    prompt: string,
    options: readonly string[],
    needsYouRequestId?: string | null,
  ): Promise<string>;
  reportProgress(text: string): Promise<void>;
  reportGap(text: string): Promise<void>;
  searchConversation(
    query: string,
    limit: number,
  ): Promise<
    { messageId: string; createdAt: string; role: string; excerpt: string }[]
  >;
  /** True the first time this conversation reads the profile. */
  firstProfileRead(): Promise<boolean>;
  openInApp(route: string): Promise<AssistantNavigationDisplay | void> | void;
  /** The route can see images (screenshots are useful). */
  visionAvailable: boolean;
}

export interface AssistantToolContext {
  service: AssistantWorkspaceCommands;
  ports: AssistantHostPorts;
  session: AssistantTurnSession;
}

export interface AssistantToolDefinition<
  TSchema extends ZodTypeAny = ZodTypeAny,
> {
  name: string;
  /** Earlier Assistant executors replaced by this screen command. */
  replaces?: readonly string[];
  group: AssistantToolGroup;
  description: string;
  /** JSON schema the model sees; the zod schema is the truth. */
  parameters: {
    type: "object";
    properties: Record<string, unknown>;
    required?: string[];
  };
  input: TSchema;
  label(input: Record<string, unknown>): string;
  /** `external` reaches beyond the app (a site, an employer). */
  effect: "read" | "local_write" | "external";
  // Method syntax keeps definitions with different input schemas assignable
  // to one catalog list; the zod schema is what actually guards the input.
  execute(
    input: z.infer<TSchema>,
    context: AssistantToolContext,
  ): Promise<AssistantToolResult>;
}
