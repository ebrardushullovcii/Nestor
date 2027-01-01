import { createHash } from "node:crypto";
import {
  AI_ACCESS_MESSAGES,
  AI_SERVICE_PAUSED_MESSAGE,
  NO_AI_PROVIDER_REASON,
  type AiAccessReason,
  AiRoutingStageSchema,
  type AiRoutingStage,
} from "@nestor/contracts";
import { modelAuthorization } from "../model-requests/model-request-identity";
import type {
  ResolvedAiRouteConfig,
  StageRoutedClientResolution,
} from "./route-env";

export {
  AI_ACCESS_MESSAGES,
  AI_ACCESS_STEPS,
  AI_MODEL_NOT_CONFIGURED_MESSAGE,
  AI_SERVICE_PAUSED_MESSAGE,
  NO_AI_PROVIDER_REASON,
  aiProviderAccessReasonFromMessage,
  isAiProviderAccessMessage,
  type AiAccessReason,
} from "@nestor/contracts";

/** Whose key a call used: the person's own, or the one Nestor ships with. */
export type AiKeyOwner = "person" | "nestor";

/**
 * Whether the AI account behind Nestor's model calls lets them through.
 *
 * A 402 (out of credit), 401 (key not accepted), 403 (no access to the
 * model), or a 429 carrying an account/plan usage-limit refusal or a
 * long reset window refuses calls until the account holder acts. When the
 * key is the person's own (from their settings or local environment), that
 * is a step only they can take: it reaches them once, in Needs you, with
 * the provider's own words and link. When the key is Nestor's bundled one,
 * the person has nothing to do: the app says Nestor's AI service is paused.
 * Either way the work that failed for it waits here, its queue kept, and is
 * picked up again when a later call succeeds. A short transient outage
 * (short 429, 5xx, a timeout) is not an access failure and stays an
 * ordinary retry.
 *
 * A 404 from the model endpoint (`route`: the selected model was retired or
 * the endpoint does not exist) parks work the same way, queues kept, but it
 * is a route setting to fix in Settings > AI, never a Needs you step
 * (ADR 0079: provider and route errors are ours to report).
 */
export interface AiAccessBlock {
  /** Stable for one endpoint and key; never the key itself. */
  readonly id: string;
  /** The AI service's origin, for example `https://opencode.ai`. */
  readonly provider: string;
  readonly reason: AiAccessReason;
  /** The person's own key, or Nestor's bundled one (no step for the person). */
  readonly owner: AiKeyOwner;
  /** What failed work records: plain, and the same for every call. */
  readonly message: string;
  /** The service's own words, when it gave any. */
  readonly providerMessage: string | null;
  /** The first web link in the service's words: its top-up or key page. */
  readonly actionUrl: string | null;
  readonly since: string;
}

export type AiAccessStatus = "unknown" | "available" | "blocked";

/**
 * Thrown when a model-only operation runs without a configured AI provider or
 * API key. Maps structurally to a Settings > AI `route` access failure without
 * string guessing.
 */
export class AiProviderNotConfiguredError extends Error {
  override readonly name = "AiProviderNotConfiguredError";

  constructor(message = NO_AI_PROVIDER_REASON, options?: ErrorOptions) {
    super(message, options);
  }
}

/** The sentence a refusal records for this reason and key owner. */
export function aiAccessMessage(
  reason: AiAccessReason,
  owner: AiKeyOwner,
): string {
  return owner === "nestor"
    ? AI_SERVICE_PAUSED_MESSAGE
    : AI_ACCESS_MESSAGES[reason];
}

/**
 * Keys Nestor ships with, as opposed to keys the person set. Today every
 * key comes from the person's settings or local environment, so none is
 * registered; a distribution that embeds a key registers it where it
 * creates its clients.
 */
const nestorKeys = new Set<string>();

/** Marks a key as Nestor's bundled one: its refusals ask nothing of the person. */
export function markAiKeyAsNestors(apiKey: string): void {
  const key = apiKey.trim();
  if (key) nestorKeys.add(key);
}

