# Agent QA tools

Use the installed **Playwright and Electron APIs** for testing. The `qa` command
only handles an isolated launch, local fixtures, diagnostics and cleanup. It does
not restrict actions, choose the test flow or decide whether the product works.
No additional tool installation, service, model integration or release process is
required. Focused harnesses and `pnpm dogfood` remain available.

## Start

> **Note:** `qa` is for interactive debugging and exploration only — it never proves a build is ready. `pnpm dogfood` is the mandatory automated gate (see `AGENTS.md` `## Ready`).

Coordinate the desktop build and launch mode with other agents first, then run:

```sh
pnpm --filter @nestor/desktop qa --doctor
pnpm --filter @nestor/desktop qa
```

The second command opens a Node REPL with top-level `await`. Allocate a terminal
in your agent tool and reuse it. `qa.page`, `qa.context` and `qa.app` are the real
Playwright Page, BrowserContext and ElectronApplication. `.exit` or Ctrl-D closes
only this session's processes and retains the printed temporary directory.

Each launch uses fresh synthetic user data and copies the existing desktop build
so another build cannot replace its main/preload/renderer files mid-test. It does
not rebuild. Dependencies and native parser tools still use the checkout. The
session manifest records which output was copied; its checkout revision does not
prove the output includes unbuilt changes. Coordinate one desktop build before
verifying changed app code, then start a new session. `qa.restart()` reuses the
same private build and data. Previously saved Page/locator handles become stale.

The launcher defaults `NESTOR_BROWSER_HOST` to `embedded` in both AI modes,
including when test hooks are enabled. Explicit environment or `env` overrides
are preserved. Without this selection, the app's test hooks retain the legacy
external Chrome host for compatibility (ADR 0017). `qa.browserHost`, startup output
and `session.json` record the requested host, not proof of the running browser.
For browser-flow checks, verify `browserSession.driver` is
`embedded_browser_agent` and inspect the live embedded `webContents`. Earlier
external-host runs do not establish that the in-app browser works.

