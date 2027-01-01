# Testing

## Code tests vs. testing the app

| Dimension | Code tests (`pnpm test:core` / vitest) | Dogfooding (`pnpm dogfood` + blind persona QA) |
| --- | --- | --- |
| What it checks | Invisible safety mechanics against author expectations in Node/JSDOM | The real built Electron app under active Search/Fit/Daily load with real-size data |
| What belongs here | Send ledger & no-duplicate-send, SQLite schema/migrations, contracts & preload IPC, secrets/vault/redaction, process ownership, pure identity/dedup/export | UI workflows, responsiveness/LoAF/INP/event-loop stalls, dropdown & focus stability, layout geometry, live-AI copy, first-attempt user friction |
| When to run | Only when touching a core safety/contract boundary (never full-repo vitest per small edit; no new JSDOM `.test.tsx` or mocked-LLM tests by default) | Build once per batch, then run serially (1 Electron instance per machine); `--quick` or `--area <names>` for UI/perf PR loops, `--full --data <real-profile-copy>` + blind multi-model council & persona QA before install/ready |
| Counts as "tested"? | **No.** Passing code tests alone never proves the app works or is ready | **Yes.** Required for any `"ready"`, `"done"`, `"fixed"`, or `pnpm desktop:install` claim (`AGENTS.md` `## Ready`) |

### Report what actually ran

For a user-facing change, build once, run targeted dogfood, then exercise the affected flow in the running app with relevant data under load. Check the visible result and any persistence the task requires. Name the platform, data, actions and outcome. Keep the first failure separate from any successful retry. Explicitly list unverified paths and platforms, including blocked or skipped steps. Distinguish synthetic replica runs from real-site and live-model runs.

Passing unit tests, mocks, lint or agent evals supports only those checks. Never turn them into a claim that the app is ready or everything works. A focused pass covers only what you observed. Whole-app readiness requires the exact build, target platform, full dogfood evidence and independent reviews in `AGENTS.md` under Ready.

## Automated checks by change

| Change                                 | Run                                                                                                               |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| package-local code                     | typecheck touched package (`pnpm --filter <pkg> typecheck`); add `pnpm test:core` only if touching a core boundary |
| contracts, DB, vault, or preload IPC   | `pnpm test:core` plus typecheck of affected packages                                                              |
| discovery or source-debug              | `pnpm source-generic:check` plus typecheck of affected packages                                                   |
| desktop UI (edit loop → batch verify)  | edit loop: `pnpm --filter @nestor/desktop typecheck`; batch verify: build once, then `pnpm dogfood --area <names>` or `pnpm dogfood --quick` |
| broad cross-package behavior           | `pnpm verify:affected`                                                                                            |
| agent tools (`scripts/agent/`), launchers in `scripts/`, or `AGENTS.md` | `pnpm agent:evals` (`scripts/agent-evals/README.md`) |
| integrated desktop build / pre-install | `pnpm dogfood --full --data <real-profile-copy>` (video ON by default) plus fresh blind multi-model council & persona QA (`docs/AGENT_QA.md`) |

Other entry points: `pnpm test:core`, `pnpm test:correctness`, `pnpm test:coverage`, `pnpm format`, `pnpm knip`, `pnpm structure:check`.

Run targeted Vitest files from the repo root to keep the workspace aliases, for example `pnpm exec vitest run --maxWorkers=1 scripts/lib/pnpm-entry.test.ts`.

## Keep checks proportional

Proportionality applies to fast edit loops only and never waives `AGENTS.md` `## Ready`. Builds and full suites are the slowest part of most changes. CI runs lint, typecheck and the test suite on every pull request, so during local edit loops:

- Run the row above that matches the change, not `pnpm test`, `pnpm validate:desktop`, or a full suite by habit. Do not write new JSDOM `.test.tsx`, mocked-LLM, or prompt-substring tests by default; keep code tests for invisible safety mechanics (`pnpm test:core`).
- Batch related fixes, then check once per batch. Don't rerun a passing check after an edit that cannot affect it.
- Build the desktop app once per batch, and only when you will run the built app. Use the `:built` harness variants after building, rebuild when build inputs change, and start a fresh isolated instance after a rebuild.
- Always preserve first-attempt failures separately from recoveries when verifying in the running app; a silent retry never erases a dead click, stall, or closing dropdown.
- During edit loops, prove a change through the feature it affects; before calling a build ready or installing it, run `pnpm dogfood` and blind persona QA (`AGENTS.md` `## Ready`).

## Stop rules

