# Nestor

Local-first Electron monorepo (pnpm + turbo) with two modules: `Job Finder` and `Live Assistant`. Doc map: `docs/README.md`. Read the ADR in `docs/adr/` before changing behavior it governs.

## Rules

- For Job Finder, [ADR 0079](docs/adr/0079-job-finder-is-a-harness.md) defines the retained mechanics and the owner's approval requirement for any new check. When a result looks wrong or worse than expected, find the cause before moving on, and fix the same pattern everywhere, not only where it showed up.
- Never commit, push, or create/update a PR unless the user explicitly asks. **Project exception to global rule:** a commit request alone does not authorize a push; a requested PR includes the push needed to create or update it. If the current branch was already merged, use a new branch off `origin/main`.
- Don't run a release-acceptance chain unless the user declares a release candidate. `docs/TESTING.md` maps changes to fast edit-loop checks; those never waive `## Ready` below.
- Never kill a process you did not start. No `pkill -f electron`, `pkill -f Nestor` or `killall Electron`: they hit the user's own `pnpm desktop:dev`. Stop only what you launched, through its handle or PID tree.
- CI and synthetic regression tests send applications only to the local replica job sites (`docs/TESTING.md`). The owner has given a standing grant for live runs on real sites (Nov 6, 2026: "i give full permissions"; "i give perms to apply and whatever its fine i want to apply for jobs anyways and use live pages for whatever dont be shy or stupid"). Live runs, scripted or unattended included, use his real profile, browser data, settings and application history. Don't switch them to prepare-only, block ordinary site requests or turn off permissions. Never send a synthetic applicant to a real employer, and check the send ledger and the site before any send that could repeat one.
- Job Finder is a harness for a capable model (ADR 0079, which wins where an older ADR disagrees). Product code gives the in-app model complete facts, every tool, its action history and the person's settings as instructions, then carries out and records what it decides. No mode withholds a tool. Don't add code, modes or second models that veto, rewrite, cap or second-guess its output: classifiers, keyword or regex lists, verbatim-match gates, side-model reviewers, semantic preflights, output-token caps, or step, turn, retry and time budgets. ADR 0079 lists the mechanics that stay. When the model gets something wrong, fix what it was told or given. A new check needs the owner's approval and must name the real-site failure it prevents.
- Our failures are errors to retry, fix or report, never Needs you questions. Needs you holds only what the person alone has: a fact not in their profile, resume or saved answers; a secret the vault lacks; or a step that still fails after a real attempt, handed off on the open page.
- Aggressive tailoring ([ADR 0018](docs/adr/0018-aggressive-tailoring-user-owned-claim-relaxations.md)) is off limits: its behavior and prompts change only through a change that applies to every mode. Its permitted stretches are not defects.
- Never put personal resumes, credentials or authenticated browser state in the repo (fixtures, tests, docs, commits). Live-run evidence stays in the campaign folder outside the repo (`/Users/ebrardushullovci/Projects/nestor-agent-work` on the Mac, `D:\Projects-Personal\nestor-agent-work` on the PC). It may contain the owner's data, is never published, and never contains passwords, cookies, tokens or MFA codes. A test run leaves no copy of the app, Electron, `node_modules` or a profile database behind, there or in a temp folder (`docs/TESTING.md`, Disk use).
- Preserve the user's dirty worktree: never reset, clean, revert, stash or delete their changes, and don't restore files another session deleted.
- Durable knowledge goes in `docs/` and `docs/adr/`; edit docs only when asked or when your change makes one wrong, and write an ADR only when asked. Campaign state and evidence live in the campaign folder outside the repo.
- **UI design rules (`docs/UI_DESIGN_RULES.md`):** Read `docs/UI_DESIGN_RULES.md` (`T1–T4`, `K1–K4`, `S1–S6`, `D1–D4`, `C1–C4`, `X1–X2`) before editing any renderer UI; run `pnpm structure:check` and `pnpm dogfood --area <areas>` after UI edits.
- Cite the exact `docs/UI_DESIGN_RULES.md` rule IDs on every visual/UX escape record (`escapes.jsonl`) and blind council finding.
- Keep `features/live-assistant/` coordinated with Vigan — automated UI checks warn without failing on Live Assistant (`X2`).