/** Whose key these request headers carry. */
export function aiKeyOwnerOf(headers: Record<string, string>): AiKeyOwner {
  for (const [name, value] of Object.entries(headers)) {
    if (!/^(authorization|x-api-key|api-key)$/iu.test(name)) continue;
    if (nestorKeys.has(value.replace(/^Bearer\s+/iu, "").trim()))
      return "nestor";
  }
  return "person";
}

/**
 * A 429 `Retry-After` of 30 minutes or more represents a plan/account quota
 * window (for example a multi-hour or weekly reset), not a short transient
 * burst. Fail fast as an `ai_account` funding pause instead of silently
 * parking work for hours or days.
 */
export const LONG_RETRY_AFTER_ACCOUNT_PAUSE_MS = 30 * 60_000;

/** Formats a positive wait duration concisely for humans (e.g. `4d 21h`, `2h 30m`, `45m`). */
export function formatRetryAfterDuration(ms: number): string {
  const safeMs = Math.max(0, Math.round(ms));
  const totalSeconds = Math.max(1, Math.round(safeMs / 1_000));
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const totalMinutes = Math.floor(totalSeconds / 60);
  if (totalMinutes < 60) return `${totalMinutes}m`;
  const totalHours = Math.floor(totalMinutes / 60);
  if (totalHours < 24) {
    const minutes = totalMinutes % 60;
    return minutes > 0 ? `${totalHours}h ${minutes}m` : `${totalHours}h`;
  }
  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
}

