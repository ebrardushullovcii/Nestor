// Stands in for the speech model alone, in a test copy: the check says what was
// said (`globalThis.__nestorSay`), and the app does the rest itself, from the
// transcript to the question's card and its answer. Only used where the model's
// file is empty, which `speechStandIn` in dogfood-invariants.mjs puts there.
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const path = require("node:path");

const isEmptyModel = (folder) => {
  try {
    return fs.statSync(path.join(folder, "model.gguf")).size === 0;
  } catch {
    return false;
  }
};

/** One speech process: each sound it is given is read as the next words said. */
class Reader extends EventEmitter {
  constructor(said) {
    super();
    this.said = said;
  }
  tell(output) {
    setImmediate(() => this.emit("message", output));
  }
  postMessage(input) {
    if (input === "cancel") return this.kill();
    if (input === "end-microphone") return this.tell("ready");
    if (input === null) {
      this.tell(null);
      return this.kill();
    }
    const words = this.said[input.speaker].shift();
    if (words) {
      const { text, phase } = words;
      const chunk = {
        ...input,
        bytes: new Uint8Array(),
        endOfUtterance: !phase,
      };
      this.tell({
        chunk,
        text,
        confidence: 0.95,
        ...(phase && phase !== "draft" ? { phase } : {}),
      });
    }
    this.tell("ready");
  }
  kill() {
    setImmediate(() => this.emit("exit", 0));
    return true;
  }
}

module.exports.speechStandIn = ({ fork }) => {
  const said = { me: [], them: [] };
  /** Words for the next sound of that side: a `draft`, `settled` at a pause, or final. */
  globalThis.__nestorSay = (speaker, text, phase) =>
    void said[speaker].push({ text, phase });
  return {
    fork: (file, args, options) =>
      path.basename(file) === "speech-worker.cjs" && isEmptyModel(args?.[0])
        ? new Reader(said)
        : fork(file, args, options),
  };
};
