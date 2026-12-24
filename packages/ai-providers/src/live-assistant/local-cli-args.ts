import { readLocalCli, type LocalCli } from "./local-cli-command";

export interface LocalCliChoice {
  /** One it accepts, or `LOCAL_CLI_DEFAULT`. */
  readonly model: string;
  readonly reasoningEffort: string;
}

/** Whichever model the tool itself would pick. */
export const LOCAL_CLI_DEFAULT = "default";

const CLAUDE = [
  "-p",
  "--safe-mode",
  "--restricted",
  "--strict-mcp-config",
  "--tools",
  "",
  "--disable-slash-commands",
  "--no-session-persistence",
  "--system-prompt",
  "Answer directly using only the supplied conversation. Never use tools.",
  "--output-format",
  "stream-json",
  "--include-partial-messages",
  "--verbose",
];
const CODEX = [
  "exec",
  "--ignore-user-config",
  "--skip-git-repo-check",
  "--ephemeral",
  "--sandbox",
  "read-only",
  "-c",
  'web_search="disabled"',
];
/** Everything Codex could act with. The sign-in alone brings its connectors, such as mail. */
const CODEX_TOOLS = [
  "shell_tool",
  "unified_exec",
  "multi_agent",
  "multi_agent_v2",
  "plugins",
  "remote_plugin",
  "hooks",
  "apps",
  "browser_use",
  "browser_use_external",
  "computer_use",
  "in_app_browser",
  "in_app_local_automation",
  "image_generation",
  "code_mode_host",
  "goals",
  "tool_suggest",
  "view_image",
  "worktrees",
  "sleep_tool",
  "memories",
];
/** In every version, for one that can't list what it has. */
const CODEX_ALWAYS = ["shell_tool", "multi_agent", "plugins", "hooks"];

/** Codex refuses a name it doesn't know, and each version has others. */
function codexToolsOff(features: string) {
  const known = new Set(
    features.split(/\r?\n/u).map((line) => line.trim().split(/\s/u)[0]),
  );
  const off = CODEX_TOOLS.filter((name) => known.has(name));
  return (off.length ? off : CODEX_ALWAYS).flatMap((name) => [
    "--disable",
    name,
  ]);
}

/** Neither tool can be told not to think at all. */
const effortOf = ({ reasoningEffort }: LocalCliChoice) =>
  reasoningEffort === "none" ? "low" : reasoningEffort;
/** In one argument, so a typed model can't pass for an option. */
const modelOf = ({ model }: LocalCliChoice) =>
  model === LOCAL_CLI_DEFAULT ? [] : ["--model=" + model];

/**
 * Each question gets a fresh conversation that isn't saved, no tools and no
 * settings of the person's own. The question itself goes over standard input,
 * never here, where other programs can read it.
 */
export async function localCliArgs(
  cli: LocalCli,
  choice: LocalCliChoice,
  pictures: readonly string[],
) {
  const effort = effortOf(choice);
  if (cli.tool === "claude")
    return [...CLAUDE, ...modelOf(choice), "--effort", effort, ...pictures];
  const { ok, out } = await readLocalCli(cli, ["features", "list"]);
  return [
    ...CODEX,
    ...codexToolsOff(ok ? out : ""),
    ...modelOf(choice),
    "-c",
    `model_reasoning_effort="${effort}"`,
    ...pictures,
    "--json",
    "-",
  ];
}
