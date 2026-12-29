#!/usr/bin/env node
/**
 * Drives the built app through Live Assistant on macOS and prints what it saw.
 *
 * 1. Call sound probe: a short call that hears one spoken question. It is a
 *    virtual stream unless --real-call-sound plays it through the speakers and
 *    captures this computer's sound.
 * 2. Main flow. The microphone and call audio are virtual streams in the
 *    workspace, so nothing on this machine interferes. Speech is made with
 *    macOS `say` and played into those streams, so it takes the app's real
 *    path: capture, 96 ms PCM packets, local Parakeet captions. The
 *    screenshot question gets the stand-in screen.
 *    - suggest mode (the default): a question said in two parts becomes one
 *      suggestion, sent as is; another is edited then sent; a third closes on
 *      their pause and is dismissed;
 *    - automatic mode: a question is answered as soon as they stop, and small
 *      talk is left to the model, which may say no answer is needed;
 *    - manual mode: Answer now on what they are still saying;
 *    - both voices at once, three times, each keeping its own words;
 *    - a typed question, an image question, screenshot-and-answer,
 *      pause/resume, end, review, export and delete.
 *
 * Needs `pnpm build` and, without --stub-model, an AI key the app can read (`.env.local` or the
 * vault). Each launch uses a throwaway NESTOR_USER_DATA_DIR. The Parakeet
 * model (542 MB) is downloaded once into --speech-cache (default
 * ~/.cache/nestor/e2e-speech) and shared by those profiles.
 *
 *   node ./scripts/live-assistant-e2e.mjs [--effort low|medium|high]
 *     [--speech-cache <folder>] [--real-call-sound] [--loopback-only | --flow-only]
 *     [--stub-model]
 *
 * The real microphone and screen are always blocked (agent-qa/block-capture.cjs).
 *
 * --stub-model answers from a small local server instead of a provider, so no
 * key is used and nothing leaves this computer. It checks the app, not answers.
 */
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const desktopDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const { _electron: electron } = createRequire(
  path.join(desktopDir, "package.json"),
)("playwright");
const flag = (name) => {
  const at = process.argv.indexOf(name);
  return at > 0 ? process.argv[at + 1] : undefined;
};
const speechCache =
  flag("--speech-cache") ??
  path.join(os.homedir(), ".cache", "nestor", "e2e-speech");
const effort = flag("--effort");
const realCallSound = process.argv.includes("--real-call-sound");
const work = await mkdtemp(path.join(os.tmpdir(), "nestor-la-e2e-"));
const meetingLog = path.join(work, "meeting-captures.log");
const captures = () => readFile(meetingLog, "utf8");
const report = { steps: {}, latencies: [], consoleErrors: [] };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const step = (name, value) => {
  report.steps[name] = value;
  console.error(`✓ ${name}`);
};

async function speak(name, text) {
  const file = path.join(work, `${name}.wav`);
  execFileSync("say", ["-o", file, "--data-format=LEI16@16000", text]);
  return { file, base64: (await readFile(file)).toString("base64") };
}
const play = (file) =>
  new Promise((resolve) => execFile("afplay", ["-v", "0.15", file], resolve));

