import { execFile } from "node:child_process";
import { accessSync, constants, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { shimTarget } from "./local-cli-shim";

/** Development only: the official command line tools a developer is signed in to. */
type LocalCliTool = "claude" | "codex";

export interface LocalCli {
  readonly tool: LocalCliTool;
  readonly file: string;
  /** What comes before the tool's own arguments: the script Node runs. */
  readonly before: readonly string[];
}

export const LOCAL_CLI_NAMES = {
  claude: "Claude Code",
  codex: "Codex",
} as const satisfies Record<LocalCliTool, string>;

const windows = process.platform === "win32";

/** An app started from the Dock has a short PATH, without where these install. */
function folders() {
  const home = homedir();
  const { APPDATA, LOCALAPPDATA, PATH = "" } = process.env;
  const usual = windows
    ? [
        path.join(home, ".local", "bin"),
        APPDATA && path.join(APPDATA, "npm"),
        LOCALAPPDATA && path.join(LOCALAPPDATA, "pnpm"),
        LOCALAPPDATA && path.join(LOCALAPPDATA, "Volta", "bin"),
        path.join(home, ".bun", "bin"),
      ]
    : [
        path.join(home, ".local/bin"),
        path.join(home, ".claude/local"),
        "/opt/homebrew/bin",
        "/usr/local/bin",
        path.join(home, ".npm-global/bin"),
        path.join(home, "Library/pnpm"),
        path.join(home, ".local/share/pnpm"),
        path.join(home, ".volta/bin"),
        path.join(home, ".bun/bin"),
      ];
  const all = [...PATH.split(path.delimiter), ...usual];
  // A relative entry would run whatever lies in the current folder.
  return [
    ...new Set(
      all.filter((dir): dir is string => !!dir && path.isAbsolute(dir)),
    ),
  ];
}

function runs(file: string) {
  try {
    if (!windows) accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

const findFile = (name: string) =>
  folders()
    .map((dir) => path.join(dir, name))
    .find(runs);

function throughShim(tool: LocalCliTool): LocalCli | null {
  const shim = findFile(tool + ".cmd");
  const target = shim && shimTarget(readFileSync(shim, "utf8"));
  if (!target) return null;
  const file = path.join(path.dirname(shim), target);
  if (/\.exe$/iu.test(file)) return { tool, file, before: [] };
  const node = findFile("node.exe");
  return node ? { tool, file: node, before: [file] } : null;
}

/** Null when it isn't installed. */
export function findLocalCli(tool: LocalCliTool): LocalCli | null {
  const file = findFile(windows ? tool + ".exe" : tool);
  if (file) return { tool, file, before: [] };
  return windows ? throughShim(tool) : null;
}

/** Where it keeps its own settings and login, and what a program needs to run. */
const PASSED_ON = [
  "HOME",
  "USER",
  "LANG",
  "TMPDIR",
  "TEMP",
  "TMP",
  "SystemRoot",
  "SystemDrive",
  "ComSpec",
  "PATHEXT",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "CLAUDE_CONFIG_DIR",
  "CODEX_HOME",
];

/** Only what is listed: Nestor's keys, and any other, stay out. */
export function localCliEnvironment(cli: LocalCli): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of PASSED_ON)
    if (process.env[key]) env[key] = process.env[key];
  // One installed with npm asks for the Node beside it.
  env.PATH = [path.dirname(cli.file), ...folders()].join(path.delimiter);
  return env;
}

const ASK_MS = 10_000;

/** Runs one of its short commands, which send no question. Never rejects. */
export function readLocalCli(cli: LocalCli, args: readonly string[]) {
  return new Promise<{ ok: boolean; out: string }>((resolve) => {
    execFile(
      cli.file,
      [...cli.before, ...args],
      {
        env: localCliEnvironment(cli),
        cwd: homedir(),
        timeout: ASK_MS,
        maxBuffer: 32 * 1024 * 1024,
        windowsHide: true,
      },
      (error, stdout, stderr) =>
        resolve({ ok: !error, out: error ? stdout + stderr : stdout }),
    );
  });
}