/** Some gateways give their delay only in the error body. */
export function parseAdvisedRetryAfterMs(message: string): number | null {
  const match =
    /(?:retry(?: shortly)?\s*\(?\s*(?:after|in)|try again in)\s*(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|seconds?|minutes?|m|hours?|h|days?|d)\b/i.exec(
      message,
    );
  if (!match) return null;
  const unit = match[2]!.toLowerCase();
  const multiplier =
    unit.startsWith("ms") || unit.startsWith("millisecond")
      ? 1
      : unit.startsWith("m")
        ? 60_000
        : unit.startsWith("h")
          ? 3_600_000
          : unit.startsWith("d")
            ? 86_400_000
            : 1_000;
  return Number(match[1]) * multiplier;
}

/** True when a 429 carries a multi-hour/long-window `Retry-After` that should pause the AI account. */
export function isLongRetryAfterAccountPause(
  status: number,
  retryAfterMs: number | null | undefined,
): boolean {
  return (
    status === 429 &&
    typeof retryAfterMs === "number" &&
    Number.isFinite(retryAfterMs) &&
    retryAfterMs >= LONG_RETRY_AFTER_ACCOUNT_PAUSE_MS
  );
}

/** Structured provider error codes/types/names that identify an account/plan quota refusal. */
export const ACCOUNT_REFUSAL_CODE_PATTERN =
  /^(?:insufficient[_ -]?quota|go_?usage_?limit_?error|usage[_ -]?limit(?:[_ -]?(?:reached|exceeded|exhausted|error))?|quota[_ -]?exceeded|billing[_ -]?hard[_ -]?limit[_ -]?reached|plan[_ -]?limit[_ -]?(?:reached|exceeded|exhausted)|credit[_ -]?balance[_ -]?too[_ -]?low)$/iu;

/** Explicit short-window rate/burst/concurrency limits that remain transient retries. */
const SHORT_WINDOW_RATE_LIMIT_PATTERN =
  /\b(?:per[- ]?(?:second|sec|minute|min)|requests?\/(?:s|sec|m|min)|tokens?\/(?:s|sec|m|min)|(?:rpm|tpm|rps|tps)\b|rate[- ]?limit(?:ed|s|ing)?|concurrency\s+limit|too\s+many\s+requests)\b/iu;

/** Unambiguous account/plan/billing quota exhaustion phrases that override generic rate-limit wording. */
const HARD_ACCOUNT_REFUSAL_PATTERN =
  /insufficient[_ ](?:quota|balance|credits?|funds)|GoUsageLimitError|(?:weekly|monthly|daily|plan|account|billing|spend|credit)\s+(?:usage\s+)?(?:limit|quota|allowance|cap).{0,60}(?:reached|exceeded|exhausted|used up|hit|insufficient)|(?:reached|exceeded|exhausted|used up|hit).{0,40}(?:weekly|monthly|daily|plan|account|billing|spend|credit)\s+(?:usage\s+)?(?:limit|quota|allowance|cap)|(?:plan|monthly quota|account quota|allowance|credits|balance).{0,80}(?:exhausted|used up|insufficient)|(?:exhausted|used up).{0,80}(?:plan|allowance|credits)|quota.{0,80}next month|credit balance is too low|billing[_ -]?hard[_ -]?limit[_ -]?reached|turn on extra usage|upgrade to go plus/i;

/** Broader usage-limit wording that counts as account refusal unless paired with short-window rate-limit text. */
const GENERIC_USAGE_LIMIT_PATTERN =
  /\busage[_ -]?limit[_ -]?(?:reached|exceeded|exhausted|error)\b|\busage\s+limit\s+(?:has\s+been\s+)?(?:reached|exceeded|exhausted|hit)\b/iu;

/**
 * The service's words for an account with no credit, plan quota, or usage
 * allowance left. These are account refusals, not a busy provider: the
 * transport does not retry them, and they are the funding step whatever status
 * carried them (some services send 401 or 429 for an empty balance or weekly
 * usage limit).
 */
export const ACCOUNT_REFUSAL_PATTERN =
  /insufficient[_ ](?:quota|balance|credits?|funds)|GoUsageLimitError|usage[_ -]?limit[_ -]?(?:reached|exceeded|exhausted|error)|usage\s+limit\s+(?:has\s+been\s+)?(?:reached|exceeded|exhausted|hit)|(?:weekly|monthly|daily|plan|account|billing|spend|credit)\s+(?:usage\s+)?(?:limit|quota|allowance|cap).{0,60}(?:reached|exceeded|exhausted|used up|hit|insufficient)|(?:reached|exceeded|exhausted|used up|hit).{0,40}(?:weekly|monthly|daily|plan|account|billing|spend|credit)\s+(?:usage\s+)?(?:limit|quota|allowance|cap)|(?:plan|monthly quota|account quota|allowance|credits|balance).{0,80}(?:exhausted|used up|insufficient)|(?:exhausted|used up).{0,80}(?:plan|allowance|credits)|quota.{0,80}next month|credit balance is too low|billing[_ -]?hard[_ -]?limit[_ -]?reached|turn on extra usage|upgrade to go plus/i;

/**
 * True when an error message and/or structured provider error code indicates
 * account/plan quota exhaustion rather than a short per-minute/per-second burst.
 */
export function isAccountQuotaRefusal(
  message: string,
  errorCode: string | null | undefined = null,
): boolean {
  if (
    typeof errorCode === "string" &&
    ACCOUNT_REFUSAL_CODE_PATTERN.test(errorCode.trim())
  ) {
    return true;
  }
  if (HARD_ACCOUNT_REFUSAL_PATTERN.test(message)) {
    return true;
  }
  if (GENERIC_USAGE_LIMIT_PATTERN.test(message)) {
    return !SHORT_WINDOW_RATE_LIMIT_PATTERN.test(message);
  }
  return false;
}

/** How a status, the service's words, Retry-After, and error code read as an account failure, or null. */
export function describeAiAccessFailure(
  status: number,
  providerMessage: string,
  owner: AiKeyOwner = "person",
  retryAfterMs: number | null = null,
  errorCode: string | null = null,
): Omit<AiAccessBlock, "id" | "provider" | "since"> | null {
  const outOfCredit = isAccountQuotaRefusal(providerMessage, errorCode);
  const effectiveRetryAfterMs =
    retryAfterMs ??
    (status === 429 ? parseAdvisedRetryAfterMs(providerMessage) : null);
  const longRetryAfter = isLongRetryAfterAccountPause(
    status,
    effectiveRetryAfterMs,
  );
  // OpenCode Go returns HTTP 400 for an unavailable model. Ordinary
  // malformed requests must still fail locally without pausing other work.
  const unavailableRoute =
    status === 404 ||
    (status === 400 &&
      (errorCode === "model_not_found" ||
        providerMessage
          .trim()
          .endsWith("Upstream request failed: Model is unavailable.") ||
        providerMessage.trim() === "Model is unavailable."));
  const reason: AiAccessReason | null =
    status === 402 ||
    ((status === 401 || status === 403 || status === 429) &&
      (outOfCredit || longRetryAfter))
      ? "funding"
      : status === 401
        ? "authentication"
        : status === 403
          ? "permission"
          : unavailableRoute
            ? "route"
            : null;
  if (!reason) return null;
  // Nestor's own account is not the person's to fix: its words and links
  // (an account id, a billing page) are not shown to them.
  const words =
    owner === "person"
      ? formatProviderWords(
          providerMessage,
          longRetryAfter ? effectiveRetryAfterMs : null,
          reason === "funding" && outOfCredit,
        )
      : null;
  return {
    reason,
    owner,
    message: aiAccessMessage(reason, owner),
    providerMessage: words,
    actionUrl: words ? firstWebLink(words) : null,
  };
}

function stripRefusalCodePrefix(message: string): string {
  const match = /^\[([^\]]+)\]\s*/u.exec(message);
  if (match && ACCOUNT_REFUSAL_CODE_PATTERN.test(match[1]!.trim())) {
    return message.slice(match[0].length);
  }
  return message;
}

