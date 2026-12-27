import { LIVE_KEY_REFUSED, LIVE_UNREACHED } from "@nestor/contracts";

/** What went wrong with an answer, as the person needs to know it. */
type FailureKind =
  | "offline"
  | "local"
  | "dropped"
  | "slow"
  | "key"
  | "forbidden"
  | "credit"
  | "limit"
  | "busy"
  | "down"
  | "picture"
  | "blocked"
  | "too-long"
  | "no-model"
  | "empty"
  | "unreadable"
  | "refused";

const WORDS: Record<FailureKind, string> = {
  offline: LIVE_UNREACHED,
  local: "The AI model’s app on this computer isn’t running. Start it first.",
  dropped: "The connection dropped before the answer came. Try again.",
  slow: "Your AI provider took too long. Try again, or choose another model.",
  key: "Your AI provider " + LIVE_KEY_REFUSED,
  forbidden:
    "Your AI key can’t use this model. Choose another one in settings.",
  credit:
    "Your AI provider account is out of credit. Add credit, then try again.",
  limit:
    "Your AI provider is limiting requests. Wait a moment, then try again.",
  busy: "Your AI provider is overloaded. Try again, or choose another model.",
  down: "Your AI provider isn’t answering. Try again, or choose another model.",
  picture:
    "This model couldn’t read the picture. Choose another model, or ask without it.",
  blocked: "Your AI provider blocked this answer. Ask it in other words.",
  "too-long": "This call is too long for the model. Choose a larger one.",
  "no-model": "Your AI provider doesn’t have this model. Choose another one.",
  empty: "The model sent no answer. Try again.",
  unreadable:
    "The reply didn’t come from your AI provider. Check your internet connection and the provider’s address.",
  refused:
    "Your AI provider refused the request. Try again, or choose another model.",
};
/** Said instead when part of the answer is already on screen. */
const CUT_OFF: Partial<Record<FailureKind, string>> = {
  dropped: "The connection dropped.",
  unreadable: "The connection dropped.",
  blocked: "Your AI provider stopped the answer.",
};

/** A failed answer in plain words. The provider's own go to the error log. */
export class LiveModelError extends Error {
  override readonly name = "LiveModelError";
  constructor(
    readonly kind: FailureKind,
    partial = false,
    provider = "Your AI provider",
  ) {
    super(
      partial
        ? `${CUT_OFF[kind] ?? "Your AI provider stopped part-way."} This answer isn’t complete.`
        : kind === "key"
          ? WORDS.key.replace("Your AI provider", provider)
          : WORDS[kind],
    );
  }
}

interface Facts {
  readonly status: number | undefined;
  /** Error names, codes and messages, outermost first. */
  readonly words: string;
}

const text = (value: unknown) => (typeof value === "string" ? value : "");

/** The library wraps errors in errors; what happened is somewhere inside. */
function facts(error: unknown): Facts {
  let status: number | undefined;
  const words: string[] = [];
  let next: unknown = error;
  for (let depth = 0; next && depth < 8; depth++) {
    if (typeof next !== "object") {
      words.push(text(next));
      break;
    }
    const e = next as Record<string, unknown>;
    if (typeof e.statusCode === "number") status ??= e.statusCode;
    words.push(
      [e.name, e.code, e.type, e.message, e.responseBody]
        .map(text)
        .filter(Boolean)
        .join(" "),
    );
    next = e.lastError ?? e.cause ?? e.error;
  }
  return { status, words: words.join(" | ") };
}

export const modelErrorStatus = (error: unknown) => facts(error).status;

/** Google refuses a wrong or expired key with a 400. */
export const KEY_REFUSED = /API_KEY_INVALID|valid API key|API key expired/iu;

/** What a provider says decides first: they disagree about statuses. */
const SAID: readonly (readonly [FailureKind, RegExp])[] = [
  // A program on this computer that passes the request on says it like this.
  ["offline", /no such host|network is unreachable|no route to host/iu],
  [
    "too-long",
    /input too long|context_length_exceeded|maximum context length|context window.*exceed|prompt.*too (?:long|large)|too many (?:input )?tokens|request too large/iu,
  ],
  [
    "credit",
    /insufficient_(?:quota|credits?|balance)|insufficient (?:credits?|balance|funds)|credit balance|exceeded your current quota|billing/iu,
  ],
  [
    "blocked",
    /content[_ ](?:filter|policy|management)|safety (?:system|filter)|response was filtered/iu,
  ],
  ["key", KEY_REFUSED],
  // OpenRouter answers 404 and local servers 500 for a model that reads none.
  [
    "picture",
    /support(?:s|ing)? (?:for )?(?:image|vision)|image (?:input|content)s? (?:is |are )?not supported/iu,
  ],
  ["busy", /overloaded|at capacity|server is busy/iu],
];
const NO_MODEL =
  /model_not_found|model\b.{0,80}(?:does not exist|not found|unavailable|not supported)/iu;
const PICTURE = /\b(?:image|vision|media[_ ]type|multimodal)/iu;

/** In Node's words, and in Chromium's (net::ERR_...). */
const DROPPED =
  /other side closed|ECONNRESET|EPIPE|terminated|socket|ERR_CONNECTION_(?:RESET|CLOSED|ABORTED)|ERR_EMPTY_RESPONSE|ERR_NETWORK_(?:CHANGED|IO_SUSPENDED)|ERR_(?:HTTP2|QUIC)_|ERR_INCOMPLETE_CHUNKED/iu;

const BY_STATUS: Readonly<Record<number, FailureKind>> = {
  401: "key",
  402: "credit",
  403: "forbidden",
  404: "no-model",
  408: "slow",
  413: "too-long",
  429: "limit",
  504: "slow",
  529: "busy",
};

function refusal(status: number, words: string): FailureKind {
  const known = BY_STATUS[status];
  if (known) return known;
  if (status >= 500) return "down";
  if (PICTURE.test(words)) return "picture";
  return NO_MODEL.test(words) ? "no-model" : "refused";
}

function kindOf({ status, words }: Facts, local: boolean): FailureKind {
  const said = SAID.find(([, pattern]) => pattern.test(words));
  if (said) return said[0];
  if (status && status >= 400) return refusal(status, words);
  if (/\bUND_ERR_(?:HEADERS|BODY)_TIMEOUT|TimeoutError/u.test(words))
    return "slow";
  if (DROPPED.test(words)) return "dropped";
  if (/Cannot connect|fetch failed|ENOTFOUND|ECONNREFUSED|EAI_/u.test(words))
    return local ? "local" : "offline";
  if (/AI_StreamProviderError/u.test(words)) return "down";
  return "unreadable";
}

const isLocal = (url: string) =>
  /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?=[:/]|$)/iu.test(url);

/** Never the request itself: it holds the call and the pictures. */
export function modelFailure(
  error: unknown,
  from: {
    readonly baseUrl: string;
    readonly apiKey: string;
    readonly partial: boolean;
    readonly provider?: string | undefined;
  },
) {
  const found = facts(error);
  const failure =
    error instanceof LiveModelError
      ? new LiveModelError(error.kind, from.partial)
      : new LiveModelError(
          kindOf(found, isLocal(from.baseUrl)),
          from.partial,
          from.provider,
        );
  const words =
    from.apiKey.length >= 8
      ? found.words.replaceAll(from.apiKey, "[key]")
      : found.words;
  console.error(
    "[Live Assistant] The AI request failed:",
    failure.kind,
    found.status ?? "no status",
    words.replace(/\bsk-[\w-]+/gu, "[key]").slice(0, 600),
  );
  return failure;
}
