# Live Assistant rebuild

The foundation, optional local English streaming, meeting summaries and read-only Job Finder links are implemented.

This plan replaces the parked Live Assistant code rather than refactoring it. It
keeps only what still fits: the transcript and chat ideas, the separate SQLite
file, Electron capture and permission handling, the popup window idea and a
bounded per-source audio queue. ADRs 0003, 0008 and 0047 are history; where this
plan disagrees, the plan (and the code it produced) is current.

## 1. Product the structure must carry

1. A live call helper: hears the person's mic ("me") and system audio ("them")
   on macOS and Windows, transcribes locally and fast, turns what the other
   side finishes saying into a question (suggested, answered automatically or
   left alone, as the person chooses) and streams a short, direct answer into
   an on-screen popup.
2. Hotkeys, configurable in Settings and active only during a session: answer
   now, screenshot and answer in one step, send or dismiss the newest
   suggestion, pause/resume, show/hide popup.
3. A popup with a box the person can type into, with image or screenshot attach.
4. Request content protection for the workspace and popups. Some sharing tools can still capture them.
5. Meeting notes after the call: what happened, the questions, the answers and
   an AI summary, linkable to a Job Finder job or application so answers can use
   the job description and the person's resume.
6. A paid, light desktop install: no mandatory model download. Transcription is
   a pluggable engine chosen in Settings (Hex first, user-supplied later). The
   answer route (model, effort) is Live Assistant's own setting, fast and low
   effort by default.

## 2. Target architecture

```
renderer (page + popup)                     Electron main                         packages
─────────────────────────                   ─────────────                         ────────
transcription/audio-recorder ─ audio ───▶ main/live-assistant/ipc-routes ──▶ @nestor/live-assistant
ask-box ── typed/screenshot ask ───────▶        │                                 ├─ transcription pipeline ─▶ engine (ai-providers)
state/live-assistant-store ◀── typed deltas ── event-broadcast ◀── events ───────┤─ answer pipeline ─────────▶ answer model (ai-providers)
                                               │ popup-window, session-hotkeys    ├─ session controller
                                               │ screen-capture, media-permissions└─ store ─────────────────────▶ @nestor/db live-assistant store
                                               └ answer-route (credentials)                                        (live-assistant.sqlite)
```

Data flows one way: commands go renderer → main → package; facts come back only
as typed events. No window ever receives a whole-workspace snapshot after its
first read.

### Packages and folders