function providerWords(message: string): string | null {
  const text = stripRefusalCodePrefix(message).trim();
  // The transport's own sentence when the service sent no words.
  if (!text || /^Model request failed with status \d+$/u.test(text))
    return null;
  return text.length > 2_000 ? `${text.slice(0, 1_999)}…` : text;
}

function formatProviderWords(
  message: string,
  longRetryAfterMs: number | null,
  isQuotaRefusal = false,
): string | null {
  const words = providerWords(message);
  if (
    longRetryAfterMs === null ||
    !Number.isFinite(longRetryAfterMs) ||
    longRetryAfterMs < LONG_RETRY_AFTER_ACCOUNT_PAUSE_MS
  ) {
    if (!words && isQuotaRefusal) {
      return "AI provider usage limit reached. Update your AI plan or switch models in Settings > AI.";
    }
    return words;
  }
  const window = formatRetryAfterDuration(longRetryAfterMs);
  if (!words) {
    return `AI provider usage limit reached — resets in ${window}. Update your AI plan or switch models in Settings > AI.`;
  }
  const alreadyStatesReset =
    /\b(?:resets?\s+in|try\s+again\s+in|retry\s+(?:in|after))\b/iu.test(
      words,
    ) || words.toLowerCase().includes(window.toLowerCase());
  const withWindow = alreadyStatesReset
    ? words
    : `${words.replace(/\.+$/u, "")} — resets in ${window}.`;
  return withWindow.length > 2_000
    ? `${withWindow.slice(0, 1_999)}…`
    : withWindow;
}

function firstWebLink(text: string): string | null {
  for (const match of text.matchAll(/https?:\/\/[^\s<>"'`]+/gu)) {
    const candidate = match[0].replace(/[).,;:!?\]]+$/u, "");
    try {
      const url = new URL(candidate);
      if (url.protocol === "https:" || url.protocol === "http:")
        return url.href;
    } catch {
      // Not a link after all; look for the next one.
    }
  }
  return null;
}

/** How long a refused account waits between checks when nothing else calls. */
export const AI_ACCESS_RECHECK_MS = 5 * 60_000;

type Listener = (status: AiAccessStatus) => void;
type Recheck = () => boolean;
type RefusalListener = (block: AiAccessBlock) => void;

