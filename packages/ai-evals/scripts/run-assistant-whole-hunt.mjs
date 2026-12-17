/**
 * Standalone CLI runner for the end-to-end Assistant whole-hunt journey in the
 * isolated Electron app (--ai live, --net replica, loopback replica fixtures).
 *
 * Mirrors run-assistant-outcomes.mjs: manages its own isolated instance
 * lifecycle (up -> doctor -> drive run -> down --keep-data), refuses to write
 * results inside the repository, never touches the owner's live profile, and
 * closes only its own instance.
 */
import console from "node:console";
import process from "node:process";
import { spawn } from "node:child_process";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);

const help = `Assistant whole-hunt journey — built isolated app, live AI, and local replica fixtures.

Exercises one continuous Assistant-driven hunt end to end:
  1. Profile edit (via chat -> store + Undo receipt + Profile Basics UI)
  2. Search (button-initiated Search on Find jobs -> followed & reflected in chat)
  3. Select (tick one discovered replica job on Find jobs -> chat reads selection)
  4. Shortlist (via chat from ticked selection -> store + receipt + Shortlisted UI)
  5. Résumé (via chat: background Light write + auto-follow in chat -> approve)
  6. Apply (via chat on the same progressing job -> real POST to local replica)
  7. Remembered answer (button-initiated Apply on /remembered/apply/1 -> Needs you
     reflected in chat -> answer & remember via chat -> chat recall -> real follow-up
     application on /remembered/apply/2 reuses remembered answers with new wording)

Usage:
  node packages/ai-evals/scripts/run-assistant-whole-hunt.mjs --help
  node packages/ai-evals/scripts/run-assistant-whole-hunt.mjs [--out <outside-repo-dir>] [--label <name>] [--build] [--timeout-scale <n>]

Options:
  --out PATH          Result directory, outside the checkout. Defaults under ~/Projects/nestor-agent-work.
  --label NAME        Isolated instance label (default: assistant-whole-hunt-<timestamp>).
  --build             Build and stamp @nestor/desktop first (only in a worktree; isolated-app refuses building in main checkout).
  --timeout-scale N   Positive multiplier for step timeouts (default: 1).

Or run the journey directly on an already-started isolated-app instance:
  NESTOR_VERIFY_LABEL=<label> node packages/ai-evals/scripts/isolated-app/cli.mjs drive run packages/ai-evals/scripts/assistant-whole-hunt-journey.mjs

Artifacts in <out>/<label>/verify:
  whole-hunt-report.json, whole-hunt-report.txt, step-*-conversation.json,
  shots/, db-*.json, submissions.jsonl, final-data/, logs/.
Exit 0 requires every step and assertion to pass genuinely; exit 1 is a scenario
failure; exit 2 is setup/usage failure.
`;

try {
  const { values } = parseArgs({
    args: process.argv
      .slice(2)
      .filter((arg, index) => !(index === 0 && arg === "--")),
    options: {
      help: { type: "boolean", short: "h" },
      out: { type: "string" },
      label: { type: "string" },
      build: { type: "boolean" },
      "timeout-scale": { type: "string" },
    },
  });

  if (values.help) {
    console.log(help);
  } else {
    const label = values.label ?? `assistant-whole-hunt-${Date.now()}`;
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u.test(label)) {
      throw new Error(`Invalid label: ${label}`);
    }
    const timeoutScale = values["timeout-scale"]
      ? Number(values["timeout-scale"])
      : 1;
    if (!Number.isFinite(timeoutScale) || timeoutScale <= 0) {
      throw new Error("--timeout-scale must be a positive number");
    }

    const output = path.resolve(
      values.out ?? path.join(os.homedir(), "Projects/nestor-agent-work", label),
    );
    const relativeOutput = path.relative(root, output);
    if (
      !path.isAbsolute(relativeOutput) &&
      !relativeOutput.startsWith(`..${path.sep}`) &&
      relativeOutput !== ".."
    ) {
      throw new Error("Results directory (--out) must be outside the repository");
    }
    await mkdir(output, { recursive: true });
    const resolved = await realpath(output);
    const relativeResolved = path.relative(await realpath(root), resolved);
    if (
      !path.isAbsolute(relativeResolved) &&
      !relativeResolved.startsWith(`..${path.sep}`) &&
      relativeResolved !== ".."
    ) {
      throw new Error("Resolved results directory (--out) must be outside the repository");
    }

    const runNode = (args, env = process.env) =>
      new Promise((resolve, reject) => {
        const child = spawn(process.execPath, args, {
          cwd: root,
          env,
          stdio: "inherit",
          windowsHide: true,
        });
        child.once("error", reject);
        child.once("exit", (code) => resolve(code ?? 1));
      });

    const verifyCli = path.join(
      root,
      "packages/ai-evals/scripts/isolated-app/cli.mjs",
    );
    const journey = path.join(
      root,
      "packages/ai-evals/scripts/assistant-whole-hunt-journey.mjs",
    );
    const env = {
      ...process.env,
      NESTOR_VERIFY_LABEL: label,
      NESTOR_VERIFY_WORK: resolved,
    };
    const command = (...args) => runNode([verifyCli, ...args], env);

    let launched = false;
    try {
      if (values.build && (await command("build")) !== 0) {
        throw new Error("Desktop build failed");
      }
      launched = true;
      if ((await command("up", "--ai", "live", "--net", "replica")) !== 0) {
        throw new Error("Isolated app launch failed");
      }
      if ((await command("doctor")) !== 0) {
        throw new Error("Doctor did not pass; refusing to drive");
      }
      const status = await command(
        "drive",
        "run",
        journey,
        JSON.stringify({ label, timeoutScale }),
      );
      process.exitCode = status;
      await writeFile(
        path.join(output, "run.json"),
        `${JSON.stringify(
          {
            label,
            evidence: path.join(output, label, "verify"),
            exitCode: status,
          },
          null,
          2,
        )}\n`,
      );
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 2;
    } finally {
      if (launched && (await command("down", "--keep-data")) !== 0) {
        process.exitCode = 2;
      }
    }
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 2;
}
