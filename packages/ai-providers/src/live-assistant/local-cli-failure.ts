import { LOCAL_CLI_NAMES, type LocalCli } from "./local-cli-command";

type Kind = "signed-out" | "limit" | "model" | "old" | "offline" | "slow";
type Tool = LocalCli["tool"];

/** What a developer runs in a terminal to put it right. */
export const LOCAL_CLI_SIGN_IN = {
  claude: "claude auth login",
  codex: "codex login",
} as const satisfies Record<Tool, string>;

/** What the tools say themselves, on standard output or as their last words. */
const SAID: readonly (readonly [Kind, RegExp])[] = [
  [
    "signed-out",
    /not logged in|run \/login|codex login|authentication_(?:failed|error)|no_credential|\b401\b|(?:sign|log) in again|(?:token|session).{0,40}expired/iu,
  ],
  [
    "limit",
    /(?:usage|session|weekly|rate)[ _-]?limit|hit your .{0,40}limit|limit reached|\b429\b|out of credits|insufficient_quota/iu,
  ],
  [
    "model",
    /model.{0,120}(?:not exist|not found|not supported|not have access|unavailable)|(?:issue with|invalid|unknown).{0,30}model|model_not_found/iu,
  ],
  [
    "old",
    /unknown (?:option|feature)|unexpected argument|unrecognized|invalid value '[^']*' for '-|newer version|unknown configuration/iu,
  ],
  [
    "offline",
    /ENOTFOUND|ECONNREFUSED|EAI_AGAIN|unable to connect|connection error|error sending request|failed to lookup/iu,
  ],
];

const words: Record<Kind, (name: string, tool: Tool) => string> = {
  "signed-out": (name, tool) =>
    `${name} is signed out. Run “${LOCAL_CLI_SIGN_IN[tool]}” in a terminal, then try again.`,
  limit: (name) =>
    `You reached the usage limit of ${name}. Wait until it resets, or choose another connection.`,
  model: (name) =>
    `${name} doesn’t accept this model. Choose another one in settings.`,
  old: (name) =>
    `${name} doesn’t work with this version of Nestor. Update it, then try again.`,
  offline: (name) =>
    `${name} couldn’t reach its service. Check your internet connection.`,
  slow: (name) => `${name} took too long. Try again, or choose a lower effort.`,
};

/** Why it gave no answer, in plain words. */
export function localCliFailure(
  tool: Tool,
  said: string,
  { pictures = false, slow = false } = {},
) {
  const name = LOCAL_CLI_NAMES[tool];
  const kind = slow ? "slow" : SAID.find(([, sign]) => sign.test(said))?.[0];
  console.error(`[Live Assistant] ${name} failed:`, kind ?? "unknown");
  if (kind) return new Error(words[kind](name, tool));
  if (!pictures)
    return new Error(
      `${name} couldn’t answer. Try again, or test it in settings.`,
    );
  // Named like a provider's, so it is asked again without earlier pictures.
  return Object.assign(
    new Error(
      `${name} couldn’t read the pictures. Choose another model, or ask without them.`,
    ),
    { kind: "picture" },
  );
}