/** Answers every question with the same words, in the providers' stream format. */
async function stubModel() {
  const server = createServer((request, response) => {
    request.resume().on("end", () => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      const send = (delta, finish_reason = null) =>
        response.write(
          `data: ${JSON.stringify({ id: "stub", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason }] })}\n\n`,
        );
      send({ role: "assistant", content: "A stub answer. " });
      send({ content: "196" });
      send({}, "stop");
      response.end("data: [DONE]\n\n");
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  server.unref();
  return `http://127.0.0.1:${server.address().port}/v1`;
}
const stubUrl = process.argv.includes("--stub-model")
  ? await stubModel()
  : null;

/** A running call would ask before quitting, so it ends first. */
async function closeApp({ app, la, state }) {
  await state()
    .then(({ session }) =>
      session
        ? la(
            (sessionId) =>
              window.nestor.liveAssistant.endSession({
                sessionId,
                closePins: true,
              }),
            session.id,
          )
        : undefined,
    )
    .catch(() => undefined);
  await app.close().catch(() => undefined);
}

async function until(label, read, ok, timeoutMs = 60_000) {
  const started = Date.now();
  for (;;) {
    const value = await read();
    if (ok(value)) return value;
    if (Date.now() - started > timeoutMs)
      throw new Error(`Timed out waiting for ${label}.`);
    await sleep(200);
  }
}

/** Launches the built app on a fresh profile and opens Live Assistant. */
async function open(name) {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const profile = path.join(work, name);
  // Share one verified model download across throwaway profiles.
  await mkdir(speechCache, { recursive: true });
  await mkdir(profile, { recursive: true });
  if (name !== "first-use")
    await symlink(speechCache, path.join(profile, "speech"), "dir");
  await writeFile(meetingLog, "");
  const app = await electron.launch({
    args: [
      "--use-mock-keychain",
      "-r",
      "./scripts/agent-qa/block-capture.cjs",
      ".",
    ],
    cwd: desktopDir,
    env: {
      ...env,
      NESTOR_USER_DATA_DIR: profile,
      NESTOR_TEST_MEETING_LOG: name === "main" ? meetingLog : "",
      NESTOR_TEST_REAL_CAPTURE: realCallSound ? "call-sound" : "",
    },
  });
  const win = await app.firstWindow();
  win.on("console", (message) => {
    if (message.type() === "error")
      report.consoleErrors.push(message.text().slice(0, 600));
  });
  await win.waitForLoadState("domcontentloaded");
  const la = (fn, arg) => win.evaluate(fn, arg);
  // A fresh profile is sent to Job Finder's setup once it loads; go after that.
  const newCall = win.getByRole("button", { name: "New call" }).first();
  await until(
    "Live Assistant page",
    async () => {
      await la(() => (window.location.hash = "#/live-assistant"));
      return newCall.waitFor({ timeout: 2_000 }).then(
        () => true,
        () => false,
      );
    },
    Boolean,
  );
  await la(() => {
    window.__captionLog = [];
    window.nestor.liveAssistant.onEvent((event) => {
      if (event.type === "caption" && event.text)
        window.__captionLog.push({ speaker: event.speaker, text: event.text });
      if (event.type === "sound")
        for (const speaker of ["me", "them"]) {
          const { problem } = event.sound[speaker];
          if (problem?.state === "unread")
            window.__captionLog.push({ speaker, error: problem.message });
        }
    });
  });
  if (stubUrl)
    await la(async (baseUrl) => {
      const { ai, liveAssistant } = window.nestor;
      await ai.saveApiKey({ providerId: "custom", apiKey: "stub-key" });
      await liveAssistant.updateSettings({
        answer: {
          ...{ providerId: "custom", model: "stub", baseUrl },
          apiMode: "chat_completions",
        },
      });
    }, stubUrl);
  if (name !== "first-use") {
    const started = Date.now();
    await la(() => window.nestor.liveAssistant.installSpeechModel());
    step(`speech model (${name})`, { readyMs: Date.now() - started });
  }
  return {
    app,
    win,
    la,
    state: () => la(() => window.nestor.liveAssistant.getState()),
  };
}

async function loopbackProbe() {
  const clip = await speak(
    "probe",
    "Testing call audio. What would you change about this design?",
  );
  const page = await open("probe");
  const { win, la, state } = page;
  try {
    const isolated = !realCallSound;
    if (isolated)
      await la(async (base64) => {
        const context = new AudioContext();
        const output = context.createMediaStreamDestination();
        const bytes = Uint8Array.from(atob(base64), (char) =>
          char.charCodeAt(0),
        );
        const clip = await context.decodeAudioData(bytes.buffer);
        navigator.mediaDevices.getDisplayMedia = async () => output.stream;
        window.playQuestion = async () => {
          await context.resume();
          const source = context.createBufferSource();
          source.buffer = clip;
          source.connect(output);
          await new Promise((resolve) => {
            source.onended = resolve;
            source.start();
          });
        };
      }, clip.base64);
    await la(() =>
      window.nestor.liveAssistant.updateSettings({
        acknowledgedAt: new Date().toISOString(),
        capture: { microphone: false, systemAudio: true },
        questions: { mode: "suggest" },
      }),
    );
    await la(() =>
      window.nestor.liveAssistant.startSession({
        title: "Loopback probe",
        context: "",
      }),
    );
    await sleep(isolated ? 1_000 : 4_800);
    if (
      !isolated &&
      (await la(() =>
        window.__captionLog.some((item) => item.speaker === "them"),
      ))
    ) {
      throw new Error(
        "System audio was already active before the test clip. Run without --real-call-sound to test capture without other apps.",
      );
    }
    if (isolated) await la(() => window.playQuestion());
    else await play(clip.file);
    const playedAt = Date.now();
    const result = await until(
      "a spoken suggestion",
      state,
      (s) => s.suggestions.some((item) => /design/iu.test(item.text)),
      10_000,
    ).catch(() => null);
    const suggestionMs = Date.now() - playedAt;
    const captions = await la(() =>
      window.__captionLog.filter((item) => item.speaker === "them"),
    );
    const { lines } = await state();
    if (!result) {
      report.loopbackError = {
        alerts: await win.getByRole("alert").allInnerTexts(),
        captions,
        count: lines.length,
        matched: lines.some((line) => /design/iu.test(line.text)),
        suggestions: (await state()).suggestions.length,
      };
      throw new Error("The test speech did not produce a suggestion.");
    }
    step(isolated ? "isolated audio probe" : "loopback probe", {
      suggestionMs,
      engine: result.status.transcription.label,
      engineMs: lines.map((line) => line.engineMs),
      captionDrafts: captions.filter((item) => item.text).length,
      errors: [
        ...new Set(captions.filter((item) => item.error).map((i) => i.error)),
      ],
      heardTestQuestion: true,
      captureProblems: await win.getByRole("alert").allInnerTexts(),
    });
    await la(async () => {
      const api = window.nestor.liveAssistant;
      await api.endSession({
        sessionId: (await api.getState()).session.id,
        closePins: true,
      });
    });
  } finally {
    await closeApp(page);
  }
}

const SAYS = {
  aside: "Sure, give me one second.",
  considering:
    "Let me take a moment to consider all the details of that question. I want to make sure that I understand what you are asking before I give you my answer.",
  outage1: "Can you tell me about a time",
  outage2: "you handled a production outage?",
  explain: "Can you explain",
  hesitant: "So, could you explain",
  subject: "what the main trade-offs are?",
  dns: "how a network handles a missing record?",
  limiter: "How would you design a rate limiter?",
  deadlock: "What is a deadlock?",
  screen: "What number do you see on the shared screen?",
  slides: "Can you explain the diagram on the shared screen?",
  thread: "What is the difference between a process and a thread?",
  cache: "How would you design a cache?",
  index: "Can you explain what a database index does?",
  weather: "Great. By the way, the weather here is lovely today.",
  why: "Why do you want to work here?",
};

/**
 * Replaces the microphone and call audio with virtual streams in the workspace
 * and returns a player for the synthetic speech. Capture stops its tracks on
 * pause, so every request gets fresh clones.
 */
async function virtualAudio(la, clips) {
  await la(async (clips) => {
    const context = new AudioContext();
    const outputs = {
      me: context.createMediaStreamDestination(),
      them: context.createMediaStreamDestination(),
    };
    const clone = (speaker) =>
      new MediaStream(
        outputs[speaker].stream.getAudioTracks().map((track) => track.clone()),
      );
    navigator.mediaDevices.getUserMedia = async () => clone("me");
    navigator.mediaDevices.getDisplayMedia = async () => clone("them");
    const buffers = {};
    for (const [name, base64] of Object.entries(clips))
      buffers[name] = await context.decodeAudioData(
        Uint8Array.from(atob(base64), (char) => char.charCodeAt(0)).buffer,
      );
    window.__say = async (speaker, name) => {
      await context.resume();
      const source = context.createBufferSource();
      source.buffer = buffers[name];
      source.connect(outputs[speaker]);
      await new Promise((resolve) => {
        source.onended = resolve;
        source.start();
      });
    };
  }, clips);
}

/** The flow's audio, its bridge helpers and the waits it reports latencies from. */
async function callKit({ win, la, state }) {
  const audio = {};
  for (const [name, text] of Object.entries(SAYS))
    audio[name] = (await speak(name, text)).base64;
  await virtualAudio(la, audio);
  /**
   * Plays one clip into the speaker's stream and resolves when it ends.
   * `null` plays nothing: they went quiet, and the model's endpoint follows.
   */
  const send = (speaker, name) =>
    name
      ? la(({ speaker, name }) => window.__say(speaker, name), {
          speaker,
          name,
        })
      : Promise.resolve();
  const answered = async (label, match, sentAt, ok = ["done"]) => {
    const found = (s) =>
      s.turns.find((turn) => match(turn) && turn.status !== "streaming");
    const turn = found(await until(label, state, found, 90_000));
    report.latencies.push({
      label,
      status: turn.status,
      firstTokenMs: turn.firstTokenMs,
      totalMs: turn.totalMs,
      wallMs: Date.now() - sentAt,
    });
    if (!ok.includes(turn.status))
      throw new Error(`${label}: ${turn.status} ${turn.error ?? ""}`);
    return turn;
  };
  /**
   * Runs `act`, then waits for a suggestion heard after `spokeAt` and reports
   * how long after `act` (the end of their speech) it showed.
   */
  const suggested = async (label, spokeAt, act) => {
    await act();
    const since = Date.now();
    const fresh = (s) =>
      s.suggestions.find((item) => Date.parse(item.heardAt) >= spokeAt);
    const suggestion = fresh(await until(label, state, fresh, 60_000));
    report.latencies.push({
      label,
      suggestionMs: Date.now() - since,
      text: suggestion.text,
    });
    return suggestion;
  };
  const list = win.getByRole("list", { name: "Questions waiting" });
  return { send, answered, suggested, list };
}

async function suggestMode({ state }, { send, answered, suggested, list }) {
  // Send as is: one question said in two parts, closed by their pause.
  let spokeAt = Date.now();
  await send("me", "aside");
  await send("them", "outage1");
  await send("them", "outage2");
  await until("their lines", state, (s) =>
    s.lines.some(
      (line) => line.speaker === "them" && /outage/iu.test(line.text),
    ),
  );
  for (const line of (await state()).lines)
    report.latencies.push({
      label: `transcribe:${line.speaker}`,
      engineMs: line.engineMs,
      text: line.text,
    });
  const whole = await suggested("suggest:silence", spokeAt, () =>
    send("them", null),
  );
  assert.match(whole.text, /tell me.*outage/iu);
  const beforeReply = (await state()).lines.length;
  await send("me", "considering");
  const afterReply = await until(
    "spoken reply",
    state,
    (s) =>
      s.lines
        .slice(beforeReply)
        .filter((line) => line.speaker === "me")
        .map((line) => line.text)
        .join(" ")
        .trim()
        .split(/\s+/u).length >= 20,
  );
  assert.ok(
    afterReply.suggestions.some((item) => item.id === whole.id && !item.passed),
  );
  assert.ok(
    await list.isVisible(),
    "The newest question disappeared during speech",
  );
  step("suggest: still available after speaking", true);
  let since = Date.now();
  await list
    .getByRole("button", { name: "Answer this question" })
    .first()
    .click();
  const asIs = await answered(
    "suggest:send as is",
    (turn) => turn.trigger === "suggestion" && turn.sentAs === "as_is",
    since,
  );
  step("suggest: send as is", {
    suggestion: whole.text,
    question: asIs.question,
    sentAs: asIs.sentAs,
    answer: asIs.answer.slice(0, 120),
  });

  // Edit then send.
  spokeAt = Date.now();
  await send("them", "limiter");
  await until("limiter line", state, (s) =>
    s.lines.some((line) => /rate/iu.test(line.text)),
  );
  const heard = await suggested("suggest:silence", spokeAt, () =>
    send("them", null),
  );
  const edited = "How would you design a rate limiter for a public API?";
  await list.getByRole("button", { name: "Edit question" }).first().click();
  await list.getByRole("textbox", { name: "Edit question" }).fill(edited);
  since = Date.now();
  await list.getByRole("button", { name: "Answer", exact: true }).click();
  const turn = await answered(
    "suggest:edited",
    (item) => item.sentAs === "edited",
    since,
  );
  step("suggest: edit then send", {
    heard: turn.heard,
    question: turn.question,
    matches: turn.heard === heard.text && turn.question === edited,
  });

  // Dismiss. The pause after their words alone closes what they said.
  spokeAt = Date.now();
  const other = await suggested("suggest:pause", spokeAt, () =>
    send("them", "deadlock"),
  );
  const turnsBefore = (await state()).turns.length;
  await list.getByRole("button", { name: "Dismiss question" }).first().click();
  const after = await until(
    "dismiss",
    state,
    (s) => !s.suggestions.some((item) => item.id === other.id),
  );
  step("suggest: dismiss", {
    text: other.text,
    gone: true,
    noTurn: after.turns.length === turnsBefore,
  });
}

/** The camera stages a picture. Only the explicit action pairs it with the spoken question. */
async function pictureSuggestion(
  { win, state },
  { send, suggested, answered },
  popup,
) {
  await win.getByRole("button", { name: "Quick settings" }).click();
  const pictures = win.getByRole("switch", {
    name: "Automatic screenshots",
    exact: true,
  });
  if (await pictures.isChecked()) await pictures.click();
  await until(
    "automatic pictures off",
    state,
    (s) => !s.settings.questions.screenQuestions,
  );
  await win.getByRole("heading", { name: "Meeting window" }).waitFor();
  await win.getByRole("button", { name: "Choose a window" }).click();
  await win.getByRole("button", { name: /Shared slides/ }).click();
  await until(
    "selected without pictures",
    state,
    (s) => s.meeting && !s.settings.questions.screenQuestions,
  );
  // Escape belongs to the window list until the renderer shows the selection.
  await win.getByRole("button", { name: "Choose another" }).waitFor();
  await win.keyboard.press("Escape");
  await win
    .getByRole("dialog", { name: "Quick settings" })
    .waitFor({ state: "hidden" });
  const before = (await state()).turns.length;
  const heard = await suggested("suggest:screen", Date.now(), () =>
    send("them", "screen"),
  );
  assert.match(heard.text, /shared screen/iu);
  assert.ok(!heard.picture);
  await popup
    .getByRole("button", { name: "Add a screenshot to the chat box" })
    .click();
  const together = popup.getByRole("button", { name: "Answer with picture" });
  await together.waitFor();
  // A short popup puts the thumbnail and its source inside the count button.
  const summary = popup.getByRole("button", { name: "1 picture", exact: true });
  const compact = await summary.isVisible();
  if (compact) await summary.click();
  const source = popup
    .getByRole("list", { name: "Attached" })
    .getByText("Stand-in.jpg", { exact: true });
  await source.waitFor({ timeout: 5000 });
  assert.ok(
    await source.evaluate((label) => label.scrollWidth <= label.clientWidth),
    "The screenshot source was cut off in the popup",
  );
  if (compact) await popup.keyboard.press("Escape");
  assert.equal((await state()).turns.length, before);
  const draft = popup.getByLabel("Question", { exact: true });
  await draft.fill("My own question");
  await together.waitFor({ state: "hidden" });
  await draft.fill("");
  const since = Date.now();
  await together.click();
  const turn = await answered(
    "suggest:picture",
    (t) => t.trigger === "suggestion" && t.heard === heard.text,
    since,
  );
  assert.equal(turn.attachments.length, 1);
  assert.equal(turn.sentAs, "as_is");
  const after = await state();
  assert.equal(after.turns.length, before + 1);
  assert.ok(!after.suggestions.some((item) => item.id === heard.id));
  assert.equal(after.settings.questions.screenQuestions, false);
  await popup
    .getByRole("button", { name: "1 picture", exact: true })
    .waitFor({ state: "hidden" });
  step("suggest: one manual picture with automatic pictures off", true);
}

/** The popup changes the same two settings as the call, independently. */
async function spokenOnly({ state }, { send, answered }, popup) {
  await popup.getByRole("button", { name: "Answer mode: Ask first" }).click();
  const menu = popup.getByRole("dialog", { name: "Answer mode" });
  await menu.getByRole("button", { name: "Automatic", exact: true }).click();
  const pictures = menu.getByRole("switch", { name: "Automatic screenshots" });
  await until(
    "automatic, still without screenshots",
    state,
    (s) =>
      s.settings.questions.mode === "automatic" &&
      !s.settings.questions.screenQuestions,
  );
  assert.equal(await pictures.isChecked(), false);
  assert.equal(
    await captures(),
    "",
    "Selecting a window took a picture after opt-out",
  );
  await pictures.click();
  await until("connected test picture", captures, (log) =>
    log.includes("capture"),
  );
  await until(
    "window checked",
    state,
    (s) => s.meeting && !s.meeting.checking && !s.meeting.blocked,
  );
  await pictures.click();
  await until(
    "spoken answers only",
    state,
    (s) => !s.settings.questions.screenQuestions,
  );
  await popup.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden" });
  const before = await captures();
  await send("them", "slides");
  const turn = await answered(
    "automatic:spoken only",
    (t) => t.trigger === "detected_question" && /diagram/iu.test(t.question),
    Date.now(),
  );
  assert.equal(turn.attachments.length, 0);
  assert.ok(!turn.missingPicture);
  assert.equal(
    await captures(),
    before,
    "Disabling pictures or hearing a screen question took a screenshot",
  );
  step("automatic: spoken screen question without capture", true);
}

/** A pause after the introduction to a story is not a second question. */
async function pausedQuestion({ state, win }, { send, answered }, popup) {
  const previous = new Set((await state()).turns.map((turn) => turn.id));
  await send("them", "outage1");
  await sleep(3600);
  const paused = await state();
  assert.ok(
    !paused.turns.some((turn) => !previous.has(turn.id)) &&
      !paused.coming.length,
    "Automatic started answering an unfinished request for a story",
  );
  for (const page of [win, popup]) {
    const live = page.locator("[data-live-question]");
    assert.match(await live.getByLabel("Live caption").innerText(), /time/iu);
    assert.equal(await live.locator("[data-wait=continuation]").count(), 1);
  }
  await send("them", "outage2");
  const whole = await answered(
    "automatic:paused question",
    (turn) => !previous.has(turn.id) && /outage/iu.test(turn.question),
    Date.now(),
  );
  assert.match(whole.question, /tell me.*time.*outage/iu);
  assert.equal((await state()).turns.length, previous.size + 1);
  step("automatic: one answer after a long mid-question pause", true);

  await send("them", "explain");
  await sleep(3500);
  const waiting = await state();
  assert.equal(waiting.turns.length, previous.size + 1);
  assert.equal(waiting.coming.length, 0);
  await send("them", "dns");
  const explained = await answered(
    "automatic:missing object",
    (turn) => /missing record/iu.test(turn.question),
    Date.now(),
  );
  assert.match(explained.question, /explain.*missing record/iu);
  assert.equal((await state()).turns.length, previous.size + 2);
  step("automatic: wait for the subject of an explanation", true);

  await send("them", "hesitant");
  await sleep(3200);
  const during = await state();
  assert.equal(during.turns.length, previous.size + 2);
  assert.equal(during.coming.length, 0);
  await send("them", "subject");
  const complete = await answered(
    "automatic: hesitant request",
    (turn) => /trade[- ]?offs/iu.test(turn.question),
    Date.now(),
  );
  assert.match(complete.question, /explain.*trade[- ]?offs/iu);
  assert.equal((await state()).turns.length, previous.size + 3);
  step("automatic: one answer after a conversational lead-in", true);
}

async function automaticMode({ state, win }, { send, answered }, popup) {
  const caption = popup.getByLabel("Live caption");
  const live = popup.locator("[data-live-question]");
  await Promise.all([
    send("them", "thread"),
    live
      .getByLabel("Live caption")
      .filter({ hasText: /difference/iu })
      .waitFor({ timeout: 6000 }),
  ]);
  await until("thread line", state, (s) =>
    s.lines.some((line) => /thread/iu.test(line.text)),
  );
  const since = Date.now();
  // A fast local reply can already exist while the speaker continues.
  // Keep the previous answer on screen and explain the hold in both windows.
  if (stubUrl) {
    const held = live.locator('[data-wait="speech"]');
    const previous = popup.getByRole("article").last();
    const before = await previous.getAttribute("data-turn-id");
    await Promise.all([
      send("them", "considering"),
      (async () => {
        await sleep(4900);
        assert.equal(
          await previous.getAttribute("data-turn-id"),
          before,
          "A draft replaced the previous answer during continued speech",
        );
      })(),
      (async () => {
        await Promise.all([
          held.waitFor({ timeout: 4500 }),
          win.locator('[data-wait="speech"]').waitFor({ timeout: 4500 }),
          caption
            .filter({ hasText: /thread.*moment/iu })
            .waitFor({ timeout: 4500 }),
        ]);
        const words = await caption.boundingBox();
        const status = await held.boundingBox();
        assert.ok(
          words && status && status.y >= words.y + words.height - 1,
          "The live question overlapped its status",
        );
        assert.match(await held.innerText(), /Still talking/iu);
        assert.equal(await previous.getAttribute("data-turn-id"), before);
        assert.equal(await popup.locator('[data-wait="ai"]').count(), 0);
      })(),
    ]);
    await held.waitFor({ state: "hidden", timeout: 5000 });
    step(
      "automatic: live words and a held answer during continued speech",
      true,
    );
  }
  const auto = await answered(
    "automatic:question",
    (turn) =>
      turn.trigger === "detected_question" && /thread/iu.test(turn.question),
    since,
  );
  step("automatic: question", {
    question: auto.question,
    answer: auto.answer.slice(0, 120),
  });

  await send("them", "weather");
  await until("weather line", state, (s) =>
    s.lines.some((line) => /weather/iu.test(line.text)),
  );
  await send("them", null);
  // Longer than the check beside an unclear question may take.
  await sleep(6_000);
  const after = await state();
  assert.ok(
    !after.turns.some((turn) => /weather/iu.test(turn.question)) &&
      after.suggestions.length === 0,
    "Small talk was taken for a question",
  );
  step("automatic: small talk", { answered: false });
}

/** Both questions arrive late. Only the second is still current. */
async function delayedQuestions({ app, la, state }, { send, answered }) {
  const before = await state();
  const worker = () =>
    app.evaluate(
      ({ app }) =>
        app.getAppMetrics().find((item) => item.name === "Live captions")?.pid,
    );
  const pid = await worker();
  assert.ok(pid, "Missing caption worker in the disposable app");
  process.kill(pid, "SIGSTOP");
  try {
    await send("them", "cache");
    await sleep(2200);
    await send("them", "index");
    await sleep(11_500);
  } finally {
    if ((await worker()) === pid) process.kill(pid, "SIGCONT");
  }
  const fresh = (turn) => !before.turns.some((old) => old.id === turn.id);
  const turn = await answered("automatic:catch up", fresh, Date.now());
  assert.match(turn.question, /database index/iu);
  assert.doesNotMatch(turn.question, /cache/iu);
  const after = await state();
  const lines = after.lines.slice(before.lines.length);
  assert.equal(lines.length, 2);
  assert.match(lines[0].text, /cache/iu);
  assert.match(lines[1].text, /database index/iu);
  assert.ok(lines.every((line) => line.engineMs > 10_000));
  assert.equal(after.turns.filter(fresh).length, 1);
  const older = after.suggestions.find((one) => /cache/iu.test(one.text));
  assert.ok(
    older?.late && older.passed,
    "Older question should remain available in history",
  );
  await la((id) => window.nestor.liveAssistant.dismissSuggestion(id), older.id);
  step("automatic: only the latest delayed question was answered", {
    delays: lines.map((line) => line.engineMs),
    answer: turn.question,
  });
}

async function manualMode({ la, win, state }, { send, answered }) {
  await la(() =>
    window.nestor.liveAssistant.updateSettings({
      questions: { mode: "manual" },
    }),
  );
  const before = (await state()).turns.length;
  await send("them", "why");
  await until("why line", state, (s) =>
    s.lines.some((line) => /work here/iu.test(line.text)),
  );
  const quiet =
    (await state()).suggestions.length === 0 &&
    (await state()).turns.length === before;
  const since = Date.now();
  await win.getByRole("button", { name: "Answer now", exact: true }).click();
  const now = await answered(
    "manual:answer now",
    (turn) => turn.trigger === "answer_now",
    since,
  );
  step("manual: answer now", {
    nothingUntilAsked: quiet,
    question: now.question,
    answer: now.answer.slice(0, 120),
  });
}

/** Both voices share one speech model, so neither may lose words to the other. */
async function bothAtOnce({ state }, { send }) {
  const heard = (s, speaker, words) =>
    s.lines.filter((line) => line.speaker === speaker && words.test(line.text))
      .length;
  const before = heard(await state(), "them", /weather/iu);
  for (const round of [1, 2, 3]) {
    await Promise.all([send("them", "weather"), send("me", "thread")]);
    await until(
      `both voices, round ${round}`,
      state,
      (s) =>
        heard(s, "them", /weather/iu) >= before + round &&
        heard(s, "me", /thread/iu) >= round,
    );
  }
  const lines = (await state()).lines;
  for (const speaker of ["them", "me"]) {
    const latest = lines.filter((line) => line.speaker === speaker).slice(-3);
    assert.equal(latest.length, 3);
    for (const line of latest) {
      assert.ok(line.timing?.backend, "Missing speech engine timing");
      assert.equal(line.timing.restarts, 0, "Speech worker restarted");
      assert.ok(line.engineMs < 2000, "Overlapping speech stalled captions");
    }
  }
  step("both voices at once", { rounds: 3 });
}

/** A wide screenshot must show both edges, even before opening the preview. */
async function checkCameraDraft(win, popup) {
  const ask = win.getByRole("form", { name: "Ask" });
  const tile = ask.locator('[data-slot="attachment-media"] img');
  await tile.waitFor();
  assert.equal(
    await tile.evaluate(async (image) => {
      await image.decode();
      return (
        image.naturalWidth > image.naturalHeight &&
        getComputedStyle(image).objectFit === "contain"
      );
    }),
    true,
    "The draft cut off the sides of the screenshot",
  );
  await ask.getByRole("button", { name: /^Enlarge / }).click();
  const preview = win.getByRole("dialog").locator("img");
  await preview.waitFor();
  assert.ok(
    await preview.evaluate(async (image) => {
      await image.decode();
      const box = image.getBoundingClientRect();
      return (
        box.left >= 0 &&
        box.right <= innerWidth &&
        box.top >= 0 &&
        box.bottom <= innerHeight &&
        getComputedStyle(image).objectFit === "contain"
      );
    }),
    "The screenshot preview overflowed the window",
  );
  await win.getByRole("button", { name: "Close preview" }).click();
  await popup
    .getByText("Full display", { exact: true })
    .first()
    .waitFor({ state: "hidden" });
}

/** A whole-display fallback should be obvious before writing or sending. */
async function checkDisplayFallback({ win, state }, popup) {
  const before = (await state()).turns.length;
  const marker = meetingLog + ".display";
  await writeFile(marker, "");
  try {
    await popup
      .getByRole("button", { name: "Add a screenshot to the chat box" })
      .click();
    for (const page of [popup, win])
      await page
        .getByRole("form", { name: "Ask" })
        .getByText("Full display", { exact: true })
        .filter({ visible: true })
        .first()
        .waitFor();
    await win.getByRole("button", { name: "Remove Full display.jpg" }).click();
    await popup
      .locator('[aria-label="Remove Full display.jpg"]')
      .waitFor({ state: "detached" });
    assert.equal((await state()).turns.length, before);
    step(
      "camera: whole display labelled in both drafts, removed without sending",
      true,
    );
  } finally {
    await rm(marker, { force: true });
  }
}

/** A new user may want to practice without downloading the speech model. */
async function firstUse() {
  const page = await open("first-use");
  const { win } = page;
  try {
    const button = (name) =>
      win.getByRole("button", { name, exact: true }).first();
    await button("New call").click();
    await win.getByLabel("Call name").fill("Juniper 785");
    const before = await page.state();
    await button("Test my setup").click();
    await button("Preview window").click();
    await button("Enlarge Stand-in.jpg").waitFor({ timeout: 5000 });
    await button("Clear preview").click();
    await button("Edit shortcuts").click();
    await win.getByRole("heading", { name: "Keyboard shortcuts" }).waitFor();
    await button("Privacy & history").click();
    await win.getByRole("switch", { name: "Send what I say" }).waitFor();
    await button("Close settings").click();
    const after = await page.state();
    assert.equal(after.session, null);
    assert.equal(after.turns.length, 0);
    assert.equal(after.lines.length, 0);
    assert.deepEqual(after.settings.questions, before.settings.questions);
    assert.equal(after.settings.acknowledgedAt, before.settings.acknowledgedAt);
    assert.equal(await win.getByLabel("Call name").inputValue(), "Juniper 785");
    step(
      "setup: local preview leaves the draft, consent and history intact",
      true,
    );
    await button("Call setup").click();
    const toggle = (name) =>
      win.getByRole("switch", { name, exact: true }).click();
    const download = win.getByRole("button", { name: /Download speech model/ });
    await toggle("Your microphone");
    await toggle("Call audio");
    await win.getByText("Audio is off", { exact: true }).waitFor();
    assert.equal(await download.count(), 0);
    await toggle("Your microphone");
    await download.waitFor();
    await toggle("Your microphone");
    await download.waitFor({ state: "detached" });
    await toggle("Call audio");
    await download.waitFor();
    step("setup: download only when a source is enabled", true);
    await button("Overview").click();
    await win.getByPlaceholder("Search by name").fill("juniper");
    await win.getByRole("button", { name: /Juniper 785.*Prep draft/ }).click();
    assert.equal(await win.getByLabel("Call name").inputValue(), "Juniper 785");
    step("setup: saved prep draft reopens from search", true);
  } finally {
    await closeApp(page);
  }
}

async function testSoundSetup({ win, state }, { send }) {
  const button = (name) =>
    win.getByRole("button", { name, exact: true }).first();
  await button("Test my setup").click();
  for (const [speaker, name, clip, result] of [
    ["me", "Test microphone", "aside", /Microphone working.*second/iu],
    ["them", "Test call audio", "thread", /Call audio working.*thread/iu],
  ]) {
    await button(name).click();
    await win.getByRole("meter", { name: "Input level" }).waitFor();
    await send(speaker, clip);
    await win.getByText(result).waitFor({ timeout: 12500 });
  }
  await win.getByText(/Microphone working.*second/iu).waitFor();
  assert.equal((await state()).lines.length, 0);
  await button("Close settings").click();
  step("setup: both audio tests show their words outside the call", true);
}

async function mainFlow() {
  const page = await open("main");
  const { app, win, la, state } = page;
  const kit = await callKit(page);
  const { answered } = kit;

  try {
    if (effort)
      await la(
        (reasoningEffort) =>
          window.nestor.liveAssistant.updateSettings({
            answer: { reasoningEffort },
          }),
        effort,
      );
    const ready = await state();
    step("setup", {
      transcription: ready.status.transcription.label,
      answer: ready.status.answer.label,
      ready: ready.status.transcription.ready && ready.status.answer.ready,
      questions: ready.settings.questions,
    });
    await win.getByRole("button", { name: "New call" }).first().click();
    await win.getByLabel("Call name").fill("E2E call");
    await testSoundSetup(page, kit);
    await win
      .getByLabel("About this call", { exact: true })
      .fill("Senior backend engineer interview.");
    await win.getByRole("button", { name: "Call setup" }).click();
    const mic = win.getByRole("switch", { name: "Your microphone" });
    await mic.click();
    await until("mic off", state, (s) => !s.settings.capture.microphone);
    await mic.click();
    await until("mic on", state, (s) => s.settings.capture.microphone);
    step("choose call audio sources", true);
    // A user can configure write-ups in Automation before their first call.
    await la(() =>
      window.nestor.liveAssistant.updateSettings({ afterCall: "every" }),
    );
    // Setup warnings belong beside the action. The action keeps its name.
    await win.getByRole("button", { name: "Start", exact: true }).click();
    const writeUp = win
      .getByRole("dialog")
      .getByRole("switch", { name: "Write up calls", exact: true });
    await writeUp.click();
    await until("write-ups off", state, (s) => s.settings.afterCall === "off");
    await writeUp.click();
    await until(
      "write-ups restored",
      state,
      (s) => s.settings.afterCall === "every",
    );
    await writeUp.click();
    await until(
      "write-ups declined",
      state,
      (s) => s.settings.afterCall === "off",
    );
    step("first call: preserve Every call and accept opt-out", true);
    await win.getByRole("button", { name: "Agree and start" }).click();
    await until("call start", state, (s) => s.session?.status === "active");
    assert.equal((await state()).settings.afterCall, "off");
    step("start", {
      acknowledged: (await state()).settings.acknowledgedAt !== null,
    });

    await suggestMode(page, kit);
    const popup = app
      .windows()
      .find((item) => item.url().includes("/live-assistant/popup"));
    const latest = (await state()).turns
      .filter((turn) => turn.status === "done")
      .at(-1);
    assert.ok(popup, "Missing call popup");
    const card = popup
      .getByRole("region", { name: "Answer chat" })
      .getByRole("article")
      .last();
    await card.waitFor();
    assert.ok(
      (await card.innerText()).includes(latest.question),
      "The popup missed the latest question",
    );
    assert.equal(await card.getAttribute("data-turn-status"), "done");
    step("popup", { open: true, showsAnswer: true });
    await pictureSuggestion(page, kit, popup);
    await spokenOnly(page, kit, popup);
    await pausedQuestion(page, kit, popup);
    await automaticMode(page, kit, popup);
    await delayedQuestions(page, kit);
    await manualMode(page, kit);
    await bothAtOnce(page, kit);

    const typed = "In one sentence, what is a message queue?";
    let sentAt = Date.now();
    await win.getByLabel("Question", { exact: true }).first().fill(typed);
    await win.getByLabel("Question", { exact: true }).first().press("Enter");
    step(
      "typed",
      (
        await answered("typed", (turn) => turn.question === typed, sentAt)
      ).answer.slice(0, 160),
    );

    const png = (await win.screenshot()).toString("base64");
    const imageQuestion = "What app is shown in this image? One sentence.";
    sentAt = Date.now();
    await la(
      ({ png, question }) =>
        window.nestor.liveAssistant.ask({
          question,
          images: [
            {
              name: "window.png",
              mimeType: "image/png",
              bytes: Uint8Array.from(atob(png), (c) => c.charCodeAt(0)),
            },
          ],
        }),
      { png, question: imageQuestion },
    );
    step(
      "image",
      (
        await answered(
          "image",
          (turn) => turn.question === imageQuestion,
          sentAt,
        )
      ).answer.slice(0, 160),
    );

    await checkDisplayFallback(page, popup);
    sentAt = Date.now();
    await popup
      .getByRole("button", { name: "Add a screenshot to the chat box" })
      .click();
    // A small popup shows a count instead of the tile.
    await popup
      .locator('[aria-label^="Remove "]')
      .first()
      .waitFor({ state: "attached" });
    await checkCameraDraft(win, popup);
    const added = (await state()).turns.length;
    await popup.getByLabel("Question", { exact: true }).fill("What is this?");
    await popup.getByLabel("Question", { exact: true }).press("Enter");
    const shot = await answered(
      "screenshot",
      (turn) => turn.question === "What is this?",
      sentAt,
    );
    assert.equal((await state()).turns.length, added + 1);
    assert.equal(shot.attachments.length ?? shot.attachments, 1);
    step("screenshot", { attachments: shot.attachments });

    await win.getByRole("button", { name: "Pause", exact: true }).click();
    await until("pause", state, (s) => s.session?.status === "paused");
    const linesBefore = (await state()).lines.length;
    const sentWhilePaused = await kit.send("them", "thread").then(
      () => "accepted",
      (error) => String(error.message),
    );
    await sleep(3_000);
    const droppedWhilePaused = (await state()).lines.length === linesBefore;
    await win.getByRole("button", { name: "Resume", exact: true }).click();
    await until("resume", state, (s) => s.session?.status === "active");
    assert.ok(droppedWhilePaused);
    step("pause/resume", { sentWhilePaused, droppedWhilePaused });

    await win.getByRole("button", { name: "End call" }).click();
    await win
      .getByRole("dialog")
      .getByRole("button", { name: "End call" })
      .click();
    await until("end", state, (s) => s.session === null);
    const [ended] = await la(() => window.nestor.liveAssistant.listSessions());
    step("end", {
      status: ended.status,
      lines: ended.lineCount,
      turns: ended.turnCount,
    });

    await win.getByRole("heading", { name: "E2E call" }).first().waitFor();
    await win
      .getByRole("button", { name: "Conversation", exact: true })
      .click();
    await win.getByText("Call timing", { exact: true }).click();
    await win.getByText(/^Captions from their last audio chunk/).waitFor();
    await win.getByText(/^AI request to first text/).waitFor();
    await win.getByText(/^Microphone captions/).waitFor();
    await win.getByText(/^Speech engine .*Recognition/).waitFor();
    step("review: caption and answer timing", true);
    const exported = await la(
      (id) =>
        Promise.all(
          ["markdown", "json"].map((format) =>
            window.nestor.liveAssistant.exportSession({
              sessionId: id,
              format,
            }),
          ),
        ),
      ended.id,
    );
    const [markdown, json] = exported;
    assert.match(markdown.content, /They said/u);
    assert.ok(
      JSON.parse(json.content).turns.some(
        (turn) =>
          turn.sentAs === "edited" &&
          turn.heard &&
          turn.heard !== turn.question,
      ),
    );
    step(
      "review/export",
      exported.map((file) => ({
        fileName: file.fileName,
        chars: file.content.length,
        showsEdit: true,
      })),
    );
    await win.getByRole("button", { name: "More", exact: true }).click();
    await win.getByRole("menuitem", { name: "Delete call" }).click();
    await win.getByRole("button", { name: "Delete call" }).click();
    await until(
      "delete",
      () => la(() => window.nestor.liveAssistant.listSessions()),
      (list) => list.length === 0,
    );
    step("delete", true);
  } catch (error) {
    report.captions = await la(() => window.__captionLog.slice(-8)).catch(
      () => null,
    );
    report.page = await la(
      () => `${location.hash}\n${document.body.innerText.slice(0, 800)}`,
    ).catch(() => null);
    const chat = app.windows().find((item) => item.url().includes("/popup"));
    report.popup = await chat
      ?.evaluate(() => document.body.innerText.slice(0, 800))
      .catch(() => null);
    report.state = await state()
      .then((s) => ({
        suggestions: s.suggestions,
        lines: s.lines.map((line) => `${line.speaker}: ${line.text}`),
        turns: s.turns.map(
          (turn) =>
            `${turn.trigger}/${turn.status}/${turn.sentAs}: ${turn.question}`,
        ),
      }))
      .catch(() => null);
    throw error;
  } finally {
    await closeApp(page);
  }
}

try {
  if (!process.argv.includes("--flow-only")) await loopbackProbe();
  if (!process.argv.includes("--loopback-only")) {
    await firstUse();
    await mainFlow();
  }
} catch (error) {
  report.error = error instanceof Error ? error.message : String(error);
  process.exitCode = 1;
} finally {
  await rm(work, { recursive: true, force: true });
}
console.log(JSON.stringify(report, null, 2));