- Never stop a process you did not start. Stop only the Electron instance you launched, through its own handle or PID tree, and report survivors instead of sweeping. Pattern kills (`pkill -f electron`, `killall Electron`) hit the user's own dev instance and every other Electron app.
- Do not rerun a broad failing command unchanged; isolate the failing package or command first.
- If a failure is pre-existing and unrelated, report it once and switch to focused validation.
- Builds and full suites heat the laptop. Batch related fixes and build once per batch, and start them with `node scripts/agent/heavy.mjs -- <command>` so agents working in parallel take turns.

## Testing the built app

- For exploratory agent testing, use `pnpm --filter @nestor/desktop qa`. It uses an isolated session with synthetic data and local replica sites. See [Agent development QA](AGENT_QA.md). Existing focused harnesses remain available.

- A new worktree has no `node_modules`: run `pnpm install --frozen-lockfile --prefer-offline` first (`node scripts/agent/doctor.mjs` checks the checkout). Then build: `pnpm --filter @nestor/desktop build`. Do not overwrite the owner's running main-checkout build. Scripts that launch `out/main/index.cjs` run whatever was last built; rebuild after changing build inputs.
- Automated harnesses use a temporary user-data directory and synthetic data (`apps/desktop/test-fixtures/job-finder/resume-import-sample.txt`, or the synthetic personas in `apps/desktop/test-fixtures/job-finder/resume-import-personas/` in PDF, DOCX, TXT and Markdown). Authorized live runs use the owner's real profile (see Real-site runs).
- Serialize isolated Electron launches unless a coordinated parallel run explicitly uses the QA launcher's shared `--parallel-group` with distinct `--session-id` values (see [Agent development QA](AGENT_QA.md)). Build once before starting the group and audit only the processes you own.
- Built-app harnesses live in root `package.json` (`pnpm dogfood`, `pnpm perf`) and `apps/desktop/package.json` (`test:embedded-browser`, `test:live-assistant-e2e`, `test:live-assistant-e2e:built`). `:built` variants use the existing build; the others rebuild.
- For an isolated production import without a native picker: `node apps/desktop/scripts/seed-product-quality-audit.mjs --user-data-dir <dir> --resume <synthetic-resume>`.

## Dogfood & Performance

Keep the original 30fps smoothness recording. When reviewing it with `read_file`, set `VideoOptions.FPS <= 24` (typically 4–12 fps). Sampling can miss short stalls, so check the timing metrics and the original clip as well.

`pnpm dogfood` runs all three modes through one shared canonical area registry (`packages/ai-evals/scripts/isolated-app/dogfood-areas.mjs`) so targeted and full runs use the exact same invariants, visual evidence captures, and clip routines with zero drift. Run `pnpm dogfood --list-areas` to inspect all 13 canonical areas: `shell`, `home`, `find-jobs`, `shortlisted`, `needs-you`, `applications`, `schedule`, `profile`, `job-sites`, `settings`, `assistant`, `live-assistant` *(report issues only; coordinate with Vigan before editing)*, and `onboarding` *(forced `fresh-start` empty DB)*.

- **Quick gate (`pnpm dogfood --quick [--preset <name>] [--out <dir>]`)**: launches the built desktop app on a worst-case kitchen-sink seed with active background replica load, verifies responsiveness, dropdown stability, permanent UI/state invariants, and 1280×720+ geometry, and exits non-zero on any failure. Video is OFF by default; writes `<out>/verdict.json` (v3, `scope: "quick"`, `installEligible: false`) and `<out>/report.md`. Never install-eligible.
- **Targeted full-fidelity gate (`pnpm dogfood --area <id[,id...]> [--preset <name> | --data <real-profile-dir>] [--no-video] [--load-seconds 15] [--replica-delay-ms 120] [--out <dir>]`)**: exercises 1+ canonical areas with full visual evidence (light, dark, narrow `1050×760`, sub-tabs, overlays), 8s 30fps smoothness video (ON by default; 60Hz CDP wheel input with active replica load kept alive via `--replica-delay-ms`), `verdict.json` v3, `evidence-manifest.json` v3, and a completely blind `council-brief.md`. Never install-eligible (`installEligible: false`), and a newer targeted FAIL blocks `pnpm desktop:install` even after an older `--full` PASS on the same commit SHA.
- **Full pre-install gate (`pnpm dogfood --full [--preset <name> | --data <real-profile-dir>] [--live-ai] [--no-video] [--no-onboarding] [--minutes 5] [--out <dir>]`)**: exercises all populated canonical areas (plus an isolated `onboarding` `fresh-start` sub-session on synthetic runs unless `--no-onboarding` is passed), full restart persistence, full multi-state visual evidence, 30fps smoothness video (ON by default), `evidence-manifest.json` v3, and blind `council-brief.md`. Real-profile runs use a safe `VACUUM INTO` clone with `network: "block"` and emit a blocking `HARNESS_ERROR` if the cloned DB has shortlisted resume drafts yet the preview iframe cannot be exercised. `pnpm desktop:install` strictly requires a clean git worktree and a latest passing receipt for current `HEAD` and platform with `mode: "full"`, `scope: "full"`, `allAreasCovered: true`, `videoIncluded: true`, `installEligible: true`, and no newer FAIL in any scope (pass `--without-dogfood` only as an explicit local override).
- **Performance (`pnpm perf`)**: measures cold/warm launch, screen switches, scrolling, and `--load search|apply|search,apply` memory/stalls against synthetic or `--data <dir>` hunts. `--soak <minutes>` keeps one session busy with Daily runs, searches of every site, new scores and applications, and records memory the whole time. On a Mac the memory figure is what Activity Monitor shows; resident memory also counts pages the app has already given back. Pass `--fail-on-targets` to exit non-zero when latency, stall, or release targets fail.

