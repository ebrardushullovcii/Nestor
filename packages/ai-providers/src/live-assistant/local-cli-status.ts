import type { LiveDeveloperModel } from "@nestor/contracts";
import { AiReasoningEffortSchema } from "@nestor/contracts";
import { LOCAL_CLI_DEFAULT } from "./local-cli-args";
import { readLocalCli, type LocalCli } from "./local-cli-command";

/** Both tools take these; Codex says for each model which. */
const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;

/** The names its help gives, which stay right when a new model comes out. */
const CLAUDE_MODELS = ["haiku", "sonnet", "opus", "fable"].map((model) => ({
  model,
  label: "Claude " + model[0]!.toUpperCase() + model.slice(1),
  efforts: EFFORTS,
}));

interface CodexModel {
  readonly slug?: unknown;
  readonly display_name?: unknown;
  readonly visibility?: unknown;
  readonly supported_reasoning_levels?: readonly { effort?: unknown }[];
}

/** From `codex debug models`; an empty list when that says nothing usable. */
function codexModels(out: string): LiveDeveloperModel[] {
  let listed: readonly CodexModel[];
  try {
    listed = (JSON.parse(out) as { models?: CodexModel[] }).models ?? [];
  } catch {
    return [];
  }
  return listed.flatMap(({ slug, display_name, ...item }) => {
    if (typeof slug !== "string" || item.visibility !== "list") return [];
    const efforts = (item.supported_reasoning_levels ?? []).flatMap(
      ({ effort }) => AiReasoningEffortSchema.safeParse(effort).data ?? [],
    );
    return {
      model: slug,
      label: typeof display_name === "string" ? display_name : slug,
      efforts: efforts.length ? efforts : EFFORTS,
    };
  });
}

export async function localCliModels(
  cli: LocalCli,
): Promise<LiveDeveloperModel[]> {
  if (cli.tool === "claude") return CLAUDE_MODELS;
  const { out } = await readLocalCli(cli, ["debug", "models"]);
  return [
    { model: LOCAL_CLI_DEFAULT, label: "Codex’s default", efforts: EFFORTS },
    ...codexModels(out),
  ];
}

/** Only whether it is signed in. Its login is never read, and who it belongs to is dropped. */
async function signedIn(cli: LocalCli) {
  if (cli.tool === "claude") {
    const { ok, out } = await readLocalCli(cli, ["auth", "status"]);
    if (/"loggedIn":\s*false/u.test(out)) return false;
    return ok && /"loggedIn":\s*true/u.test(out) ? true : null;
  }
  // Codex reports success on stderr and signals it with the exit code.
  const { ok, out } = await readLocalCli(cli, ["login", "status"]);
  if (/not logged in/iu.test(out)) return false;
  return ok ? true : null;
}

/** Its version, and whether a question would be answered. Asks none. */
export async function localCliStatus(cli: LocalCli) {
  const [version, known] = await Promise.all([
    readLocalCli(cli, ["--version"]),
    signedIn(cli),
  ]);
  return {
    version: /\d+\.\d+[\w.-]*/u.exec(version.out)?.[0] ?? null,
    signedIn: known,
  };
}
