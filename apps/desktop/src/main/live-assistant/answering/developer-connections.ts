import { liveContextWindow, modelMaker } from "@nestor/ai-providers";
import {
  findLocalCli,
  LOCAL_CLI_NAMES,
  LOCAL_CLI_SIGN_IN,
  localCliModels,
  localCliStatus,
} from "@nestor/ai-providers/local-cli";
import {
  AiReasoningEffortSchema,
  type LiveDeveloperConnection,
  type LiveDeveloperSettings,
  type LiveDeveloperTool,
  type LiveModelChoice,
} from "@nestor/contracts";
import { modelCatalog } from "../../services/model-catalog";
import { developerChoice } from "./developer-choice";
import { readProxy } from "./developer-proxy";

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
    localCliStatus(cli),
    localCliModels(cli),
  ]);
  if (!signedIn) return not("Not signed in.", LOCAL_CLI_SIGN_IN[tool]);
  const detail = version ? "Version " + version : "Signed in";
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
  const tool = developerChoice({ developer, stage: "live" })?.tool;
  if (!tool) return [];
  const { models } = await readConnection(tool, developer);
  const catalog = modelCatalog();
  return models.map(({ model, label, efforts }) => ({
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
  }));
}
