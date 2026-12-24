import {
  LiveDeveloperRouteSchema,
  type LiveDeveloperRoute,
  type LiveDeveloperSettings,
} from "@nestor/contracts";
import type { LiveAnswerChoice, LiveAssistant } from "@nestor/live-assistant";

/**
 * Development builds only, as everything in the `developer-` files: whoever
 * calls them asks `import.meta.env.DEV` first, so none of it is in a build for
 * people.
 */
export const developerSwitchedOn = () =>
  process.env.NESTOR_DEV_CONNECTIONS === "1" ||
  !!process.env.NESTOR_LIVE_LOCAL_CLI;

/** Picked in the model switcher for the tool the environment names. Kept for this run. */
let picked: Pick<LiveDeveloperRoute, "model" | "reasoningEffort"> | undefined;

/** The proxy reads `model(effort)`, and that suffix beats the request's effort. */
function proxyModel(name: string): LiveDeveloperRoute {
  const [, model, reasoningEffort] = /^(.+)\(([^()]+)\)$/.exec(name) ?? [];
  const split = LiveDeveloperRouteSchema.safeParse({
    tool: "proxy",
    model,
    reasoningEffort,
  });
  // Any other suffix, such as a token budget, is the proxy's to read.
  return split.success
    ? split.data
    : { tool: "proxy", model: name, reasoningEffort: "low" };
}

function fromEnvironment(): LiveDeveloperRoute | null {
  const reasoningEffort = "low";
  switch (process.env.NESTOR_LIVE_LOCAL_CLI) {
    case "claude":
      return { tool: "claude", model: "haiku", reasoningEffort };
    case "codex":
      return { tool: "codex", model: "default", reasoningEffort };
    case "cliproxy":
      return proxyModel(process.env.NESTOR_LIVE_CLIPROXY_MODEL?.trim() ?? "");
    default:
      return null;
  }
}

/** The tool that answers then, or null for the provider. */
export function developerChoice({
  developer,
  stage,
}: Pick<LiveAnswerChoice, "developer" | "stage">): LiveDeveloperRoute | null {
  if (!developerSwitchedOn()) return null;
  const chosen = developer[stage];
  if (chosen) return chosen === "provider" ? null : chosen;
  const named = fromEnvironment();
  return named && { ...named, ...picked };
}

/** From the model switcher in a call. */
export function chooseDeveloperModel(
  core: Pick<LiveAssistant, "getState" | "updateSettings">,
  { tool, model, reasoningEffort }: LiveDeveloperRoute,
) {
  const { developer } = core.getState().settings;
  const next = {
    model: tool === "proxy" ? model.replace(/\([^()]*\)$/, "") : model,
    reasoningEffort,
  };
  const live: LiveDeveloperSettings["live"] = developer.live;
  if (live && live !== "provider")
    return core.updateSettings({ developer: { live: { tool, ...next } } });
  picked = next;
  // An empty update rebuilds the routes and saves nothing new.
  core.updateSettings({});
}