let status: AiAccessStatus = "unknown";
let requestSequence = 0;
/** Orders request starts and provider refusals, including ones in the same millisecond. */
export function nextAiProviderRequestSeq(): number {
  return ++requestSequence;
}
interface CredentialRejection {
  status: number;
  providerMessage: string;
  errorCode: string | null;
  retryAfterMs: number | null;
  retryAt: number;
}
const blocks = new Map<
  string,
  AiAccessBlock & {
    retryAt: number;
    quotaResetAt: number | null;
    blockedAtSeq: number;
    rejections: WeakMap<typeof fetch, CredentialRejection>;
  }
>();
const listeners = new Set<Listener>();
const refusalListeners = new Set<RefusalListener>();
const rechecks: {
  check: Recheck;
  stages: readonly AiRoutingStage[] | undefined;
}[] = [];
// A reply from a request already in flight when its account was removed
// belongs to the caller, but no longer describes the app's AI access.
const retiredAt = new Map<string, number>();
let lastAttemptAt = 0;
let timer: ReturnType<typeof setTimeout> | null = null;

function emit(): void {
  for (const listener of [...listeners]) {
    try {
      listener(status);
    } catch {
      /* One listener's failure never stops the others hearing it. */
    }
  }
}

/** A refusal as callers see it, without the transport's own timing. */
function publicBlock(block: AiAccessBlock): AiAccessBlock {
  return {
    id: block.id,
    provider: block.provider,
    reason: block.reason,
    owner: block.owner,
    message: block.message,
    providerMessage: block.providerMessage,
    actionUrl: block.actionUrl,
    since: block.since,
  };
}

function blockId(credentials: string): string {
  return createHash("sha256").update(credentials).digest("hex").slice(0, 16);
}

function schedule(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  // Nothing waits on the account: nothing to check.
  if (status !== "blocked" || rechecks.length === 0) return;
  const earliestRetry = Math.min(
    ...[...blocks.values()].map((block) => block.retryAt),
  );
  const at = Math.max(
    earliestRetry + 1_000,
    lastAttemptAt + AI_ACCESS_RECHECK_MS,
    Date.now() + 1_000,
  );
  timer = setTimeout(() => {
    timer = null;
    runAiAccessRechecks();
  }, at - Date.now());
  timer.unref?.();
}

/**
 * Asks the work that waits on the account to try one item again. The first
 * one that starts something is the check; its success or refusal says the
 * rest.
 */
export function runAiAccessRechecks(
  changed?: ReadonlySet<AiRoutingStage>,
): boolean {
  if (!changed) lastAttemptAt = Date.now();
  let started = false;
  for (const { check, stages } of [...rechecks]) {
    if (changed && stages && !stages.some((stage) => changed.has(stage)))
      continue;
    try {
      if (check()) {
        started = true;
        break;
      }
    } catch {
      /* A failing check hands over to the next one. */
    }
  }
  schedule();
  return started;
}

/** Same account across model and API paths, without keeping its key in the map. */
export function modelCredentialId(
  url: string,
  headers: Record<string, string>,
): string {
  let origin = url;
  try {
    origin = new URL(url).origin;
  } catch {
    // The transport also accepts scripted URLs.
  }
  const authorization = Object.entries(headers)
    .filter(([name]) => /^(authorization|x-api-key|api-key)$/i.test(name))
    .map(([, value]) => value)
    .join("|");
  return createHash("sha256")
    .update(`${origin}|${authorization}`)
    .digest("hex");
}

function routeAccount(route: ResolvedAiRouteConfig): string | null {
  return route.apiKey
    ? modelCredentialId(route.baseUrl, modelAuthorization(route.apiKey))
    : null;
}

type AccessRouting = Pick<StageRoutedClientResolution, "primary" | "stages">;

/**
 * Saving Settings is not a successful request. Retire only departed accounts,
 * preserve refusals on other routes and let one waiting task try the new route.
 */
