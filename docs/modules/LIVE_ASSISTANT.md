# Live Assistant

A live call helper: it transcribes the person's microphone ("me") and the call's
audio ("them") on this computer, turns what the other side says into questions
the person can send (or answers them at once), streams a short reply, and keeps
each call for review. The design and roadmap are in
[the rebuild plan](../plans/live-assistant-rebuild.md). See the
[screen sharing privacy research](../plans/live-assistant-screen-sharing.md) for
platform limits, alternative approaches and the proposed meeting tests.

## Where it lives

- `packages/contracts/src/live-assistant/`: settings, session records, events, IPC channels and the bridge type.
- `packages/live-assistant/src/`: the behaviour (session, transcription queue, answering, hotkey plan, review). No Electron or Node I/O.
- `packages/ai-providers/src/live-assistant/`: the streamed answer model and the command transcription engine.
- `packages/db/src/live-assistant/`: the store in `live-assistant.sqlite` and the one-time import of the old workspace files.
- `apps/desktop/src/main/live-assistant/`: the host, IPC routes, popup window, session hotkeys, screen capture, media permissions, and the routes built from settings.
- `apps/desktop/src/renderer/src/features/live-assistant/`: one folder per screen (call, history, settings, popup) plus capture and the ask box.

## How it behaves

- In **Settings → Audio** or the Audio step before a call, choose the system microphone or a specific input device. Call audio defaults to all apps. On macOS 13 and later you can choose one running app, including its windows and tabs. An unavailable device or closed app reports an error. The selection stays in place.
- The main window uses `getUserMedia` for the microphone and `getDisplayMedia` with a loopback grant for all apps. The macOS helper in `packages/os-integration` uses ScreenCaptureKit to capture audio from just the selected app. The desktop build compiles the helper with Swift on macOS.
- With transcription set up, **Test microphone** and **Test call audio** each collect about four seconds from one source. The meter shows the input level. The transcript and recognition time appear only on the test screen. The time excludes recording. Starting a call stops the test. Agreeing to the first call records `acknowledgedAt` in settings.
- **Live English captions** are optional. Enabling them downloads about 134 MB once and verifies SHA-256 hashes. The worklets send 96 ms of mono PCM at a time. A background worker runs a local recognizer and an independent voice detector for each source. Drafts appear in both windows. Only final lines are saved and can trigger questions. Ending a call flushes the worker before starting a summary. Pausing discards incomplete speech.
- The recognizer is [NVIDIA FastConformer](https://huggingface.co/nvidia/stt_en_fastconformer_hybrid_large_streaming_multi) under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), using [sherpa-onnx’s 80 ms quantized CTC conversion](https://huggingface.co/csukuangfj/sherpa-onnx-nemo-streaming-fast-conformer-ctc-en-80ms-int8) and [Silero VAD](https://github.com/snakers4/silero-vad/tree/v5.1.2) (MIT). Voice detection helps reject hum and silence. Other apps playing speech can still be transcribed.
- In command mode, an AudioWorklet per source measures quiet time continuously. After a pause (`questions.waitForPauseMs`, 850 ms for new profiles), the last clip closes the question. Longer speech produces separate transcript lines up to `capture.chunkSeconds` (4 seconds by default). A short hesitation, an overlapping microphone line or a slow transcription cannot split that question. Existing saved pause lengths stay in effect.
- Command transcription processes 16 kHz mono WAV clips one at a time across both sources, oldest first. During the call each source keeps up to two waiting clips. Ending the session from either window sends any remaining speech and finishes queued transcription before saving History and starting the summary. These last clips cannot trigger automatic answers. The app tries the command in Settings, then `NESTOR_INTERVIEW_LOCAL_STT_COMMAND`, then a standard Hex installation on macOS. Hex needs a local model. Detection checks for the app, and errors from the engine appear during the call.
- You can change the saved answer mode from setup, the live call, the popup, Quick settings or Settings. Changing mode clears pending suggestions and keeps the transcript.
- `questions.mode` decides what happens to a finished utterance. `suggest` (default) shows it as a suggestion in the call view and popup, newest first and large, at most `questions.maxSuggestions` (default 3); the person sends it as is, edits then sends, or dismisses it. `automatic` answers it at once; the model may reply that no answer is needed, which is stored as a `skipped` turn and shown as one line. `manual` leaves it alone.
- Suggestions are transient. A sent one becomes a turn that records what was heard and whether it was sent as is or edited; review and export show both.
- Answer now uses what they are still saying, else the newest suggestion, else the last utterance. Screenshot-and-answer and typed questions (with pasted or attached images) start a turn too. The newest question wins: the turn in flight is cancelled and keeps its partial text.
- In **Settings → AI model**, Chat covers preparation and general questions. Technical covers text and speech in technical and mixed interviews. Screenshots covers any turn with an image. Summaries covers meeting notes. Each task uses Chat until you turn off **Use chat model**. Select a provider preset or enter a model ID and API mode. The app reuses provider keys and can reuse the configured custom provider URL.
- **Test connection** sends a short prompt to the saved model. **Test image support** asks the screenshot model to read a generated color chart. Tests show response time, use no call content and may incur provider charges.
- Hotkeys (answer now, screenshot and answer, send and dismiss the newest suggestion, pause, live popup, hide or restore Live Assistant) are configurable and registered only during a call. Invalid or duplicate bindings, and ones the system refuses, are shown in Settings.
- The live popup shows a scrolling chat of the latest 50 turns. Scroll up to read earlier answers and use **Latest** to resume following replies. The waveform opens recent speech. Pin answers from the main window. The brief, company overview, prep answers and role results can also be pinned from the popup. Drag a header to move a window or an edge to resize it. Only the live popup remembers its position and size. The popup shortcut (Alt+Shift+H) controls that window independently of pins. Quick settings or Alt+Shift+V hides the popups together and minimizes the Live Assistant workspace. Restoring brings back only the windows hidden this way. Hiding leaves transcription running if it was active.
- Click a popup to highlight it and dim the others. Escape in a popup restores all windows to full opacity. The bottom toolbar button dims all popups or restores them. Hover over the sliders to preview quick settings or click to keep them open.
- The camera and screenshot shortcut (Alt+Shift+S by default) temporarily hide the assistant workspace and popups, capture the display under the pointer and send it to the selected screenshot model. Missing display IDs and visible assistant windows abort the send. Window visibility is checked before and after capture. This is separate from screen sharing protection.
- **End call** asks for confirmation and lets you keep or close pinned windows for this session. Ending the session stops transcription and saves the call in History without ending the meeting in another app.
- Pins close when a call ends by default. Enable **Keep pins after the call** under **Settings → Popup** to keep them until individually closed or the main window closes. Pins exist only in memory. Always-on-top applies to all popups. The screen sharing protection request applies to all popups and to the main window while it displays Live Assistant. It defaults on for new settings. Existing choices are retained. macOS ScreenCaptureKit can capture protected windows. Share only the intended work window and check the preview.
- Switching to Job Finder during active transcription offers to pause before leaving. Return to Live Assistant to resume. Job links and meeting notes remain in Live Assistant.
- **Interviews** reads open interview rounds and applications in Interview from Job Finder. The calendar uses local dates. Undated jobs appear under **Awaiting date**. Search the sidebar by company, role or round. Choose a job to prepare, review its **Past calls** or start a call. Edit the schedule in Job Finder.
- Link a Job Finder posting at setup or in History. Start with recent applications or search by company or role. Each call has its own type, including introduction, technical and combined rounds. History and exports keep that choice and the job id, company and role. Changing a link later does not rewrite past answers or notes.
- Selecting a job loads local details, including its submission date when recorded. **Summarize job & company** and the job question box send the posting, call context, type, submission date and any displayed comparison results to the configured answer model on request. Preparation requires no capture. Preparation questions and answers are saved locally per job across calls. Follow-up questions include the last six exchanges for that job. **Clear chat** removes its prep conversation without changing meeting notes, pins or transcripts. The generated brief and comparison results stay in memory until the call ends or the job changes.
- **Company** shows the saved employer details. **Summarize company** uses the posting and any comparison results for a separate overview and an interview question. It excludes the call transcript, agenda and résumé. It does not search the web.
- **Other roles** checks a linked Greenhouse, Lever or Ashby public board on request. It reads one public response without browser credentials. Unsupported or unavailable boards fall back to jobs saved under the same company name. Location filtering runs locally. The brief shows up to 12 results and flags partial lists. Pay comes from listings and does not establish what employees earn.
- At call start, Live Assistant reads the linked posting again and optionally includes the base résumé for live answers. The call type guides those answers. Prep requests never use the résumé option.
- Turn on **Summarize after each call** to open History and generate notes when you end a nonempty call. It starts off. History also offers manual generation, retry and regeneration. The selected AI provider receives transcript text, private questions, notes, call context and job label. Model answers are excluded. Summary errors preserve the previous result. Both exports include the summary and job link.
- Review lists past calls with their answers, notes and transcript, and offers Markdown or JSON export and delete. A call cut off by a quit or crash is kept as `interrupted`.

## Hard rules

- Capture, screenshots and live answers require a started call. Meeting summaries run after a call by explicit request or when enabled.
- Raw audio and image bytes are never stored; turns keep attachment metadata only.
- Live Assistant never writes to Job Finder.
- Module lint and structure rules (`eslint.live-assistant.mjs`, `scripts/check-live-assistant-structure.mjs`) keep files small, boundaries one-way and exports used. Run them with `pnpm live-assistant:check`.

## Testing

- Unit tests: `packages/live-assistant`, `packages/db` (store), `packages/ai-providers` (answer model, command engine) and the renderer event reducer.
- Built app on macOS: `pnpm --filter @nestor/desktop test:live-assistant-e2e` (or `:built`). It plays a short clip to check call-audio loopback, then drives a call with generated speech through suggest (send as is, edit then send, dismiss), automatic and manual modes. It tests the popup mode switch and uses the synthetic call window for the screenshot question. Use `--isolated-audio` to substitute a generated media stream when other apps are playing. Run either part separately with `--loopback-only` or `--flow-only`. It needs Hex (or `--stt "<command>"`) and an AI key.

Platform coverage: macOS verified end to end; Windows loopback and capture protection still need a target host.
