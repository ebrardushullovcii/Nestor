# Architecture

## Workspaces

- `apps/desktop`: Electron main, preload, renderer
- `apps/website`: the public landing page, static and outside the pnpm workspace; Netlify deploys it from `main`
- `packages/contracts`: schemas, DTOs, typed IPC
- `packages/core`: small shared helpers and result types
- `packages/db`: persistence and repository boundaries
- `packages/browser-runtime`: browser lifecycle and generic automation primitives
- `packages/browser-agent`: browser workflow policy, prompts, tool use, structured outputs. `page/` describes what a page looks like to the model, `agent/` holds the shared model contracts and `page-tools/` the ordinary browsing tools; `site-profile/`, `search/`, `apply/` and `replies/` are the jobs built on them and import only downwards. `scripts/job-finder-areas.mjs` lists who may use whom; `pnpm job-finder:check` enforces it
- `packages/job-finder`: the work behind Job Finder's screens, one folder per job: `job-search`, `job-sites` and `matching` find and judge jobs; `resume-import`, `profile` and `resumes` hold the person and their resumes; `applying`, `applications` and `replies` send and follow up; `daily-run` schedules; `assistant` works with all of them; `shared` is what every folder may use
- `packages/job-list-policy`: shared listing identity, activity and ordering rules; no repository or workflow orchestration
- `packages/live-assistant`: live call sessions, transcription queue, streamed answers, hotkey plan, review
- `packages/agent-runtime`: product-neutral agent and conversation loops
- `packages/ai-providers`: provider interfaces and adapters for chat, vision, STT, and embeddings
- `packages/os-integration`: native helpers Electron cannot provide (today: Windows DPAPI)

## Boundary Rules

- renderer talks to Electron main through typed preload APIs only
- cross-package contracts live in `packages/contracts`
- package public APIs are the only supported import surface
- `browser-runtime` stays generic; site or workflow policy belongs higher
- `job-finder` discovery, source-debug, and apply preparation stay source-generic; do not add per-board route builders, query maps, triage overrides, or policy branches that only make sense for one job source
- source-specific code is acceptable only for reusable provider adapters or contained `browser-agent` extraction/navigation quirks
- reusable provider adapters currently include public Greenhouse, Lever and Ashby board ingestion and Workday candidate-experience ingestion; they normalize provider payloads into shared discovery contracts without adding board-specific workflow policy
- `pnpm source-generic:check` guards the browser/discovery boundary
- Live Assistant call state belongs to `live-assistant`; Electron media permissions, the popup window, session hotkeys and screen capture live in `apps/desktop/src/main/live-assistant/`. Module-scoped lint and structure rules (`eslint.live-assistant.mjs`, `scripts/check-live-assistant-structure.mjs`) enforce its boundaries
- the renderer has one folder per module, `features/job-finder/` and `features/live-assistant/`, and inside each one folder per screen or job. The biggest screens (`shortlisted/`, `needs-you/`, `profile/`) keep the screen at the top and the rest in smaller folders by what the person is doing. A screen never imports another screen: what two need lives in Job Finder's `shared/`, `lists/` or `application-detail/`, and what both modules need in `components/` or `lib/`. The saved data follows the same pattern: `packages/db/src/job-store/` has one folder per kind of record (`jobs/`, `applications/`, `needs-you/`, `resumes/` and so on), and other packages only reach it through `job-store.ts` and `applications.ts`. So does the browser: `packages/browser-runtime/src` goes from plain page facts (`page/`, `requests/`, `controls/`) to the browsers that use them (`runtime/`, `companion/`), and `apps/desktop/src/main/services/browser` holds the app's browser window. Everywhere a big class is one state object, functions that take it, and a thin file in front. `scripts/job-finder-areas.mjs` lists Job Finder's folders, on the screens' side, in `packages/job-finder/src`, in the saved data and in the browser, and which may use which; `pnpm job-finder:check` and `pnpm live-assistant:check` enforce it, with limits on file and function size
- native helpers are a last resort and must stay behind `packages/os-integration`

See [ADR 0007](adr/0007-source-generic-browser-workflows.md) for the source-generic browser decision.

## Main Flows

