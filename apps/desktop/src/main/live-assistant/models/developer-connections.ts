import {
  LiveDeveloperRouteSchema,
  type LiveDeveloperRoute,
  type LiveDeveloperSettings,
  AiReasoningEffortSchema,
  type LiveDeveloperConnection,
  type LiveDeveloperTool,
  type LiveModelChoice,
} from "@nestor/contracts";
import type {
  LiveAnswerChoice,
  LiveAssistant,
  LiveRoute,
} from "@nestor/live-assistant";
import {
  catalogTextOnly,
  liveContextWindow,
  type LiveAnswerModel,
  modelMaker,
} from "@nestor/ai-providers";
import {
  createLocalCliAnswerModel,
  findLocalCli,
  LOCAL_CLI_NAMES,
  LOCAL_CLI_SIGN_IN,
  localCliModels,
  localCliStatus,
} from "@nestor/ai-providers/local-cli";
import { modelCatalog } from "../../services/model-catalog";
import { proxyRoute, readProxy } from "./developer-proxy";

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
function developerChoice({
  developer,
  stage,
  task,
}: Pick<
  LiveAnswerChoice,
  "developer" | "stage" | "task"
>): LiveDeveloperRoute | null {
  if (!developerSwitchedOn()) return null;
  const chosen = (task && developer[task]) ?? developer[stage];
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

type Tool = "claude" | "codex";
type Login = ReturnType<typeof localCliStatus>;
const checking = new Map<Tool, Login>();
const signedIn = new Map<Tool, boolean | null>();

// Routes are built synchronously. Share the same asynchronous check between
// startup and Settings, without running a login command for every question.
function checkLogin(cli: NonNullable<ReturnType<typeof findLocalCli>>) {
  const { tool } = cli;
  const pending = checking.get(tool);
  if (pending) return pending;
  const check = localCliStatus(cli)
    .then((result) => {
      signedIn.set(tool, result.signedIn);
      return result;
    })
    .finally(() => checking.delete(tool));
  checking.set(tool, check);
  return check;
}

/** Check only selected tools at launch, without asking a model or reading a key. */
export function checkSelectedLogins(core: LiveAssistant, rebuild: () => void) {
  if (!developerSwitchedOn()) return;
  const { status } = core.getState();
  const routes = [
    status.answer,
    status.practice,
    ...Object.values(status.overrides ?? {}),
  ];
  const tools = new Set(routes.map((route) => route?.local?.tool));
  for (const tool of tools) {
    if (!tool || tool === "proxy") continue;
    const cli = findLocalCli(tool);
    if (cli) void checkLogin(cli).then(rebuild);
  }
}

function cliRoute(
  local: LiveDeveloperRoute & { tool: "claude" | "codex" },
): LiveRoute<LiveAnswerModel> {
  const name = LOCAL_CLI_NAMES[local.tool];
  const label = `${name} · ${local.model}`;
  const cli = findLocalCli(local.tool);
  if (!cli)
    return { ok: false, label, local, detail: `${name} isn’t installed.` };
  const login = signedIn.get(local.tool);
  if (!login) {
    const detail =
      login === undefined
        ? `Checking ${name} sign-in…`
        : login === false
          ? `Sign in to ${name}, then check again in AI model settings.`
          : `Couldn’t check ${name} sign-in. Try again in AI model settings.`;
    return { ok: false, label, local, detail };
  }
  return {
    ok: true,
    label,
    local,
    access: local.tool,
    value: createLocalCliAnswerModel(cli, {
      model: local.model,
      reasoningEffort: local.reasoningEffort,
      contextWindowTokens: liveContextWindow(
        modelCatalog(),
        "custom",
        local.model,
      ),
      textOnly: catalogTextOnly(modelCatalog(), "custom", local.model),
    }),
  };
}

/** The route through one tool, whether or not it was chosen. */
export function toolRoute(route: LiveDeveloperRoute, proxyUrl: string | null) {
  const { tool } = route;
  return tool === "proxy"
    ? proxyRoute(route, proxyUrl)
    : cliRoute({ ...route, tool });
}

/** Null where the provider answers. */
export function developerRoute(choice: LiveAnswerChoice) {
  const chosen = developerChoice(choice);
  return chosen && toolRoute(chosen, choice.developer.proxyUrl);
}

const windows = process.platform === "win32";
/** As their makers give it. */
const INSTALL = {
  claude: windows
    ? "irm https://claude.ai/install.ps1 | iex"
    : "curl -fsSL https://claude.ai/install.sh | bash",
  codex: "npm install -g @openai/codex",
};
const RUN = " Run this in a terminal, then check again.";

async function command(
  tool: "claude" | "codex",
): Promise<LiveDeveloperConnection> {
  const cli = findLocalCli(tool);
  const not = (detail: string, run: string) => ({
    tool,
    ready: false,
    detail: detail + RUN,
    command: run,
    models: [],
  });
  if (!cli) return not("Not installed.", INSTALL[tool]);
  const [{ version, signedIn }, models] = await Promise.all([
    checkLogin(cli),
    localCliModels(cli),
  ]);
  if (signedIn === null)
    return {
      tool,
      ready: false,
      detail: "Couldn’t check sign-in. Try again.",
      models: [],
    };
  if (!signedIn) return not("Not signed in.", LOCAL_CLI_SIGN_IN[tool]);
  const detail = version ? "Signed in · Version " + version : "Signed in";
  return { tool, ready: true, detail, models };
}

async function proxy(saved: string | null): Promise<LiveDeveloperConnection> {
  const { ids, ...state } = await readProxy(saved);
  const efforts = AiReasoningEffortSchema.options;
  const models = ids.map((id) => ({ model: id, label: id, efforts }));
  return { tool: "proxy", ...state, models };
}

export const readConnection = (
  tool: LiveDeveloperTool,
  { proxyUrl }: LiveDeveloperSettings,
) => (tool === "proxy" ? proxy(proxyUrl) : command(tool));

const providerName = (tool: LiveDeveloperTool) =>
  tool === "proxy" ? "Proxy" : LOCAL_CLI_NAMES[tool];
const MAKER = { claude: "Claude", codex: "OpenAI", proxy: null };

/** For the model switcher in a call: what the tool that answers there accepts. */
export async function developerModels(
  developer: LiveDeveloperSettings,
): Promise<LiveModelChoice[]> {
  const tools = new Set<LiveDeveloperTool>();
  const live = developerChoice({ developer, stage: "live" });
  if (live) tools.add(live.tool);
  for (const task of ["technical", "vision"] as const) {
    const selected = developerChoice({ developer, stage: "live", task });
    if (selected) tools.add(selected.tool);
  }
  const connections = await Promise.all(
    [...tools].map((tool) => readConnection(tool, developer)),
  );
  const catalog = modelCatalog();
  return connections.flatMap(({ tool, models }) =>
    models.map(
      ({ model, label, efforts }): LiveModelChoice => ({
        providerId: "custom",
        provider: providerName(tool),
        model,
        label,
        maker: MAKER[tool] ?? modelMaker(model) ?? "Other",
        family: null,
        released: null,
        status: null,
        contextWindowTokens: liveContextWindow(catalog, "custom", model),
        reasoning: true,
        tool,
        efforts,
      }),
    ),
  );
}