Default AI is deterministic. Add `--provider configured` for the app's real AI
configuration. This reads the existing environment files without copying secrets
into artifacts and enables the live-AI test flags for both modules. The selected
mode overrides inherited live-AI test flags. Neither mode restricts browsing. CI and
synthetic regression runs keep data synthetic and send applications only to the local
replica job sites. Never send a synthetic applicant to a real employer. Without an
owner grant, other runs stay `prepare_only` with `submitAuthorized: false`.
The owner's standing grant covers real-site runs, scripted or unattended included,
with his real profile, browser data, settings and application history. Use the
isolated live driver with `NESTOR_LIVE_APPLY_AUTHORIZED=1` and
`up --ai live --net live --live-profile <persistent-profile-dir> --campaign-dir <campaign-dir>`, as described in
[Real-site runs](TESTING.md#real-site-runs); retain and reuse that profile and check
the send ledger and site before any send that could repeat one. Do not turn off
permissions or switch an authorized live run to prepare-only. Replicas are regression
only and never count toward live grades. In the campaign log, record requested and reported model and
effort, build, profile, network and permissions for live runs.
Label which provider actually ran; deterministic results cannot prove model quality.

To check production behavior without test hooks, set `NESTOR_ENABLE_TEST_API=0`
before the command. Use `--provider configured` as well when testing real AI.
The raw Playwright/Electron tools still work with test hooks disabled.

## Use the existing APIs

```js
await qa.page.locator("body").ariaSnapshot();
await qa.page.getByRole("button", { name: "Home", exact: true }).click();
await qa.capture("home");
await qa.page.evaluate(() => window.nestor.launchContext());
await qa.page.evaluate(() => Object.keys(window.nestor.jobFinder.test));
qa.context.pages().map((p) => p.url());
await qa.app.evaluate(({ app }) => app.getAppMetrics());
await qa.app.evaluate(({ webContents }) =>
  webContents
    .getAllWebContents()
    .map((w) => ({ id: w.id, type: w.getType(), url: w.getURL() })),
);
```

Normal Playwright capabilities remain available: mouse/keyboard, uploads,
file choosers, downloads, dialogs, frames, open shadow roots, request routing,
CDP and traces. Use Electron main evaluation for native window and backend
inspection; do not change the production renderer's typed bridge boundary.
Use the existing computer-use tools for OS permissions, native pickers, global
shortcuts or actual microphone testing. Browser evidence cannot establish those work.

For a repeatable probe, use a normal JavaScript module outside the repo:

```js
// /tmp/check-home.mjs
export default async function (qa) {
  await qa.page.getByRole("button", { name: "Home", exact: true }).click();
  // Inspect the current UI and wait for its relevant loaded state.
  console.log(await qa.page.locator("body").ariaSnapshot());
  await qa.capture("home");
}
```

```sh
pnpm --filter @nestor/desktop qa --script /tmp/check-home.mjs
```

Use this script mode from Claude Code's Bash tool when it cannot send input to an
existing terminal. Put the connected flow in one module so the same app and data
remain available throughout it. The interactive REPL requires a tool that can
write to its existing terminal; starting another shell command does not reconnect
to that REPL.

Existing probes can import `createAgentSession` from
`apps/desktop/scripts/agent-qa/session.mjs` and close it in `finally`. Options are
`provider`, `env`, `fixtures`, `trace`, `parallelGroup` and `sessionId`. Use `env` for existing app fault hooks
or a local model-server stub. There is no custom scenario language or assertion API.

## Test the right thing

- **Setup and backend:** use existing test APIs and contract schemas for synthetic
  seeds. Inspect the relevant store rows before testing. Match seeded
  titles, companies and locations to the selected local site's actual listing.
- **User flows:** press real controls for Apply, search and save. Raw preload calls
  can skip screen state updates and produce false stale-UI findings.
  Test flags also change some behavior, such as Settings diagnostics cancellation.
  Read the current accessible tree before choosing controls. Include retrying an
  existing application and following the resulting next screen when testing Apply;
  a new seeded record alone does not cover that path.
- **Failures:** use `qa.context.route(...)`, `setOffline(...)` and service-level
  fault injection. The old `failNextSave` test hook is gone. Chromium
  network controls do not affect Node-side AI requests; use a local HTTP stub or
  service-level inspection for that layer. Verify recovery as well as the error.
- **Local sites:** `qa.sites.url` is a private random-port fixture server;
  `qa.sites.log` holds its synthetic POST receipts. It covers account gates,
  uploads, consent, new tabs, autosaves and multi-step forms. See the fixture
  README for routes. Direct local fixture submissions do not authorize live sends.
- **Design:** wait for the screen to load and inspect screenshots. `qa.capture`
  saves a PNG and accessible tree. Test keyboard focus, scrolling, overflow,
  themes and relevant empty/loading/error states. Resize the real window with
  `const win = await qa.app.browserWindow(qa.page)` then
  `await win.evaluate(w => w.setContentSize(1100, 760))`. Current minimum height
  is 720. For shared-shell changes, check both Job Finder and Live Assistant.

If a long run loses its Page connection, inspect events and `qa.app.windows()`
before restarting. Electron main may still be reachable through `qa.app.evaluate`;
enumerate `webContents` as above and use the observed ID for `executeJavaScript`
or `capturePage()` when diagnosing the embedded browser. A successful main-process
read does not prove the UI is responsive. Avoid restarting just to obtain a new
handle: prepared browser tabs disappear across a restart even when saved records
remain. Likewise, stubbing a native file picker or suppressing focus changes makes
that particular run unsuitable for proving native picker or keyboard-focus behavior.

## Evidence and cleanup

`events.jsonl` records console/errors, crashes, failed requests, HTTP errors and
process output. Known credential values are redacted; arbitrary page content is
not a secrets detector. Keep test data synthetic. `--trace` saves standard
Playwright traces per app launch; view them with
`pnpm --filter @nestor/desktop exec playwright show-trace <path>`. Traces can contain request data, so leave them off
for authenticated live browsing. Scenario failures capture the current screen.
Closing the session deletes its copy of the build. The rest of the run folder is
cleared after two days, so copy what you need out of it ([Disk use](TESTING.md#disk-use)).

The launcher defaults to an exclusive shared lease and detects older Playwright
sessions on macOS/Linux. For an explicitly coordinated parallel run, give every
session the same `--parallel-group` and a distinct `--session-id`, for example
`qa --parallel-group job-finder-check --session-id lane-01`. Programmatic launches
use `createAgentSession({ parallelGroup: 'job-finder-check', sessionId: 'lane-01' })`.
Each session still has a private build copy, user data and random-port replica
server; Playwright and the embedded browser allocate their own debug ports. Other
groups and exclusive launches remain blocked until every group member closes.
Build once before launching the group. Older scripts do not acquire its lease, so
coordination still matters. Windows uses the lease without conflict discovery but
does record the owned Electron PID tree for cleanup. A forced termination can
leave a lease or short-lived `.mutation` lock: inspect its owner record and verify
every recorded PID exited before removing that specific lock. Never sweep
Electron processes.

In QA/campaign reports, record UI outcomes and persisted/backend outcomes separately, with provider/build
context and gaps (summarize plainly for the owner in chat per below). A screenshot, seeded record or launch alone is not a passed flow.

## Persona dogfood runs

Before installing or calling a desktop build ready, run `pnpm dogfood --full --data <real-profile-copy>` (video is ON by default; keeping `network: "block"` on disposable real-profile clones) and pair it with a fresh blind multi-model council on `council-brief.md` + `evidence-manifest.json` and blind computer-use dogfooding across three distinct personas. During focused fix loops, use `pnpm dogfood --area <id[,id...]>` (`pnpm dogfood --list-areas` prints all 12 canonical areas: `shell`, `home`, `find-jobs`, `shortlisted`, `needs-you`, `applications`, `profile`, `job-sites`, `settings`, `assistant`, `live-assistant`, `onboarding`) to get the exact same visual evidence, 30fps video, and blind `council-brief.md` for only the affected area(s); targeted runs are never install-eligible, and a newer targeted FAIL blocks `pnpm desktop:install` even after an earlier `--full` PASS on the same commit SHA.

**Blind-brief rule:** Persona briefs MUST be 100% blind — give only the persona, practical user goal, and starting conditions. Never name recent patches, changed files, PR diffs, or expected bugs in an Explorer brief.

**Dynamic model routing:** Repo docs define QA **roles**, not hardcoded model names. The active model roster, model capabilities (such as native video support), and per-model quota/budget split come dynamically from the user's current orchestration setup and session instructions. Rotate capable peer models across Explorers, independent cross-model Reflectors (always a different model from the Explorer), video-capable smoothness reviewers, and multi-model councils.

- **Quantity seeker:** Goal: review newly found jobs quickly, narrow a large list using keyboard and filters, shortlist a batch of good matches, queue applications, and check whether today's scheduled search and apply progress looks accurate while background work runs. Starting condition: large job pool with active background work.
- **Quality seeker:** Goal: carefully tailor and review a couple of shortlisted resumes before applying, work through open items waiting for user input and uncertain submission checks, verify profile details and background sections read cleanly, and inspect settings across sections. Starting condition: workspace with shortlisted drafts, open items needing attention, and imported profile data.
- **Returning real-data user:** Goal: resume an existing job search on a cloned real-size profile (`--data <real-profile-copy>`), browse active lists and filters while background work runs, switch between screens, and confirm that user actions and settings stay consistent. Starting condition: real-size cloned profile with network blocked to external sites.

### Three-role blind QA protocol (GUITester + VisionDroid + MemoDroid + OSWorld)

1. **Explorer (blind, rotating peer model from the active orchestration roster):**
   - Operates the running Electron app strictly from its blind persona brief.
   - Logs every **first-attempt** friction, stall, dead click, closing dropdown, unexpected scroll/focus jump, or retry immediately to `trace.jsonl`. A recovery or second click never erases the first-attempt failure.
   - Never self-declares `PASS` and never blames its own click or timing when an interaction fails on the first attempt.
2. **Passive Monitor (deterministic QA sensors — external to the in-app model, unaffected by ADR 0079):**
   - Runs alongside the app and writes `monitor-trace.jsonl`: Chromium Long Animation Frames (`long-animation-frame` / LoAF with blocking duration and top script attribution), INP/Event Timing, `layout-shift`, `requestAnimationFrame` scroll-jank gaps, Electron main-process `monitorEventLoopDelay()` p95/max histogram, `BrowserWindow` `'unresponsive'` and `webContents` `'render-process-gone'` events, real main-process IPC round-trip pings (e.g. `stage_counts`), OS window responding status, renderer `pageerror`/`console` error counters, and focus theft detection.
3. **Independent Cross-Model Reflector (fresh context, different model from the Explorer, blind to PR diff):**
   - Follows the AMUSER asymmetric rule: reads only `trace.jsonl`, `monitor-trace.jsonl`, and anomaly keyframes/screenshots — never the PR diff, commit messages, or implementation code.
   - Classifies every finding explicitly into: **App Defect**, **Execution Error**, **Env/Provider**, or **Unresolved** (never silently promoting `UNEXERCISED` or `INCONCLUSIVE` to `PASS`).
4. **Persistent 3-file Dogfood Memory (`<campaign-dir>/dogfood-memory/`):**
   - `episodic-coverage.json` — screens, controls, and load conditions exercised across runs (highlighting blind spots).
   - `reflective-bug-patterns.md` — recurring failure classes and UX regression patterns learned from prior runs and owner reports.
   - `escapes.jsonl` — every bug that reached the owner, tagged with `Reached` / `Triggered` / `Detected` status so future dogfood runs cover it as a durable memory seed + capability check (not a new JSDOM unit test).
5. **Video-Capable Smoothness Reviewer & Fresh Blind Multi-Model Council:**
   - Every `--full` and `--area` run emits a completely blind `council-brief.md` alongside `evidence-manifest.json` v3 (with per-screenshot SHA-256 hashes, non-gating `visualTelemetry` context metrics, and `clips/frame-timestamps.json`).
   - Assign a fresh blind multi-model council (including a video-capable reviewer for `smoothness-10s-30fps.mp4` + `smoothness-metrics.json`) to grade **every** captured screen, sub-tab, theme, narrow viewport, and clip strictly from `council-brief.md` — never PR diffs, commit messages, or implementation code. The coding or orchestrating agent **never** self-grades its own screenshots.
   - **6-Point Visual & UX Craft Council Rubric (cite `docs/UI_DESIGN_RULES.md` rule IDs `T1–T4`, `K1–K4`, `S1–S6`, `D1–D4`, `C1–C4`, `X1–X2`):**
     1. **Color restraint & semantic calm (`C1–C4`, `X1–X2`)** — warning tints reserved for compact badges/pills (no yellow-on-yellow block banners `C1–C2`, max 1 calm status bar per region `C3`, max 1 filled primary CTA per pane `C4`); readable WCAG AA foreground/background contrast in light and dark modes (`X1`); no status clutter.
     2. **Toolbar hierarchy & control parity (`K1–K4`, `C4`, `D1–D3`)** — clear primary vs. secondary action hierarchy with `<= 2` toolbar rows at `1280×720` (`C4`); named height tiers only (`K1`), aligned heights and center-Y `<= 2px` across all side-by-side interactive rowmates (`K2`), `>= 24×24px` clickable targets (`K3`), equal-height `ChoiceCards` (`K4`); zero double-truncation on detail headers (`D1`) and unclipped summary/action controls (`D2–D3`).
     3. **Density, whitespace & layout balance (`S1–S6`, `T1–T4`, `D2`, `D4`)** — 4px grid rhythm (`S1–S2`), `>= 8px` target / `>= 4px` floor divider clearance on both sides (`S3`), popover/sticky/card clearances (`S4–S6`), strict 7-step type scale `>= 12px` with no dynamic per-item font shrinking (`T1–T4`); tight row packing without collapse (`D2`); no phantom trailing scroll voids; primary task canvas dominates the viewport (`Shortlisted` paper `>= 55%` vh, `D4`).
     4. **Copy honesty & zero developer leaks (`D3`, `T1–T2`)** — polished human copy everywhere; zero raw `snake_case` enum tokens, internal field keys, `.env.local` leaks, stack traces, or broken singular/plural grammar; tooltips on truncated copy (`D3`).
     5. **Dark-mode parity (`X1–X2`, `C1–C2`)** — every screen, sub-tab, popover, dropdown, and embedded surface adapts cleanly with crisp contrast and zero blinding light patches or amber-on-amber glare.
     6. **Motion continuity & live responsiveness (`D2`, `D4`)** — continuous 30fps scrolling (both list and resume paper with boundary reversal), detail/resume switches, and pagination stay fluid under active Search/Fit load with zero blank-frame flashes, layout bounce, frozen frames, or focus/dropdown theft.
   - **Same-commit rule:** Every visual review, video audit, and persona report must explicitly cite the **exact target commit SHA** being verified. Earlier-commit reviews are invalid once any subsequent code change lands.
   - **No parked render defects:** Any blank strip, clipped control, collapsed row, low-contrast text, or missing paint noticed in screenshots or clips must be root-caused and turned into a general dogfood check — never downgraded to P2 polish. Note: for `live-assistant` findings, report defects clearly and coordinate with Vigan before editing Live Assistant source files.

### Owner-facing progress & visual Before/After reports

When presenting UI, UX, performance, or dogfood campaign results to the owner:

1. **Write in plain everyday English.** Describe what actually looks, reads, or feels better from the user's point of view — not code internals. Leave out commit SHAs, file paths, component names, gate/rule IDs (`gate_c_*`, `T1–X2`), CSS tokens, and developer jargon unless something failed, the owner asks, or he needs them to act.
2. **Show Before/After visuals for UI changes.** Capture matching baseline ("Before") and post-fix ("After") screenshots of every meaningfully improved screen and present them visually inline (e.g., an interactive side-by-side + drag-slider HTML comparison via `html_preview` / `html_render` in T3, plus simple visual score/latency charts) rather than summarizing visual changes in dense tables or walls of text.
3. **Be concise and honest about what remains.** Lead briefly in plain language with what changed for the user, show the Before/After showcase and council scores cleanly, and finish with any remaining open items or next decision needed. Keep commit hashes, rule IDs, raw manifests, council reports, and full technical logs in the campaign folder outside the repo.

### Capability-level automated dogfood invariants (`pnpm dogfood`)

In addition to performance/freeze sensors, `pnpm dogfood` enforces 37 registered deterministic invariants (100% reconciled in `verdict.json` v3 and mapped with zero orphans across all 12 areas in `dogfood-areas.mjs`) across every screen, sub-tab (`Profile › Job sites`, `Profile › Work history/Files/Answers`, `Settings › Resumes/Applying/App & device`, `Shortlisted › Resume/Edit/Changes/Cover letter`, `Needs you › By application/All items/Saved answers`, `Applications › Board`, `Assistant`, shell overlays `⌘K`/`Activity`/`BrowserPeek`), and route round-trip:

- **Control occlusion, inner-container clipping & sticky-ancestor clearance:** Visible interactive controls inside `<main>` must not be overlapped > 1px by fixed/sticky opaque chrome (including `pointer-events: none` header masks or sticky sub-tab bars like `Settings › Applying`) or sliced mid-control at viewport or inner scroll-container edges.
- **Objective WCAG AA text contrast (`gate_c_text_contrast`):** Visible text nodes (including tinted alert/banner boxes via effective composited background) must maintain ≥ 4.5:1 contrast for normal text and ≥ 3.0:1 for large text in both light and dark themes.
- **Raw developer text & enum leaks (`gate_c_no_raw_dev_text`):** Visible non-code UI text must contain zero raw `snake_case` enum tokens (e.g., `fulltime_permanent`, `part_time`), internal field keys, `.env.local` paths, or stack traces.
- **Laid-out & actually painted collections:** Rendered list rows must not collapse (`offsetHeight >= 48`, inner body `> 0`), windowed rows must pack with ≤ 2px vertical gap, and rendered PNG pixels inside non-empty `[data-list-status]` headers and visible rows must contain painted content (catching silent Chromium/Blink paint drops where DOM text exists but 0 pixels paint).
- **Path-dependent scroll-void integrity:** Navigating from the tallest kept route (`Settings`) back to shorter routes (`Home`, `Profile`, `Needs you`) must not leave phantom trailing blank scroll space.
- **Shared-control geometry & divider clearance (`K1–K4`, `S3`):** Side-by-side interactive rowmates (`input`, `select`, Radix `combobox`, `SegmentedControl`, adjacent buttons) across all crawled screens/sub-tabs (including `Applications › Save view`) must match height and center-Y within ≤ 2px, clickable targets stay ≥ 24×24px, adjacent `ChoiceCards` groups sharing a grid row must align bottom edges within ≤ 2px, and bordered form controls keep ≥ 4px clearance on both sides of computed sibling dividers.
- **Anti-truncation & typography floor (`gate_c_primary_title_truncation`, `D1–D3`, `T1`):** Across `Shortlisted`, `Find jobs`, `Applications`, and `Profile › Job sites` at `1280×720` and `1440×900`, selected detail `<h2>` titles (≤ 110 chars) and company names never double-truncate, `[data-resume-toolbar-row="actions"]` stays single-row (≤ 38px), `[data-list-summary]` controls stay unclipped, list row title containers keep ≥ 200px width, and visible UI text stays ≥ 12px.
- **Surface calm & toolbar budget (`gate_c_surface_calm_and_toolbar_budget`, `C1–C4`):** Across crawled Job Finder screens at `1280×720`, at most 1 filled primary CTA renders per visible pane region, toolbars stay ≤ 2 vertical rows, and zero wide (`≥ 240×28px`) yellow-on-yellow warning banners appear while seeded notices remain visibly rendered as text.
- **Sub-500ms transition continuity & pointer stability:** Switching between ready `Shortlisted` drafts must not remount or blank `[data-resume-content]` / preview iframes or bounce > 12px (catching flickers hidden behind W3C CLS's 500ms exclusion and settle waits), and clicking pagination controls (`Next openings`, `Next sites`) must not shift the clicked button out from under the cursor.
- **In-flight navigation survival:** Multi-step background tasks started on unkept routes (such as `Profile › Job sites` `Check N sites`) must survive navigating away to other screens and returning with truthful running progress or completion summary.

```sh
pnpm --filter @nestor/desktop qa:test
# Only with the shared Electron slot free; does not rebuild:
pnpm --filter @nestor/desktop qa --script scripts/agent-qa/smoke.mjs --trace
```