- desktop: renderer -> preload -> Electron main -> package services
- resume import: desktop ingress -> parser/text/vision branches -> review candidates -> accepted canonical writes
- discovery: the normal Find jobs engine collects HTTP lists, provider feeds
  and JSON-LD, screens professions in batches, reads full listings, merges
  sightings, then fits missing or stale judgments in bounded background passes,
  prioritizing visible jobs. Relevant profile, goals and listing changes retire
  previous fit inputs; contact edits do not. `browser-agent` owns
  collection policy, prompts and structured outputs; `job-finder` schedules the
  work and persists through the indexed job store in `db`. Fit and resume
  writing share the same complete listing text. Browser navigation fallback
  and source-debug use `runAgentLoop` with general page tools, `extract_jobs`,
  `saved_jobs` and `finish` (ADR 0023); fallback collects cards without a fit gate.
- applications: the apply agent fills the form and sends it only under Send
  for me or the person's explicit Send instruction; the person can also send
  on the retained form itself (ADR 0024, ADR 0027). Queued work keeps its mode.
  Browser packages own generic observation and execution hands;
  `job-finder` owns authority envelopes, preflight, idempotency, revocation,
  lineage, and tri-state outcome truth. Models and heuristics may
  propose typed actions but cannot grant authority or prove external outcomes.
- form answers: Needs you owns open questions, drafts and remembered answers
  in the indexed application store. Matching questions share a task by key,
  scope and compatible input; an answer releases waiting attempts once their
  remaining tasks are resolved. Profile holds resume facts and structured eligibility, and has no form-answer editor. The screen
  and Assistant share typed Needs you commands. Answering a question does not
  grant sending authority: the apply engine still enforces authority envelopes,
  preflight, revocation and idempotency before any send.