| Location                                                 | Holds                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Why it exists                                                                                                                                        |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/contracts/src/live-assistant/`                 | types and the zod schemas for values that cross in from a window or a file: `session.ts` (session, transcript line, turn, note; plain types), `settings.ts`, `events.ts` (event union, state snapshot, status), `commands.ts` (IPC inputs, channel names, bridge interface)                                                                                                                                                                                                                                                                                                                                                                                                                                             | One definition of every shape that crosses a process or package boundary. Imports only `../base` and `../ai-settings` (provider ids, effort values). |
| `packages/live-assistant/src/`                           | product logic, no I/O of its own. Root: `live-assistant.ts` (composition), `commands.ts` (what a person can do with a call), `call-pipelines.ts` (per-call wiring), `ports.ts` (what the desktop app gives it, types only), `live-routes.ts`, `live-services.ts`. Folders: `transcription/` (sound to transcript lines), `language/` (what their words are and mean), `pictures/` (of their screen), `prompt/` (what the AI gets), `answers/` (asked for, written, on screen), `questions/` (from what they said to a card or an answer), `session/` (controller, answer context, compaction), `prep/` (preparation and coaching), `review/` (summaries, timeline, export), `settings/` (also the shortcut plan)        | The behaviour a test can drive without Electron. Ports are injected.                                                                                 |
| `packages/ai-providers/src/live-assistant/`              | `answer-model.ts` (streamed answer call), `transcription-engine.ts` (engine port), `command-transcription-engine.ts` + `command-line.ts` (Hex and any user command)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Provider adapters live with the other providers; the engine and model ports are defined once, here.                                                  |
| `packages/db/src/live-assistant/`                        | `live-assistant-store.ts` (repository), `schema.ts` (DDL and versions), `rows.ts` (row mapping), `legacy-import.ts` (one-time import of the old sidecar)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Persistence stays behind a repository interface.                                                                                                     |
| `apps/desktop/src/main/live-assistant/`                  | Root: `live-assistant-host.ts` (composition root), `ipc-routes.ts`, `follow-core.ts` (windows and shortcuts follow the call), `call-commands.ts` (what a shortcut or the tray does), `native-helpers.ts`. Folders: `transcription/` (speech worker and model, streaming route, call audio, media permissions), `models/` (answer route, provider keys, model list, development connections), `meeting/` (the call's meeting, tab and browser, share tracking, screen capture), `popup/` (popup and pin windows), `hotkeys/` (the call's shortcuts, typing), `pictures/` (saved pictures, attached files), `jobs/` (Job Finder's jobs and rounds), `windows/` (events to every window, screen-share protection, stealth) | Everything that needs Electron. One folder instead of `routes/`, `services/` and five `setup/interview-*` files.                                     |
| `apps/desktop/src/preload/live-assistant.ts`             | the typed bridge                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Same pattern as the other bridges.                                                                                                                   |
| `apps/desktop/src/renderer/src/features/live-assistant/` | `live-assistant-page.tsx` at the root. Shared job folders: `transcription/` (audio capture), `session/` (the live call), `prep/`, `meeting/`, `popup/`, `review/` (history and review), `settings/`. Renderer-only: `chat/` (questions with their answers), `questions/` (heard in the call), `ask/` (the ask box), `models/` (choosing an AI), `readiness/` (what a call still needs), `workspace/` (sidebar and page), `state/` (external store + pure event reducer), `setup/` (start-call form), `schedule/`, `shared/`                                                                                                                                                                                             | Folders are named after the job they do, with the same name in every layer that has code for that job.                                               |

`packages/os-integration` loses every Live Assistant type: none had a real
implementation. It keeps Windows DPAPI and now owns the native speech decoder. Native capture exclusion verification,
if ever needed, comes back there as a real adapter.

## 3. Naming conventions

- Files are kebab-case and name what they hold (`answer-pipeline.ts`, not
  `utils.ts`). No `interview-` prefixes; the module is Live Assistant.
- Contract types: `Live*` for session entities (`LiveSession`,
  `LiveTranscriptLine`, `LiveTurn`, `LiveNote`), `LiveAssistant*` for module
  surfaces (`LiveAssistantSettings`, `LiveAssistantEvent`,
  `LiveAssistantState`, `DesktopLiveAssistantBridge`). Schemas end in `Schema`.
- Vocabulary: a _session_ is one call; a _line_ is one transcribed chunk
  from `me` or `them`; an _utterance_ is consecutive `them` lines up to their
  pause; a _suggestion_ is a finished utterance waiting for the person to send,
  edit or dismiss (never stored); a _turn_ is one question and its answer
  (detected, suggestion, answer-now, screenshot or typed); a _note_ is something the person adds in
  review. "Cue card", "overlay", "rehearsal" and "panic hide" are retired words.
- IPC channels: `live-assistant:<verb>` constants exported from contracts.

## 4. Data model and storage

Separate file `live-assistant.sqlite` in user data, WAL, `synchronous=NORMAL`,
`PRAGMA user_version` migrations.

| Table                                                                                                                                          | Write pattern                                                                   |
| ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `settings` (one JSON row)                                                                                                                      | replaced on a settings change                                                   |
| `sessions` (id, status, title, context, call type, job link, started/ended, counts)                                                            | insert at start; one-row update on pause/resume/end                             |
| `transcript_lines` (session, seq, speaker, text, times, engine, ms)                                                                            | append-only                                                                     |
| `turns` (session, seq, trigger, question, heard, sent as, attachment metadata, answer, status, error, model, effort, first-token and total ms) | insert at start, one update when it finishes; streaming deltas never touch disk |
| `summaries` (session, body, error)                                                                                                             | replace on generation, keep the previous body on failure                        |
| `notes`                                                                                                                                        | append-only                                                                     |
| `meta`                                                                                                                                         | schema version, legacy-import receipt                                           |

Cost per transcribed segment is one indexed insert (about 200 bytes), not a
rewrite of the session. A 2-hour call is roughly 1,500 lines and 100 turns:
well under 2 MB on disk and no growth in write cost over time. Raw audio is
never stored. Turns keep attachment metadata only; pictures sent to the AI are
files beside the database, kept as long as the person chose.

Status is one field: `active | paused | ended | interrupted`. A session found
`active` or `paused` when the store opens was cut off by a crash; it becomes
`interrupted` and stays reviewable.

### Existing stored sessions

Migrated, never silently destroyed. On first open the store imports the old
sidecar (`live-assistant-workspace.json.sqlite`) or, if only that exists, the
legacy JSON (`live-assistant-workspace.json`, including the `interview-helper`
module name). Mapping: microphone segments → `me` lines; meeting audio and
native-caption segments → `them` lines; typed questions and chat messages →
turns with trigger `typed`; cue cards → turns whose answer is the card's text;
transcript annotations → notes; the old active session → `interrupted`. The
import and its receipt commit in one transaction; on failure nothing is
written and the next open retries. Legacy files are left untouched (the person
can delete them; the app does not). Old prep artifacts, rehearsal results,
overlay preferences and consent flags are not imported: none has a place in
the new model, and they are still in the untouched legacy files.

## 5. State flow: main ↔ renderer ↔ popup

- A pinned window reads its own notes through `readPins()` and receives individual additions and removals through `onPinChange`. Each request is scoped to its sender. It receives its own focus and opacity state separately, never subscribes to live call events and does not save its contents to disk.
- The workspace and live popup each call `getState()` once: settings, status, the active session with
  its last 200 lines and 50 turns.
- Each subscribes before reading state and buffers events until the read completes. Main keeps a subscriber set (by `webContents`, removed on
  destroy) and sends only to subscribers, only these events:
  `settings`, `status`, `session` (active session row or null), `brief`, `caption`, `line`,
  `turn` (a turn row when it starts or finishes), `turn-delta` (turn id +
  appended text), `suggestions` (the whole pending list, newest first; it is
  transient state and clears when a call starts or ends), `lane` (per-source transcription state, including the
  last engine error, which is shown live and not stored), `history` (the
  archive changed; the history screen re-reads its page).
- The renderer applies events in a pure reducer (`state/apply-live-event.ts`)
  inside one external store per window (`useSyncExternalStore`), keeping the
  same bounds. History and review read full sessions on demand.
- Delivery order is the emit order on one channel, so no timestamps are needed
  to reconcile.

## 6. Independent pipelines

All run in main, none inside another's queue. Each is cancellable through an
`AbortSignal`.

- **Capture** uses an `AudioWorklet` with `getUserMedia` for the selected
  microphone and `getDisplayMedia` for all-app loopback. On macOS 13 and later,
  a ScreenCaptureKit helper can supply one app’s audio through the same
  processing functions. Pre-call tests use an isolated transcription run.
  The segmenter keeps 160 ms of audio before speech and checks the signal level
  for each frame. It splits long speech near gaps or at the clip limit
  (default 4 seconds). Independent 16 kHz mono WAV clips cross IPC as bytes.
  The last clip carries `endOfUtterance`. When the previous clip already
  contained the last word, an empty final clip marks the pause.
- **Transcription** (package): one queue per source with a backlog of 2 (when
  full the oldest waiting chunk is dropped), and one transcription at a time
  across both sources, oldest chunk first: Hex refuses a second request while
  one is running. Pause and end abort the run (in-flight results are discarded
  by a session-epoch check). An engine that exits with "no speech" counts as
  silence. Empty text and isolated engine markers produce no transcript line.
- **Utterances** are grouped by the other person's measured silence
  (`questions.waitForPauseMs`, default 500 ms). While a question is open,
  overlapping microphone lines and the time that Hex spends transcribing
  do not end it. Older callers that omit `endOfUtterance` still use a silent
  clip, microphone line or inactivity timer. Any utterance can be a question.
- The saved mode can be changed in setup, the live controls, the popup and
  Settings. Changing it clears pending suggestions and retains the transcript.
- **Question flow** (package, `questions/question-flow.ts`), by
  `questions.mode`:
  - `suggest` (default): each finished utterance becomes a suggestion, newest
    first, at most `questions.maxSuggestions` (default 3; the oldest is
    dropped). The person sends it as is, edits then sends, or dismisses it. The
    newest is the large one with labelled buttons and the target of the send
    and dismiss hotkeys. Default because the person stays in control and
    nothing is spent on small talk.
  - `automatic`: each finished utterance is answered at once. The prompt lets
    the model reply `NO_ANSWER: <why>` when nothing needs answering; that turn
    is stored as `skipped` and shown as one compact line. The model judges; no
    classifier, second model or keyword rule.
  - `manual`: nothing from their speech; only typed questions, answer now and
    screenshot and answer.
  - A sent suggestion becomes a turn with trigger `suggestion`, `heard` (what
    was transcribed) and `sentAs` (`as_is` or `edited`), so review and export
    show what was actually asked.
  - Answer now uses what they are still saying (and closes it), else the
    newest suggestion sent as is, else the last finished utterance.
- **Answering** (package): latest question wins. Starting a turn aborts the
  turn in flight (it is saved as `cancelled` with its partial text). Deltas
  stream to the windows; the final text and timings are stored once. Triggers:
  a finished utterance in automatic mode, a sent suggestion, answer now,
  screenshot and answer, typed ask with optional images. The screenshot model
  handles turns with images. The technical model handles other turns in
  technical and mixed interviews. Chat handles the rest. Screenshots are the display under the pointer as a JPEG, at most
  1,920 px on the long edge.
- **Meeting summaries** use the summary model after an explicit end when
  `autoSummary` is enabled, or on request in History. The input includes the
  full transcript, private questions, manual notes, call context and job label.
  A summary runs independently of live answers and stops on delete or shutdown.

### Answer model input

System prompt (role, brevity, first person, speakable, code when asked), the
person's own instructions from Settings, the session context typed at start
(plus any linked posting and optional base résumé), the
last 60 eligible finalized transcript lines, the last three eligible completed
exchanges, then the question and its images. The model's text is shown as it arrives and stored unchanged.

Under AI model, one switch controls whether microphone speech enters live
answers and compaction, on for new people. Enabling it includes earlier
microphone lines in the current call. Disabling it discards the rolling
summary and removes earlier answers from future model requests because they
may quote the microphone. It cannot retract previously sent requests.
Microphone speech never supplies an automatic question. Review and requested
post-call feedback retain the full transcript. Explicitly selected prior
summaries, typed prompts and images remain independent sources.

Live compaction runs separately from saved meeting summaries. It sends older eligible transcript lines and
completed questions and drafts to the Compaction model, including in manual
question mode. The first batch starts at 60 eligible lines or four completed answers.
Later batches combine the previous summary with newly eligible text. A live
request can use the last successful summary when history falls outside the
recent window. It never waits for compaction. The summary stays in main until
the call ends. Review retains the original transcript and turns.

## 7. Transcription engine interface

```ts
interface LiveTranscriptionEngine {
  readonly id: string; // "command:hex", later "whisper-local", "cloud:<model>"
  readonly label: string;
  transcribe(
    chunk: LiveAudioChunk,
    signal: AbortSignal,
  ): Promise<string | null>;
}
```

Phase 1 ships the `command` engine: any CLI with `{audio}`, `{output}`,
`{language}` and `{source}` placeholders; stdout (or the `{output}` file) is the
text. Settings hold the command; `NESTOR_INTERVIEW_LOCAL_STT_COMMAND` remains a
development default when the setting is empty. If neither is set on macOS,
the app looks for Hex in Applications and passes the configured language.

With `transcription.streaming` enabled, the core opens a single speech worker
per active call. Its two speaker streams receive 16 kHz PCM packets and publish
partial and final captions. Silero detects speech and measures the configured
pause. Only finals enter storage and question handling. The worker flushes
before the call ends. Disabling streaming restores the saved command settings.

## 8. Hotkey registry

- Settings map each action (`answer_now`, `screenshot_and_answer`,
  `send_suggestion`, `dismiss_suggestion`, `toggle_pause`, `toggle_popup`, `toggle_layer`) to
  an Electron accelerator or `null`. Send and dismiss act on the newest
  suggestion (defaults `Alt+Shift+Enter` and `Alt+Shift+D`).
- `settings/hotkey-plan.ts` (pure) validates each accelerator and reports
  duplicates as conflicts before anything is registered.
- `session-hotkeys.ts` registers the plan when a session starts and
  unregisters exactly its own accelerators when it pauses-to-end, ends or the
  app quits; it never calls `unregisterAll`. Accelerators the OS refuses are
  reported as `in_use` conflicts in `status`, which Settings shows next to the
  binding.

## 9. Settings (all user-facing, one JSON row)

- `acknowledgedAt`: the one-time disclosure (audio transcribed on this device,
  text and screenshots sent to the chosen AI provider, sessions kept locally).
- `capture` stores enabled sources, optional microphone ID and call app, chunk seconds and language.
- `transcription.engine`: `{ kind: "command", command, timeoutMs }`.
- `answer`: provider, model, reasoning effort (default `low`), API mode and base
  URL overrides, the person's instructions and optional technical, vision,
  compaction and post-call summary models. Each unset model inherits Chat.
- `questions`: `mode` (`suggest` default, `automatic`, `manual`),
  `waitForPauseMs` (default 500, 200–30,000), `maxSuggestions` (default 3,
  1–10).
- `hotkeys`: action → accelerator.
- `popup`: show on session start, request content protection for Live Assistant and its popups (on by default, best effort), saved live bounds, grouping new pins in one window (on by default), and the option to keep pins after a call (off by default).

Live Assistant chooses its own model and effort. Main resolves the selected
provider’s key from the app vault or the matching environment key. Custom
providers can use the URL saved in AI settings or a custom environment URL.

## 10. Job Finder port

The main-process adapter in `jobs/job-context-port.ts` reads the existing Job
Finder store. The picker starts with applications and searches non-hidden
stages by company or role. A linked role provides a temporary brief in setup
and in both call windows. Model requests for preparation and public board
lookups run independently on demand. The Job Finder service supplies public
openings or labeled local results. At start, the selected posting and optional
base résumé are held in memory for live answers. The session saves its call
type and a job link containing the numeric id, company and title. History can
link or unlink a finished call. No action writes to Job Finder.

## 11. Deleted

- `packages/live-assistant/src/index.ts` (2,300 lines), its 1,250-line test,
  `packages/ai-providers/src/live-assistant.ts` (1,500) and its test.
- Cue cards, deterministic providers reporting `ready: true`, the test switch in
  the provider factory, the summary "provider", rehearsal, prep artifacts,
  overlay preferences, opacity/interaction modes, panic hide, the tray, the
  display-change pixel "verification", unused lifecycle states, and every
  unused export listed in the brief.
- `NESTOR_INTERVIEW_ADVANCED_SURFACES` (and its mismatched defaults), the
  `window.history` patch, the Job Finder tracker write-back route, the
  `CandidateProfile`/`SavedJob` embedding, `JobFinderInterviewFollowUpInput`.
- Browser speech captions, clipboard polling, caption-file polling, screenshots
  written to disk.
- The stale harnesses `capture-live-assistant*.mjs`,
  `test-live-assistant-*.mjs` and the provider-guard test; replaced by
  `scripts/live-assistant-e2e.mjs`.
- The `interview-helper` shim moves into the one-time legacy import.

## 12. Lint and structure rules (module-scoped)

ESLint, on every Live Assistant folder listed in §2:

- `max-lines` 400 (tests 300), `max-lines-per-function` 80, `complexity` 12,
  `max-depth` 3, `max-params` 3, `max-nested-callbacks` 3 (blank lines and
  comments do not count). A file is split when it has two jobs, never because
  of its length. Config: `eslint.live-assistant.mjs`; also run alone
  by `pnpm live-assistant:check`.
- Boundaries: the package imports no Electron, Node built-ins, Job Finder,
  browser or agent packages, and imports `@nestor/db` and
  `@nestor/ai-providers` as types only; main-process files import no Job Finder
  code; the renderer feature imports no other feature, and no other feature
  imports it; contracts import only `zod`, `../base` and `../ai-settings`.
  These use `@typescript-eslint/no-restricted-imports`, which adds to the
  repo's base import rules instead of replacing them.

`scripts/check-live-assistant-structure.mjs` (run by `pnpm structure:check`,
which CI already runs):

- files are kebab-case and live only in the declared folders of §2, one
  level deep; a folder shared between layers takes its name from one list of
  jobs (`transcription`, `answering`, `session`, `prep`, `meeting`, `popup`,
  `hotkeys`, `review`, `settings`), so the same job has the same folder name
  in the core, main and the renderer. In the core, answering is five folders:
  `language`, `pictures`, `prompt`, `answers` and `questions`;
- no default exports;
- no exported symbol without a reader in another file (dead exports);
- no files that import each other in a circle, types included. The few circles
  from before this check are listed in the script (`KNOWN_CYCLES`);
- contract exports follow the `Live*`/`LiveAssistant*` naming;
- no `interview-` file names and none of the retired locations reappear.

## 13. Test strategy

Behaviour-level only, few files:

- `packages/live-assistant`: one suite driving the module through its public
  surface with a real temp store, a fake engine and a fake streamed model
  (an automatic answer gets the whole utterance, latest-wins cancellation,
  pause discards in-flight audio, end and crash recovery), a question-flow
  suite (grouping by `me` line, silent chunk and pause; suggestion cap; send as
  is, edit then send, dismiss; manual mode and answer now; a `NO_ANSWER` turn
  stored as skipped) and the hotkey plan.
- `packages/db`: store round trip and tail order, crash recovery, settings,
  legacy import (once, leaving the file untouched).
- `packages/ai-providers`: answer streaming over a fake SSE fetch; the command
  engine with a tiny Node command.
- renderer: the event reducer.
- The built app: `apps/desktop/scripts/live-assistant-e2e.mjs` drives the real
  flow with an isolated profile (setup, start; suggest mode: a two-chunk
  question closed by silence and sent as is, one edited then sent, one closed
  by the pause alone and dismissed; automatic mode: a question answered and
  small talk left to the model; manual mode: answer now; typed ask, image ask,
  screenshot and answer, pause/resume, end, review, export, delete) and prints
  latencies.

## 14. Performance budgets

| Measure                                                                  | Budget                                                                                                 |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| Answer first token after the question line is stored                     | ≤ 2.5 s p50, ≤ 5 s p95 on the default route at `low`                                                   |
| Full short answer                                                        | ≤ 6 s p50                                                                                              |
| Per-segment main-process cost (insert + broadcast, excluding the engine) | ≤ 2 ms                                                                                                 |
| Engine latency, Hex on a 4 s chunk                                       | ≈ 0.3 s; backlog never above 2 per source                                                              |
| IPC per chunk                                                            | raw bytes only (≈ 128 KB per 4 s WAV)                                                                  |
| Memory over a 2-hour call                                                | flat: renderer keeps ≤ 200 lines and 50 turns; main keeps only the in-flight turn; heap growth ≤ 20 MB |
| Disk over a 2-hour call                                                  | ≤ 2 MB, no rewrites                                                                                    |

## 15. Roadmap

| Phase                            | Scope                                                                                                                                                                                                                                                                                               |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1 — foundation (this change)** | Structure, contracts, store with legacy import, pipelines, streaming answers with Live Assistant's own route, command STT engine, session-scoped configurable hotkeys, single popup with ask box and screenshot, page split by screen, macOS loopback, lint and structure rules, e2e harness, docs. |
| 2 — streaming STT                | Optional local English captions, speech detection, one-click model setup, retained Hex and command settings.                                                                                                                                                                                        |
| 3 — notes and Job Finder         | Notes pipeline (summary, questions, answers), Job Finder port, job picker at start, job/resume in the prompt, notes in review and export.                                                                                                                                                           |
| 4 — screen-share privacy         | Popup capture exclusion with per-platform verification behind `os-integration`, multi-monitor placement.                                                                                                                                                                                            |
| 5 — packaging                    | Engine download manager (optional), first-run permission walkthrough per OS, Windows loopback verification on target hosts.                                                                                                                                                                         |

## 16. Dependencies

No new third-party packages. `@nestor/db` now lists `zod` (already used across
the repo) to parse the legacy files, and `@nestor/ai-evals` lists
`@nestor/live-assistant` for the answer prompt. `node:sqlite`,
`AudioWorklet`, `getDisplayMedia` and the existing model transport cover
phase 1.

## 17. Where this departs from ADRs

The ADRs are unchanged; these are the owner's to confirm or supersede.

- ADR 0003: two overlays, rehearsal, cue cards, separate STT/cue/vision roles
  and `os-integration`-owned hotkeys are gone. Hotkeys and the popup live in
  desktop main because Electron's APIs are enough.
- ADR 0008: one live popup plus independently pinned references, a hide and restore shortcut, no tray, no
  `NESTOR_INTERVIEW_ADVANCED_SURFACES`.
- ADR 0020: Live Assistant now uses the shared model transport instead of its
  own.
- ADR 0047: the sidecar SQLite is replaced by the append-only store above,
  with a one-time import.