export function aiRoutingChanged(
  before: AccessRouting,
  after: AccessRouting,
): void {
  const previous = new Set<string>();
  const current = new Set<string>();
  const changed = new Set<AiRoutingStage>();
  for (const stage of AiRoutingStageSchema.options) {
    const from = before.stages[stage] ?? before.primary;
    const to = after.stages[stage] ?? after.primary;
    const oldId = routeAccount(from);
    const newId = routeAccount(to);
    if (oldId) previous.add(oldId);
    if (newId) current.add(newId);
    if (
      !newId ||
      (oldId === newId &&
        from.model === to.model &&
        from.apiMode === to.apiMode &&
        from.baseUrl === to.baseUrl)
    )
      continue;
    const block = blocks.get(newId);
    if (block) block.rejections = new WeakMap();
    if (!oldId || blocks.has(oldId) || block) changed.add(stage);
  }
  let removed = false;
  for (const id of previous) {
    if (current.has(id)) continue;
    retiredAt.set(id, nextAiProviderRequestSeq());
    if (blocks.delete(id)) removed = true;
  }
  if (removed) {
    if (!blocks.size) status = "unknown";
    schedule();
    emit();
  }
  if (changed.size) runAiAccessRechecks(changed);
}

/** A transport's pause belongs to the current block and expires with it. */
export function cachedAiProviderRejection(
  credentials: string,
  fetchImpl: typeof fetch,
) {
  const block = blocks.get(credentials);
  const rejection = block?.rejections.get(fetchImpl);
  if (!block || !rejection || rejection.retryAt <= Date.now()) return;
  // Replay the refusal to waiting work without recording a new provider reply.
  notifyRefused(block);
  return rejection;
}

export function resetModelCredentialRejections(): void {
  for (const block of blocks.values()) block.rejections = new WeakMap();
}

/**
 * Check the refused AI account again now, without waiting for the
 * transport's pause: the person says they topped it up or fixed the key.
 * True when waiting work started a call to find out.
 */
export function checkAiAccessAgain(): boolean {
  resetModelCredentialRejections();
  return runAiAccessRechecks();
}

/**
 * The person started work again themselves: let its calls reach the
 * service now instead of answering from the transport's pause.
 */
export function letAiCallsThroughNow(): void {
  resetModelCredentialRejections();
}

/** A model call the account refused. `retryAt` is when the transport tries it again. */
export function noteAiProviderAccessFailure(input: {
  credentials: string;
  startedSeq?: number;
  provider: string;
  status: number;
  providerMessage: string;
  errorCode?: string | null;
  retryAfterMs?: number | null;
  retryAt: number;
  fetchImpl: typeof fetch;
  owner?: AiKeyOwner;
}): void {
  if (
    input.startedSeq !== undefined &&
    input.startedSeq < (retiredAt.get(input.credentials) ?? 0)
  )
    return;
  const retryAfterMs = input.retryAfterMs ?? null;
  const errorCode = input.errorCode ?? null;
  const failure = describeAiAccessFailure(
    input.status,
    input.providerMessage,
    input.owner,
    retryAfterMs,
    errorCode,
  );
  if (!failure) return;
  const existing = blocks.get(input.credentials);
  const quotaResetAt = isLongRetryAfterAccountPause(input.status, retryAfterMs)
    ? Math.max(Date.now() + retryAfterMs!, existing?.quotaResetAt ?? 0)
    : (existing?.quotaResetAt ?? null);
  const next = {
    id: blockId(input.credentials),
    provider: input.provider,
    ...failure,
    // A renewed refusal can arrive without a fresh explanation.
    providerMessage:
      failure.providerMessage ?? existing?.providerMessage ?? null,
    actionUrl: failure.providerMessage
      ? failure.actionUrl
      : (existing?.actionUrl ?? null),
    since: existing?.since ?? new Date().toISOString(),
    blockedAtSeq: nextAiProviderRequestSeq(),
    retryAt: Math.max(input.retryAt, existing?.retryAt ?? 0),
    quotaResetAt,
    rejections:
      existing?.rejections ?? new WeakMap<typeof fetch, CredentialRejection>(),
  };
  if (
    input.status === 401 ||
    input.status === 402 ||
    failure.reason === "funding" ||
    failure.reason === "route"
  ) {
    next.rejections.set(input.fetchImpl, {
      status: input.status,
      providerMessage: input.providerMessage,
      errorCode,
      retryAfterMs,
      retryAt: input.retryAt,
    });
  }
  const changed =
    status !== "blocked" ||
    !existing ||
    existing.reason !== next.reason ||
    existing.providerMessage !== next.providerMessage;
  if (!existing || input.retryAt > existing.retryAt)
    lastAttemptAt = Math.max(lastAttemptAt, Date.now());
  blocks.set(input.credentials, next);
  status = "blocked";
  schedule();
  if (changed) emit();
  notifyRefused(next);
}