## Testing means using the app

- **Code tests ≠ testing the app.** Vitest/JSDOM suites check code against author expectations and **never** count as "tested", "verified", or "ready". Testing the app means launching and actually using the built Electron app with real-size data under active Search/Fit/Daily load.
- **Report what you observed.** For user-facing changes, run targeted dogfood and use the affected flow live. Name the platform, data, actions, first failures and outcome. Disclose every relevant unverified path and platform. Never infer "everything works" from tests, mocks, agent evals or partial runs.
- **No default JSDOM or mocked-LLM tests (owner rule, Dec 18, 2026):** Do not write new JSDOM `.test.tsx`, mocked-LLM, or prompt-substring tests by default. Keep code tests strictly for invisible safety mechanics: send ledger / no-duplicate-send, SQLite schema/migrations, contracts/preload IPC boundaries, secrets/vault/redaction, process ownership, and pure identity/dedup/export logic.
- **Edit loop vs. verification:** Never run full-repo vitest, lint, or builds after every small edit. Typecheck the touched package and run `pnpm test:core` only when touching a core safety/contract area, build once per batch, then dogfood serially (one Electron instance per machine).
- **Preserve first-attempt failures:** Always log first-attempt stalls, dead clicks, closing dropdowns, or wrong states separately from recoveries. A silent retry or eventual click success never erases a first-attempt failure.

## Ready

- `"Ready"`, `"done"`, `"fixed"`, or installing a build (`pnpm desktop:install`) is a claim about the whole app at one exact commit. Require a passing `pnpm dogfood` verdict (`verdict.json`) for **that exact commit SHA** on the target platform:
  - **`pnpm dogfood --quick`** is a fast (~90s) synthetic edit-loop sanity check across the automated invariants (video off by default; no full screenshot pack or visual council). It is for iterating on PRs, **never** install-eligible or sufficient to call the whole app ready.
  - **`pnpm dogfood --area <id[,id...]>`** runs targeted full-fidelity verification for 1+ of the 13 canonical areas (`pnpm dogfood --list-areas`) through the exact same engine as `--full`: area invariants, full multi-state visual evidence (light/dark/narrow/sub-tabs), 30fps smoothness video (ON by default; `--no-video` to opt out), and blind `council-brief.md`. Targeted runs are for focused fix loops and are **never** install-eligible (`installEligible: false`), and a newer targeted FAIL overrides an older `--full` PASS on the same commit SHA!
  - **`pnpm dogfood --full` (`--full --data <real-profile-copy>`, plus `--full --preset scale`)** means **testing the entire app end-to-end**, not spot-checking one change. Video is **ON by default** (`--no-video` makes the verdict non-installable), and synthetic `--full` runs also exercise Day-1 `onboarding` (`fresh-start`) unless `--no-onboarding` is passed. `pnpm desktop:install` strictly requires a clean `HEAD` commit with `mode: "full"`, `scope: "full"`, `allAreasCovered: true`, `videoIncluded: true`, `installEligible: true`, and no newer FAIL in any scope. Every full dogfood MUST be graded by a **fresh blind multi-model council** using `council-brief.md` and the 6-point Visual & UX Craft Council Rubric across **all** captured screens, sub-tabs, light/dark modes, responsive widths, and the 30fps smoothness clip — paired with blind persona dogfooding (`docs/AGENT_QA.md`). The coding/orchestrating agent **never** self-grades or cherry-picks screenshots of its own diff. Reusing an audit from an earlier commit, static screenshots alone, idle DBs with background work turned off, or code-only councils do not count.
