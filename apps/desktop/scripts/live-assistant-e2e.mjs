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
import { mkdir, mkdtemp, readFile, rm, symlink } from "node:fs/promises";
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
  await symlink(speechCache, path.join(profile, "speech"), "dir");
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
  const started = Date.now();
  await la(() => window.nestor.liveAssistant.installSpeechModel());
  step(`speech model (${name})`, { readyMs: Date.now() - started });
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
  outage1: "Can you tell me about a time",
  outage2: "you handled a production outage?",
  limiter: "How would you design a rate limiter?",
  deadlock: "What is a deadlock?",
  thread: "What is the difference between a process and a thread?",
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

async function automaticMode({ la, state }, { send, answered }) {
  await send("them", "thread");
  await until("thread line", state, (s) =>
    s.lines.some((line) => /thread/iu.test(line.text)),
  );
  const since = Date.now();
  await send("them", null);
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
  await la(() =>
    window.nestor.liveAssistant.updateSettings({
      questions: { mode: "manual" },
    }),
  );
}

async function manualMode({ win, state }, { send, answered }) {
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
  step("both voices at once", { rounds: 3 });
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
    // Without the call's sound the button says so.
    await win.getByRole("button", { name: /^Start (?:call|without)/ }).click();
    await win.getByRole("button", { name: "Agree and start" }).click();
    await until("call start", state, (s) => s.session?.status === "active");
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
    await win.getByRole("button", { name: "Quick settings" }).click();
    await win.getByRole("button", { name: "Automatic", exact: true }).click();
    await win.keyboard.press("Escape");
    await until(
      "mode sync",
      state,
      (s) => s.settings.questions.mode === "automatic",
    );
    step("switch mode during the call", true);
    await automaticMode(page, kit);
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

    sentAt = Date.now();
    await popup
      .getByRole("button", { name: "Add a screenshot to the chat box" })
      .click();
    // A small popup shows a count instead of the tile.
    await popup
      .locator('[aria-label^="Remove "]')
      .first()
      .waitFor({ state: "attached" });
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
  if (!process.argv.includes("--loopback-only")) await mainFlow();
} catch (error) {
  report.error = error instanceof Error ? error.message : String(error);
  process.exitCode = 1;
} finally {
  await rm(work, { recursive: true, force: true });
}
console.log(JSON.stringify(report, null, 2));