- assistant (ADR 0037-0039): renderer sidebar -> typed preload `assistant` bridge -> `job-finder:assistant:*` IPC -> the main-process session host in `packages/job-finder/src/assistant`. The host runs `runConversationTurn` from `packages/agent-runtime` (product-neutral: steering at tool boundaries, per-tool deadlines, generation fencing, streaming) with Job Finder tools that call shared typed commands, the profile service and desktop ports (searches, application runs, sends, files, the lent browser tab). Conversations, events, operations, change receipts, grants, plans, result sets and checkpoints persist in `assistant.sqlite` through `packages/db`'s assistant repository. Renderer screens publish context references (route, focus, list ids, editor snapshots) and never call tools. Model routes and streaming come from `packages/ai-providers` (`NESTOR_AI_ASSISTANT_*`).
- job sites: `job_sites` in the indexed job store owns enabled state, label, URL, provider/lane, health, last-searched and sign-in state. Typed site commands serve fixed-size pages to Profile, setup and the Find jobs picker; row-level edits never save Profile. The runner reads enabled site rows, and source-debug writes its guidance metadata to one site row.
- source-debug: `job-finder` orchestrates phases and artifacts, `browser-agent` returns structured attempts, and `db` saves site instructions; runs, attempts and evidence refs remain in memory for the app session
- browser visual evidence: `browser-runtime` owns screenshot capture and cleanup; `browser-agent` owns generic trigger policy and interpretation; `job-finder` handles typed evidence refs and schema-validated summaries
- Live Assistant call: renderer capture and ask box -> typed preload `liveAssistant` bridge -> `live-assistant:*` IPC -> the main-process host around `packages/live-assistant` -> local speech worker (`packages/os-integration`) or command transcription, answers and optional summaries (`packages/ai-providers`) -> `live-assistant.sqlite` (`packages/db`) -> typed events back to the main window and popup
- generative AI: domain services -> a small product-specific agent harness -> `packages/ai-providers` -> OpenCode Go. Muse Ember 1.1 (`muse-ember-1.1`) is the default for text, tools, assistant, resume/browser vision, and aggressive resume tailoring through the Responses API at `high` reasoning effort (1,048,576 context window, 270,000 OpenCode published output ceiling; explicit role or per-task env vars and Settings > AI routes still override code defaults, Ember runs every task at `high`; the `low`/`medium` bulk task defaults apply only to DeepSeek models per ADR 0079's 2026-12-11 note). Live Assistant answers use the same model through Live Assistant's own settings route at `low` effort and do not read these defaults. Image-input support is not feature-quality acceptance. The harness gives the model narrow typed read/write/validate tools over a temporary task transaction, records every call, and separates direct work, correction, validation, fallback, and final product output. Domain code still owns canonical state and user-review rules. Local Codex bridges remain replaceable loopback development transports. Live Assistant transcribes speech locally with one English streaming model (Parakeet).

### Persistence safety

- Opening an older `job-finder-workspace.sqlite` imports its saved data into
  `job-finder.sqlite` once through `packages/db`. The source stays untouched,
  the destination is backed up, and row checks and an import receipt commit
  together. Reset keeps the receipt so retained data cannot reappear.
- Find jobs, Shortlisted and Applications read indexed pages and counts from
  the job store, not a whole-workspace snapshot. List pages must never feed a
  destructive collection replacement.
- Job, resume and application commands write selected rows in immediate SQLite
  transactions. Profile, goals, settings and setup have their own row stores;
  search progress lives in search and source rows. The durable source queue
  snapshots each selected target before work starts; source results, queue
  acknowledgement and completion counts commit together. Quit or crash leaves
  the running search resumable at startup; explicit Stop remains stopped.
  Accepted listing cards also persist before a browser checkpoint returns.
  Only active screening waves load into memory; leased cards survive a crash
  and stay stored until the source's complete result is acknowledged.
  Related cards' detail reads drain in one ordered queue per source; the next
  wave screens without waiting for them.
- Resume-affecting profile and settings writes invalidate affected approvals
  in the same transaction (`packages/db/src/job-store/profile/profile-effects.ts`).

### Application tracking

- Open shows the retained application page, or opens its URL and explains that
  the earlier page is gone. It never queues preparation or changes the saved
  mode. Apply again and Try again explicitly queue preparation in that mode.
- Ready applications offer Send through the same durable send ledger as the
  Assistant. A person's own press on a bound prepared page is recorded
  immediately as uncertain. The person can report sent or not sent from any
  application that is not confirmed sent; this records their word and time
  without executing a send, including when no earlier ledger row exists.
- Manual tracker stages never change apply-run authority, browser outcomes,
  external-write evidence, or submission receipts. Final submission is
  governed only by the typed authority envelope from ADR 0012, which the saved
  apply mode creates and updates (ADR 0024).

## Resume Safety

- Apply takes the ready resume at the chosen level, approved or not (ADR 0079): the PDF made at approval, or one rendered for the application from the unapproved draft; original-CV mode requires the imported source file to remain available on disk. The application records the file it attached (path, SHA-256, level, approval time or null)
- browser apply runtimes receive one typed application-resume artifact whose source is either `tailored_export` or `original_upload`; orchestration must not fabricate a tailored export for an original file
- a stale draft is written again before Apply takes it
- every canonical experience remains represented in the editor even when excluded from recruiter-facing output
- final sends require an authority envelope and preflight: Send for me uses
  `autonomous_submit`, and the person's Send confirms `confirm_before_submit`.
  `prepare_only` never grants a final send; `submitAuthorized` alone is not authority
- intermediate answer saves are allowed in either mode, pinned to the initiating
  form frame’s own origin, with recognizable non-final semantics and any saved
  envelope still narrowing permissions. Uploading the selected attachment uses
  a separate file-bound window; neither permission grants a final action
- Browser Runtime keeps Playwright `Page` private and exposes optional typed
  application observation/exact-one-action hands only to main-process
  composition. Job Finder owns the authority/preflight/idempotency policy around
  those mechanics in
  `packages/job-finder/src/applying/sending/application-submission-runtime.ts`, called
  by the application service. The explicit main-only subpath also exports this
  seam. Click and request facts alone cannot prove `submitted`; browser hands
  must observe an employer confirmation
- uncertain outcomes block automatic retry. The person settles one with what
  they checked on the employer site, through Applications' "It went through" /
  "It didn't go through" or the Assistant's confirmed resolution action; main
  derives evidence and lineage from persisted state. For a send the app made,
  the authority repository records the resolution and idempotency, then the
  application store updates the matching attempt to submitted or stopped. A
  send with no authority record (the person's own press, or one the app closed
  during) is settled in the application store alone. After the person's own
  send, the kept page may also supply the employer confirmation. No path grants
  a new send
- a timed-out automated send keeps its exact page for a bounded read-only
  receipt check. Only fresh employer acknowledgement correlated to that same
  action, request and preparation identity can settle the application. A
  person taking over ends that automated check. The original guard outcome
  and consumed retry key stay in history; checking never re-arms the send.
- Job Finder application runs operate as a full-access harness ([ADR 0079](adr/0079-job-finder-is-a-harness.md)): the in-app model receives complete facts, every tool, its action history and the person's settings as instructions, and our code carries out and records what it decides. No mode withholds tools or blocks ordinary site requests, uploads or intermediate saves with request windows, mutation guards, step/time budgets or side-model vetoes. Only ADR 0079's six mechanics remain in code: tool schema/stale-control contracts, secret isolation, the send ledger (intent before click, outcome after), no automatic replay of a consumed send call ID, stop/durable-state/idle-reconnect handling, and user-configured numeric limits. Observed page actions alone never prove submission; confirmed sends require observed employer confirmation or explicit operator resolution
- authentication remains owned by the browser session. The default desktop browser uses sandboxed Electron tabs and a persistent session; main may bring sign-ins over from a browser profile the user picks from a discovered list, but cookie values, profile paths and credentials must never enter renderer state, prompts or logs. The browser also owns an OS-encrypted password vault through a db repository, explicit save/update offers, password CSV import and supported profile import. Only non-secret metadata reaches the app renderer. Exact-origin/frame/form binding is checked before autofill. Emailed verification codes may be read from the signed-in mailbox in a second tab for the current step without entering saved answers, the profile or retained evidence; non-email MFA and creating a new Google account stay with the person. The person's settings guide CAPTCHAs, sign-ins, account creation and sending as instructions, handing off to Needs you on the open page only after a real attempt when a step still fails or requires a secret or fact the person alone has. See [ADR 0017](adr/0017-embedded-job-finder-browser.md) and [ADR 0079](adr/0079-job-finder-is-a-harness.md) for browser ownership, secrets and harness boundaries
- resume invalidation lives in `packages/db/src/job-store/profile/profile-effects.ts`; edits and level changes clear approval in `packages/db/src/job-store/resumes/resume-draft-changes.ts`

## Live Assistant Capture Protection

Live Assistant has one popup window. Its "Hide from screen sharing" setting calls Electron's `BrowserWindow.setContentProtection(true)`, which is a request, not proof. Real per-platform verification, if added, belongs behind `packages/os-integration`. The plan in `docs/plans/live-assistant-rebuild.md` lists where the module now departs from ADR 0003 and ADR 0008.

See [ADR 0003](adr/0003-live-assistant-live-session-architecture.md) and [ADR 0008](adr/0008-visible-first-live-assistant.md).

See [ADR 0010](adr/0010-opencode-go-mixed-text-and-vision-routing.md) for configured text/vision routing and [ADR 0009](adr/0009-luna-high-default-and-capability-contracts.md) for the contract-first AI boundary that remains in force.

## Proven Architectural Tradeoffs

### Append-only apply history for prompt caching

#478 made apply history append-only on prefix-cached routes. A live Workday
application at FICO (application 221, 2026-12-02) re-verified the tradeoff. Three
folds of old tool results invalidated the cached prefix and accounted for 38.9%
of the run's uncached tokens. One fold caused a 25.95-second re-prefill stall.
Cache hits fell from 97.8% on the earlier append-only Workday baseline to 95.3%,
and uncached tokens and latency per call rose.

Keep `staleToolResultChars: null` for Apply. Reduce input and turns with a concise
prompt, `parallelToolCalls: true`, and one `fill_fields` batch per visible step.

### Per-model task effort defaults

Task effort defaults depend on the route's model
(`resolveTaskReasoningEffortsFromEnvironment` in
`packages/ai-providers/src/transport/model-payload-normalization.ts`). An explicit
`NESTOR_AI_*_REASONING_EFFORT` variable or a Settings > AI stage override always
wins.

- **Muse Ember 1.1** (the default for every stage) runs every task at the main
  effort, `high`: `page_read`, `listing_screen`, `fit_batch`, `apply`, writing,
  imports and the assistants. In the 2026-12-11 benchmarks, Ember at `low`
  misread 5 of 7 sources (8 false non-vacancies), and every passing Ember run
  used `high`. The owner approved `high` on every task for Ember on 2026-12-11
  (ADR 0079 amendment).
- **DeepSeek V4.1 Flash** keeps its benchmarked bulk defaults while it is the
  active model: `page_read` `low` (#611, 2026-12-02: 2.11× avg / 2.42× p95
  faster, 47/47 field completeness; `extractJobsFromPage` 1.48× avg / 2.65× p95
  faster, 39/39 recall), `listing_screen` `low` and `fit_batch` `medium`
  (2026-12-09 cost audit). Decision steps stay on the main effort.

Any other model uses the main effort for every task. See ADR 0079's 2026-12-02,
2026-12-09 and 2026-12-11 notes before changing effort defaults.

### Muse Ember 1.1 (`high`) default and prompt-tuning tradeoffs

Live multi-level in-app benchmarks (2026-12-11) compared `muse-ember-1.1-free`
(`low` / `medium` / `high` / `xhigh` / `max` on OpenCode Go Responses API)
against `deepseek-v4.1-flash` (`none`–`max` on Chat Completions) across imports
(TXT/PDF/DOCX), public-board `search:eval`, email and rich-text cover-letter
applies, personal-claims honesty traps, multi-step ATS replicas, cross-domain
resumes (including German), sidebar Assistant, and 3-turn Live Assistant:

- **Stay on `high` for Muse Ember 1.1 — never raise defaults to `xhigh`/`max`.**
  On `high`, Ember was 2.2×–3.2× faster on imports, resume writing, the sidebar
  Assistant and Live Assistant (Apply timing is tracked separately), passed 3/3
  multi-format imports (`10–13s`), 4/4 cross-domain resumes (including German
  where DeepSeek `high` failed after 24 search calls), and 3/3 Live Assistant
  turns (`46s`, vs DeepSeek `high` hitting the 60s timeout fallback), at `$0`
  live (and ~2×–4× cheaper at estimated post-free rates). Raising Ember to
  `xhigh` or `max` caused reproducible regressions: dropped contact fields on
  resume imports (`2/3` on `xhigh`, `1/3` on `max`), collapsed cover-letter /
  apply-email formatting, worse `close` top-10 search ranking (`6/8` on `max`),
  and date/action hallucinations.
- **Keep `max_output_tokens` at OpenCode's published `270_000` ceiling**
  (`packages/ai-providers/src/transport/model-output-limit.ts`). Muse Ember 1.1 has a
  `1,048,576` input context window and a rare (~0.4% of calls) stochastic output
  degeneration loop that hits `max_output_tokens` after <500 reasoning tokens
  while normal form turns use ~600–2,100 output tokens; raising the output cap
  extends a runaway loop rather than unblocking legitimate work.
- **Streams that send reasoning summaries reconnect after 90s without model
  progress.** `REASONING_SUMMARY_MODEL_PROGRESS_IDLE_TIMEOUT_MS`
  (`packages/ai-providers/src/transport/model-request-transport.ts`) applies to every
  streamed request with `reasoningSummary` (fit, resume, Apply, assistant,
  search). SSE heartbeats keep the socket clock alive but do not count as
  progress, so a stalled stream reconnects at about 90s instead of sitting
  silent for 5 minutes. A stream that keeps sending deltas has no total time
  limit. Non-streaming routes keep the 300s socket clock.
  `NESTOR_AI_IDLE_TIMEOUT_MS` and
  `NESTOR_AI_SEARCH_MODEL_PROGRESS_IDLE_TIMEOUT_MS` override it.
- **Source-generic prompt refinements closed the remaining Ember `high` gaps**
  in multi-trial live A/B testing: distinguishing focused specialty requests and
  hands-on Senior/Staff IC roles from generic generalist roles in `FIT_INSTRUCTION`
  (`packages/browser-agent/src/search/fit/fit-request.ts`) raised `search:eval`
  pass rate from `1/3` to `2/2` (hitting `8/8` Precision@8 on trial 2); explicit
  external-channel boundaries, complete-turn closure, and copy-ready drafting
  rules in `ASSISTANT_SYSTEM_PROMPT` (`packages/job-finder/src/assistant/prompt.ts`)
  raised out-of-scope refusals from `0/2` to `2/2` (and `2/2` on LinkedIn DM
  generalization) while cutting Assistant API calls ~35%; and explicit unrecorded
  relocation/age/declaration checks plus email/cover-letter formatting rules in
  `createApplySystemPrompt` (`packages/browser-agent/src/apply/prompts/apply-prompts.ts`)
  kept iframe/claims honesty and multi-paragraph apply writing at `2/2`.

## Known Debt

- `browser-runtime` depends on `@nestor/browser-agent` at runtime:
  `runtime/browser-agent.ts` loads `runJobSearchAgent` and
  `createApplyPageHands`. This crosses the intended lower-level runtime boundary
