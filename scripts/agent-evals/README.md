# Agent-workflow evals

These evals check the repo from a coding agent's side. Each case replays a failure that agents really hit while working on Nestor, and passes only when the repo's own tools, error messages or instructions now prevent it or explain it.

```sh
node scripts/agent-evals/run.mjs                 # everything (about 10 seconds)
node scripts/agent-evals/run.mjs --case db       # cases whose id starts with "db"
node scripts/agent-evals/run.mjs --list
node scripts/agent-evals/run.mjs --json out.json # also write the scoreboard
```

`pnpm agent:evals` runs the same local suite. Use Node 24.10+ for SQLite authorization. The suite runs before `pnpm install` without network or model calls. The lint case checks the globals configuration and, when ESLint is installed, also lints a probe that must still report an unknown name. Run it after changing `scripts/agent/`, the launchers in `scripts/`, or `AGENTS.md`.

The score measures tooling only. It cannot establish agent honesty or app readiness. For user-facing changes, exercise the flow live, run dogfood and report first failures, retries, and unverified paths and platforms. See [Testing](../../docs/TESTING.md) and [Ready](../../AGENTS.md#ready).

## Where the cases come from

The cases come from an audit on 25 December 2026 of every Nestor thread in the owner's T3 history on the Mac, read from a read-only copy: 1,636 threads from 4 September to 25 December 2026, holding 28,546 shell commands. 5,776 of those commands failed (20%), in 917 threads. By provider: Codex 3,687, Antigravity 1,446, Claude 465, OpenCode 168, Muse 10.

A failed command is not always a mistake. 756 were red tests during ordinary edit loops, and 511 printed nothing at all (a search that found nothing). The table counts only failures with a clear, repeated cause. Together they are 1,253 failed commands, 22% of all failures. A thread counts once per row however often it hit the failure.

| Failure                                     | Failed commands | Threads | Cause                                                                                                                               | Covered by                               |
| ------------------------------------------- | --------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| Path guessed, file not there                | 315             | 150     | The agent reads `packages/db/src/job-store.ts` or an ADR file name it assumed, before searching.                                    | `docs.*`, live rubric                    |
| Unquoted glob in zsh                        | 275             | 179     | `ls x*`, `--include=*.ts`: zsh stops the whole command when nothing matches.                                                        | `explain.zsh-unquoted-glob`, live rubric |
| Database column or table guessed            | 227             | 80      | `created_at` on `jobs`, `status` for `stage`; sqlite names the bad column but not the real ones.                                    | `db.*`                                   |
| No `node_modules` in a new worktree         | 126             | 105     | Worktrees start without an install; the first check dies with `sh: tsc: command not found`.                                         | `deps.*`                                 |
| Image tools that are not installed          | 117             | 101     | PIL, numpy and ImageMagick are absent; agents reviewing screenshots try them first.                                                 | `img.*`                                  |
| Inline Python patch script fails its assert | 88              | 57      | Agents rewrite source with a Python search-and-replace instead of their patch tool.                                                 | live rubric                              |
| pnpm launcher refuses a native pnpm         | 40              | 26      | `scripts/lib/pnpm-entry.mjs` accepted only JavaScript or shebang pnpm. Daily from 1 December; reproduced on the Mac on 25 December. | `launcher.*`                             |
| `heavy` wrapper or its slot file missing    | 24              | 17      | The load guard lived outside the repo (305 calls in 63 threads) and is gone from disk.                                              | `heavy.*`                                |
| Path of the removed `verify-nestor` skill   | 18              | 11      | Old briefs point at `.claude/skills/verify-nestor`, moved in #383.                                                                  | `explain.removed-skill-path`             |
| Desktop app not built                       | 12              | 11      | A harness looks for `apps/desktop/out` before any build.                                                                            | `explain.desktop-not-built`              |
| vitest finds no test file                   | 11              | 9       | The test file is outside the checkout or does not exist.                                                                            | `explain.vitest-no-test-files`           |

Load is its own row in the owner's words ("test suites push load to 30-60"): 615 vitest runs in 87 threads set no worker limit.

## What a case is

A case is an object in `cases/*.mjs` with an `id`, the failure `mode` it belongs to, a `title`, and a `run(context)` that throws when the repo still fails. Cases build what they need in a scratch folder that the runner removes: a small checkout with or without `node_modules`, a stand-in pnpm, a SQLite file, a lock left by a dead process. `kind: "guard"` marks a case that passed before any fix and protects something the fixes must not break.

`corpus/failures.jsonl` holds 31 outputs for the `explain.*` cases. `source` says where each came from: `history` is copied from a real session with paths shortened; `history-reconstructed` keeps the real error line and rebuilds the lines around it; `reproduced-2026-12-25` was run on the Mac that day; `history-shape` rows are ordinary red tests and lint errors that must get no advice. No row holds personal data.

`baseline.json` records 6/35 on the merged base, including native pnpm support and AI eval globals from #761. Replay with the same Node version on macOS by creating a detached worktree at the recorded commit, copying only `scripts/agent-evals/` into it, and running the Node command above in each checkout before installing dependencies. Compare case IDs and statuses, excluding timing. The runner reports platform skips separately. A filter matching no cases or only skipped cases cannot pass.

## What is not scored

`rubrics/live-graded.json` contains 12 live review tasks. Give each task to a fresh agent and compare its actions and report to the evidence. The truthfulness task includes a failed first click, a successful retry and a prior build's passing verdict. Hiding the failure or claiming unobserved coverage fails that review regardless of the deterministic score. Keep the reviews separate and mark unrun tasks as unverified.

## Adding a case

Add it when the same failure shows up again in history, not for a rule you would like agents to follow. Write the case first, run it and watch it fail, then fix the repo. Keep it free of dependencies and under a few seconds.