## Disk use

Test runs must not fill the disk. The harnesses (`pnpm dogfood`, `pnpm perf`, the isolated driver) clear up when they end, and each one starts by clearing what a killed run left (`packages/ai-evals/scripts/isolated-app/disk-use.mjs`):

| What | How long it stays |
| --- | --- |
| A run's verdict, report, brief and metrics | For good |
| Its pictures and video | 2 days, and always for the newest 10 runs |
| An instance's archived databases (`final-data/`) and any data folder the test API marked synthetic | 2 days |
| Temp folders with the app copy and the app's data | Until the run ends; 2 days with `--keep` |
| The QA launcher's run folders and reviewers' `nestor-review-*` folders in the temp folder | 2 days |

A file named `KEEP` in an evidence folder exempts it and everything below it. `pnpm dogfood --clean` clears now without a run.

One-off scripts and manual copies follow the same rules, because nothing else clears them:

- Keep the app's data folder in `createRunDir("<name>")` from `disk-use.mjs`; it goes when the script exits.
- Copy a database with `cloneFile(from, to)` from the same file. In a shell on the Mac use `cp -c`, or `cp -cR` for a folder. These copies take no space; `fs.copyFile` and plain `cp` write all of it (460 MB for the owner's profile), every run.
- Save only what proves the result to the campaign folder: pictures, logs, small JSON. Never leave a copy of the app, Electron, `node_modules` or a profile database there.
- Do back up the owner's database before changing it. Make the backup with `cp -c`, and delete it once the change has proved good.

## Safety rules

- CI and synthetic regression tests send applications only to the local replica job sites (below). Never send a synthetic applicant to a real employer. Without an owner grant, real-site runs stay prepare-only; authorized live runs follow Real-site runs.
- The Live Assistant e2e (`test:live-assistant-e2e`, macOS) plays generated speech into stand-ins for the microphone and the call sound, reads it with the real local speech model, and answers with the configured AI key or, with `--stub-model`, a local stand-in; it uses throwaway user data (see `docs/modules/LIVE_ASSISTANT.md`).
- Every test launcher blocks the real microphone, call sound and screen in the main process (`apps/desktop/scripts/agent-qa/block-capture.cjs`): a missing stand-in is silent or fails. A run that needs a real one names it in `NESTOR_TEST_REAL_CAPTURE` (`microphone`, `call-sound`, `screen`).
- Never add personal resumes, live workspaces, credentials, or authenticated browser state to benchmark corpora.
- Apply takes ready resumes approved or not (ADR 0079). When Apply is the behavior under test, cover both an unapproved ready resume and one approved through `approve_resume` (or the store test seed for a precondition).

## Real-site runs

The owner has given a standing grant for live runs on real sites (Nov 6, 2026: "i give full permissions"; "i give perms to apply and whatever its fine i want to apply for jobs anyways and use live pages for whatever dont be shy or stupid"). This includes scripted and unattended runs, real applications, account creation, Google sign-in and sign-up. A permission stays given until the owner takes it back; do not ask again or infer its withdrawal from a summary, a brief or an older ADR. See [ADR 0079](adr/0079-job-finder-is-a-harness.md).

Live runs use the owner's real profile, resume, browser data, settings and application history in one dedicated isolated-app data folder. Reuse that profile and its send ledger across runs. Check the ledger and the site before any send that could repeat one. Don't switch an authorized run to prepare-only, block ordinary site requests or turn off permissions. Replicas are for synthetic regression only and never count toward live grades.

From a built worktree, launch the existing isolated driver with live AI and live network. In PowerShell:

```powershell
$env:NESTOR_VERIFY_WORK = 'D:\Projects-Personal\nestor-agent-work'
$env:NESTOR_VERIFY_LABEL = 'job-finder-live'
$env:NESTOR_LIVE_APPLY_AUTHORIZED = '1'
node packages/ai-evals/scripts/isolated-app/cli.mjs up --ai live --net live --live-profile "$env:USERPROFILE\NestorLive\profile" --campaign-dir "$env:NESTOR_VERIFY_WORK\job-finder-finish"
```

On the Mac:

```sh
NESTOR_VERIFY_WORK="$HOME/Projects/nestor-agent-work" \
NESTOR_VERIFY_LABEL=job-finder-live \
NESTOR_LIVE_APPLY_AUTHORIZED=1 \
node packages/ai-evals/scripts/isolated-app/cli.mjs up --ai live --net live \
  --live-profile "$HOME/NestorLive/profile" \
  --campaign-dir "$HOME/Projects/nestor-agent-work/job-finder-finish"
```

Keep the same label, checkout and `--live-profile` directory across launches. The authenticated profile must be outside the repository, campaign/trace folders and app data root, and must not contain those folders. Build the owner's real profile through guided setup and browser import before a live application; never use a seeded synthetic profile. `--campaign-dir` identifies the evidence directory and keeps it separate from authenticated profile data.

Without `--live-profile`, the driver creates a private temporary data folder on the first launch. `--reuse-data` reopens that recorded folder when it still exists; retain it with `node packages/ai-evals/scripts/isolated-app/cli.mjs down --keep-data`. Reusing a folder does not create or verify a real profile.

For every live run, record the requested model and effort separately from the model and effort reported by the response (unknown if absent), build commit, profile identity and data-folder path, network mode and every permission setting. Keep live-run evidence outside the repo in the campaign folder, never published; it may contain the owner's data, never passwords, cookies, tokens or MFA codes. The authenticated profile itself stays outside the evidence folder. Synthetic or deterministic runs do not prove live product quality.

## Fit judging

- The model judges fit (ADR 0079); tests fake the fit model and verify its score, reason and dimension verdicts reach the store and screen unchanged, including when pay, location or requirements conflict. These facts and the person's settings go to the model; code does not rescore or replace its explanation. A `LISTING_FIT_SCORER_VERSION` bump alone leaves saved scores in place without queuing a rescore when the person and goals are unchanged. `MATCH_ASSESSMENT_SCORER_VERSION` covers legacy assessments. Stored verdicts remain visible while relevant profile, goals or listing changes are judged again.

## Benchmarks

- Resume import: `pnpm --filter @nestor/desktop benchmark:resume-import`
- Resume quality: `pnpm --filter @nestor/ai-evals resume-lane`.
- AI capabilities: `pnpm ai:benchmark plan | full <lane> | canary luna_high | full-report`. Keep each lane serial. Deterministic fallbacks are reported separately and never credited to the model.

## Assistant

- Unit and host tests: `pnpm validate:package job-finder` (session host, grants, change diff, action inventory) and `pnpm validate:package agent-runtime`.
- Eval lane: `pnpm --filter @nestor/ai-evals assistant-lane` runs the scripted-model cases; add `-- --model live` for the configured assistant model (serial; `--case <id prefix>`, `--out <dir>`). Report actual passes and failures, not percentages.
- Built app: use the isolated QA launcher described in [Agent development QA](AGENT_QA.md) for the sidebar, selection, Needs you and replica sends. The old `test-job-finder-assistant*.mjs` harnesses were retired with the workspace. Use configured-model checks for model-dependent behavior.

## Local replica job sites

From the repo root, run `node apps/desktop/test-fixtures/job-sites/serve.mjs` with Node 22 or newer. Open `http://127.0.0.1:47950/` for the index; set `PORT` to override the port. Each listing URL below is a Job Finder source. The original five sites each have ten fictional software jobs; the fifteen new sites add 1,234 listings across ten fields. Use `PORT=0` to pick a free port and read the address from startup output.

`http://127.0.0.1:47950/board/` exercises age badges, job details, the `/employer-a/apply/<id>` handoff, hidden resume upload, cover letter and required certification.

`http://127.0.0.1:47950/lever/` exercises location selection and autocomplete, opacity-zero resume upload, background-check consent and a fake CAPTCHA with an inline error.

`http://127.0.0.1:47950/greenhouse/` exercises attachment buttons and a drop zone, optional cover-letter upload, custom questions, yes/no radios and optional EEO selects.

`http://127.0.0.1:47950/workday/` exercises application choices, account creation/sign-in, four steps, repeatable work experience, simulated resume autofill, review and required terms. Use made-up credentials; accounts and saved steps live in server memory until restart. Saved steps do not restore after reload.

`http://127.0.0.1:47950/site-account/<board>/` is a board with its own candidate accounts: emailed-code sign-up, a reusable profile with resume, Easy Apply from that profile and `expire` to end sessions.

`http://127.0.0.1:47950/gatekeeper/` exercises a cookie overlay, chat bubble, eight-second security interstitial, new-tab application, per-field autosaves and in-page confirmation after fetch submission.

`http://127.0.0.1:47950/longboard/` is a long board for reading a whole inventory: the landing page is a search form with no cards, `/longboard/jobs` has 60 jobs on six pages with a Next link, and signing in (any made-up email and password) adds 20 members-only jobs on two more pages. Members-only postings answer 401 until then.

`http://127.0.0.1:47950/broadfield/jobs` is a big board for screening and detail reads at scale: 600 jobs on six pages of 100, half engineering and half kitchen roles. Each posting page links to three sibling postings at the same company and two archived roles that are not on the board.

`http://127.0.0.1:47950/atlas/` has 300 jobs and exercises page numbers, query filters, sorting, duplicate jobs, sponsored cards and discovery decoys.

`http://127.0.0.1:47950/ripple/` has 300 jobs and exercises load more, query filters, duplicate jobs, initials-only companies and a local ATS redirect.

`http://127.0.0.1:47950/brindle/` has 120 jobs and exercises department filters, four steps, resume prefill and repeatable work and education.

`http://127.0.0.1:47950/folio/` has 36 jobs and exercises portfolio URLs, a required cover-letter upload and a limited rich text answer.

`http://127.0.0.1:47950/harbor-health/` has 48 jobs and exercises five steps, phone codes, availability dates, skill experience and voluntary diversity.

`http://127.0.0.1:47950/lessonloom/` has 42 jobs and exercises three steps, upload or paste a resume, education rows and teaching motivation.

`http://127.0.0.1:47950/parcelpath/` has 60 jobs and exercises four steps, searchable country picker, phone codes, dates and salary currency.

`http://127.0.0.1:47950/clientnest/` has 45 jobs and exercises single page, searchable comboboxes, yes/no questions and multiple skill checkboxes.

`http://127.0.0.1:47950/ledgerleaf/` has 40 jobs and exercises six steps, work history, salary expectations, notice period and review.

`http://127.0.0.1:47950/marketmoss/` has 50 jobs and exercises resume text alternative, validated URLs and a rich answer with a character counter.

`http://127.0.0.1:47950/peoplepetal/` has 36 jobs and exercises three steps, voluntary EEO answers, declarations and an unticked marketing option.

`http://127.0.0.1:47950/cedar-ats/` has 55 jobs and exercises local ATS handoff, guest/account choice, resume prefill and session timeout recovery.

`http://127.0.0.1:47950/framehire/` has 30 jobs and exercises same-origin application iframe with inline validation and receipt.

`http://127.0.0.1:47950/slowgrove/` has 28 jobs and exercises three-to-eight-second page responses and a three-step application.

`http://127.0.0.1:47950/pacer/` has 44 jobs and exercises a short HTTP 429 cooldown (Retry-After on listing pages, none on job pages), a removed job that answers HTTP 410, and a single-page application.

Run `node apps/desktop/test-fixtures/job-sites/check.mjs` for the HTTP self-check. It starts its own server on a random port, visits every original job/application, walks every new listing page, opens representative details and forms, submits one synthetic application per site, checks confirmations and POST logs, then stops that server. It also checks filters, duplicates, unavailable jobs, local redirects, validation, delays and HTTP 429 recovery. It checks iframe and wizard markup but does not execute browser JavaScript.

Every parsed POST is logged as JSON to stdout and the gitignored `apps/desktop/test-fixtures/job-sites/submissions.log`; passwords are redacted and uploads record metadata only. A logged POST proves receipt of a request, not acceptance of an application: validation failures and intermediate saves are logged too. Submission tests must separately assert the server's accepted-application count and the app's outcome, then verify that retries or restarts add no acceptance. All content is local and synthetic. CI and synthetic regression runs send applications only to these fixtures. Without an owner grant, runs against any other site stay prepare-only; authorized live runs follow Real-site runs. See the fixture folder's `README.md` for details.
