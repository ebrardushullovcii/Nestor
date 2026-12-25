import {
  catalogTextOnly,
  liveContextWindow,
  type LiveAnswerModel,
} from "@nestor/ai-providers";
import {
  createLocalCliAnswerModel,
  findLocalCli,
  LOCAL_CLI_NAMES,
} from "@nestor/ai-providers/local-cli";
import type { LiveDeveloperRoute } from "@nestor/contracts";
import type { LiveAnswerChoice, LiveRoute } from "@nestor/live-assistant";
import { modelCatalog } from "../../services/model-catalog";
import { developerChoice } from "./developer-choice";
import { proxyRoute } from "./developer-proxy";

function cliRoute(
  local: LiveDeveloperRoute & { tool: "claude" | "codex" },
): LiveRoute<LiveAnswerModel> {
  const name = LOCAL_CLI_NAMES[local.tool];
  const label = `${name} · ${local.model}`;
  const cli = findLocalCli(local.tool);
  if (!cli)
    return { ok: false, label, local, detail: `${name} isn’t installed.` };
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
