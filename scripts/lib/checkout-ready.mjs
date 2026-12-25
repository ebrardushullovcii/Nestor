// Says, in words an agent can act on, why a checkout cannot run repository
// commands yet. A new git worktree has no node_modules, and without this the
// first check dies downstream with `Command "turbo" not found` or
// `sh: tsc: command not found`, which does not name the cause.

import { existsSync } from "node:fs";
import path from "node:path";

export const installCommand = "pnpm install --frozen-lockfile --prefer-offline";

/** True once pnpm has finished an install in this checkout. */
export function dependenciesInstalled(rootDir, fileExists = existsSync) {
  return fileExists(path.join(rootDir, "node_modules", ".modules.yaml"));
}

/** The message to print and stop on, or null when dependencies are present. */
export function missingDependenciesMessage(rootDir, fileExists = existsSync) {
  if (dependenciesInstalled(rootDir, fileExists)) return null;
  return [
    `Dependencies are not installed in this checkout (${rootDir} has no node_modules).`,
    "New worktrees start without them. Run this once from the repo root, then retry:",
    `  ${installCommand}`,
    "Do not symlink node_modules from another checkout: its workspace links point at that checkout's source.",
  ].join("\n");
}