function notifyRefused(refused: AiAccessBlock): void {
  // Every refusal, before the caller hears it: work that leases more
  // (a search) stops taking new items at the first one.
  const block = publicBlock(refused);
  for (const listener of [...refusalListeners]) {
    try {
      listener({ ...block });
    } catch {
      /* One listener's failure never stops the others hearing it. */
    }
  }
}

/** A model call that went through: the account behind it lets calls through. */
export function noteAiProviderRequestSucceeded(
  credentials: string,
  startedSeq: number,
): void {
  if (startedSeq < (retiredAt.get(credentials) ?? 0)) return;
  const block = blocks.get(credentials);
  if (block && startedSeq < block.blockedAtSeq) return;
  const hadBlock = blocks.delete(credentials);
  if (blocks.size > 0) {
    if (hadBlock) emit();
    return;
  }
  if (status === "available") return;
  status = "available";
  schedule();
  emit();
}

export function aiAccessStatus(): AiAccessStatus {
  return status;
}

/**
 * Earliest wall-clock timestamp (ms) when an active AI account block is due
 * for a scheduled recovery probe (the quota reset time when known, otherwise
 * the transport's retry pause), or null when not blocked.
 */
export function aiAccessNextRetryAt(): number | null {
  if (status !== "blocked" || blocks.size === 0) return null;
  return Math.min(
    ...[...blocks.values()].map((block) =>
      Math.max(block.retryAt, block.quotaResetAt ?? 0),
    ),
  );
}

/** The accounts refusing calls now, oldest first. */
export function aiAccessBlocks(): AiAccessBlock[] {
  return [...blocks.values()]
    .sort((a, b) => a.since.localeCompare(b.since))
    .map(publicBlock);
}

/**
 * The refusals the person fixes in Needs you. A retired model or missing
 * route is a Settings > AI fix reported on the paused work, never a Needs
 * you step (ADR 0079).
 */
export function aiAccessNeedsYouBlocks(): AiAccessBlock[] {
  return aiAccessBlocks().filter((block) => block.reason !== "route");
}

/** Hears every change of status, and changes to the refusals while blocked. */
export function onAiAccessChange(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Hears every refused call, synchronously, before its caller does. */
export function onAiAccessRefused(listener: RefusalListener): () => void {
  refusalListeners.add(listener);
  return () => {
    refusalListeners.delete(listener);
  };
}

/**
 * Registers waiting work for the periodic check while the account refuses
 * calls: return true when it started one item again.
 */
export function onAiAccessRecheck(
  check: Recheck,
  stages?: readonly AiRoutingStage[],
): () => void {
  const registration = { check, stages };
  rechecks.push(registration);
  schedule();
  return () => {
    const index = rechecks.indexOf(registration);
    if (index >= 0) rechecks.splice(index, 1);
    schedule();
  };
}

/** Test seam: forget what calls reported. */
export function resetAiAccessState(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  status = "unknown";
  blocks.clear();
  retiredAt.clear();
  listeners.clear();
  refusalListeners.clear();
  rechecks.length = 0;
  nestorKeys.clear();
  lastAttemptAt = 0;
}