- A `pnpm dogfood` FAIL blocks ready even if pre-existing, and main-task screens (`Shortlisted` preview/Edit/Changes, `Profile › Job sites`, `Settings › Applying`) cannot be silently skipped as `UNEXERCISED` on real-profile runs. Any rendering or visual-craft defect seen in screenshots (blank strips, clipped controls, collapsed rows, color/warning clutter, awkward toolbar layout) must be root-caused and fixed before install, never parked as P2 polish. Never weaken a dogfood sensor threshold, shrink the worst-case seed, or remove an existing user control without explicit owner approval (deleting redundant code tests is allowed; call out any intentional control removal in the PR body). Note: ADR 0079 restricts product code around the in-app model, **not** external QA sensors or dogfood monitors.
- **Opposing-guard rule:** Never optimize one gate metric (list height, CLS, title wrapping) by trading away adjacent UX invariants (top-mask/edge control occlusion, remount/blank-frame flicker under 500ms, windowed row packing, phantom trailing scroll voids, side-by-side control height parity, divider clearance, or background-task survival across route navigation). Every fix must clear the full capability-level geometry, paint, transition, and navigation-survival checks.
- Every bug the owner reports becomes a durable dogfood memory seed + escape record (`docs/AGENT_QA.md`) and a capability-level check in the running app, not a new JSDOM/unit test.
- Keep the primary task intact across changes: background work must leave unrelated controls usable, preserve open dropdowns/focus/view state, and report truthful progress; on `Shortlisted` at 1280×720+ with all banners active, the resume paper must keep ≥ 55% of viewport height. Fix generated-output issues through prompts and facts only, never product-side filters (ADR 0079).
- **Artifacts vs. owner chat:** Commit SHAs, `verdict.json` flags, gate counts, and `UI_DESIGN_RULES.md` rule IDs belong in campaign artifacts, PRs, and council files—not chat updates to the owner unless something failed, he asks, or he needs them to act. For owner-facing progress/dogfood updates, follow `docs/AGENT_QA.md` (`Owner-facing progress & visual Before/After reports`).

## Agent tools

No install needed. Use `--help` or run `pnpm agent:evals` for tooling checks.

- New worktree: run `node scripts/agent/doctor.mjs`. It names what blocks checks, usually `pnpm install --frozen-lockfile --prefer-offline`; never symlink another checkout's `node_modules`. Pipe a failed command's output to `doctor.mjs explain` for its known cause.
- Builds and multi-file test runs: `node scripts/agent/heavy.mjs -- <command>` waits for load and takes the one machine-wide slot. Give vitest `--maxWorkers=1` or `2`.
- Screenshots: `node scripts/agent/img.mjs` (pixel, crop, contrast, diff).
- Databases: `node scripts/agent/db.mjs <file> --schema [table]` before the first query. It is read-only.
- In zsh quote globs (`rg -g '*.ts'`). Find paths with `rg --files -g` before reading.

## Boundaries

Package ownership and data flow: `docs/ARCHITECTURE.md`. Mechanical import boundaries and `no-explicit-any` are enforced in `eslint.config.mjs`.

- Never expose raw Node or Electron primitives through the typed preload bridge; shared types, schemas, DTOs and IPC payloads come from `packages/contracts`, with no untyped IPC or deep cross-package imports.
- Discovery, source-debug and apply preparation stay source-generic: no per-board route builders, query maps, triage overrides or policy branches in shared orchestration ([ADR 0007](docs/adr/0007-source-generic-browser-workflows.md); `pnpm source-generic:check`). Reusable provider adapters are fine.
- `packages/browser-agent` owns browser workflow policy, prompts and structured outputs; `packages/browser-runtime` stays generic.
- `packages/agent-runtime` is product-neutral: no domain schemas, writes go to reversible drafts, it never executes external actions, and persisted typed state is the memory, not the model conversation.
- Persistence stays behind repository interfaces in `packages/db`.
- Native code lives behind `packages/os-integration`, and only when Electron APIs are insufficient.

## Website

`apps/website/` is the live landing page; Netlify deploys it when a merge to `main` changes that folder. Never deploy it from local files. Videos and other designs live in `../nestor-marketing` (see its `AGENTS.md`).
