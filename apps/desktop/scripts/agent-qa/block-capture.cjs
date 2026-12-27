// Loaded into a test copy's main process with `-r`, before the app. The real
// microphone, call sound and screen stay closed whatever the page does: a test
// that forgets its made-up sound gets silence or an error, never the room.
// A run that needs a real one names it:
//   NESTOR_TEST_REAL_CAPTURE=microphone,call-sound,screen
// NESTOR_TEST_HELPERS is a folder of made-up native helpers to use instead of
// `stand-ins/`.
const childProcess = require("node:child_process");
const fs = require("node:fs");
const { syncBuiltinESMExports } = require("node:module");
const os = require("node:os");
const path = require("node:path");
const { promisify } = require("node:util");
const { app, desktopCapturer } = require("electron");

const real = new Set(
  (process.env.NESTOR_TEST_REAL_CAPTURE ?? "").split(",").filter(Boolean),
);
const callSound = real.has("call-sound");
const screen = real.has("screen");

if (!real.has("microphone")) {
  const silence = path.join(os.tmpdir(), "nestor-test-silence.wav");
  fs.writeFileSync(silence, silentWave());
  app.commandLine.appendSwitch("use-fake-device-for-media-stream");
  app.commandLine.appendSwitch("use-file-for-fake-audio-capture", silence);
}

/** One second of nothing, which Chromium repeats. */
function silentWave() {
  const rate = 48_000;
  const data = Buffer.alloc(rate * 2);
  const head = Buffer.alloc(44);
  head.write("RIFF", 0);
  head.writeUInt32LE(36 + data.length, 4);
  head.write("WAVEfmt ", 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write("data", 36);
  head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

if (!callSound)
  app.on("session-created", (session) => {
    const set = session.setDisplayMediaRequestHandler.bind(session);
    session.setDisplayMediaRequestHandler = (handler, options) =>
      set(handler && ((_request, answer) => answer({})), options);
  });
if (!screen) {
  const sources = desktopCapturer.getSources.bind(desktopCapturer);
  // Call sound asks for a screen too, but never for its picture.
  desktopCapturer.getSources = async (options) => {
    const { width, height } = options?.thumbnailSize ?? {};
    return callSound && width === 0 && height === 0 ? sources(options) : [];
  };
}

const standIns =
  process.env.NESTOR_TEST_HELPERS ?? path.join(__dirname, "stand-ins");
/** The made-up helper, or a file that isn't there: the app sees it as missing. */
function helper(file, args) {
  const { base, name } = path.parse(String(file));
  // A copy without its keyboard helper would say in every call that it stopped.
  if (name === "key-catcher" && process.platform === "darwin")
    return fs.existsSync(file) ? file : path.join(standIns, base);
  const allowed =
    name === "call-audio"
      ? callSound
      : name !== "meeting-window" ||
        screen ||
        ["shortcuts", "behind"].includes(args?.[0]);
  return allowed ? file : path.join(standIns, base);
}
for (const name of ["spawn", "execFile", "spawnSync", "execFileSync"]) {
  const run = childProcess[name];
  const blocked = (file, args, ...rest) =>
    run(helper(file, args), args, ...rest);
  if (run[promisify.custom])
    Object.defineProperty(blocked, promisify.custom, {
      value: (file, args, ...rest) =>
        run[promisify.custom](helper(file, args), args, ...rest),
    });
  childProcess[name] = blocked;
}
syncBuiltinESMExports();
