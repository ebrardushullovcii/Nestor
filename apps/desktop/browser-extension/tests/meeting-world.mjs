/* global Buffer, clearInterval, clearTimeout, setInterval, setTimeout */
// A made-up browser, window list and clock for the desktop's meeting code, so
// an hour of waiting takes a second and nothing real is opened or pictured.
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { setImmediate as breathe } from "node:timers/promises";
import { fileURLToPath, pathToFileURL, URL } from "node:url";

const require = createRequire(new URL("../../package.json", import.meta.url));

const FAKES = {
  electron: `
    export const app = { getAppPath: () => "/app", isPackaged: false };
    export const systemPreferences = { getMediaAccessStatus: () => world.permission ? "granted" : "denied" };
    export const nativeImage = {}, desktopCapturer = {}, screen = {}, utilityProcess = {}, BrowserWindow = {};`,
  "@nestor/os-integration": `
    export class MeetingUnavailable extends Error { constructor(problem) { super(problem); this.problem = problem; } }
    export const meetingWindows = async (_, passive) => { await world.lag(); return world.list(passive, MeetingUnavailable); };
    export const meetingImage = async (_, target) => { const image = world.photo(target, MeetingUnavailable); await world.lag(); return image; };
    export const watchMeeting = (_, target, receive) => world.watch(target, receive);
    export const lookedAtImage = undefined, displayImage = undefined, unprotectWindowsCurrentUserData = undefined;`,
  "load-companion-relay": `export const loadCompanionRelay = async () => world.relay();`,
};
const fakes = {
  name: "meeting-world",
  enforce: "pre",
  resolveId(id) {
    const name = Object.keys(FAKES).find(
      (key) => id === key || id.endsWith("/" + key),
    );
    return name && "\0world:" + name;
  },
  load: (id) => (id.startsWith("\0world:") ? FAKES[id.slice(7)] : undefined),
};

/** The real desktop code, with only its edges replaced. */
export async function desktopCode() {
  const { runnerImport } = await import(
    pathToFileURL(require.resolve("vite")).href
  );
  const load = async (path) =>
    (
      await runnerImport(fileURLToPath(new URL(path, import.meta.url)), {
        configFile: false,
        logLevel: "error",
        plugins: [fakes],
        environments: {
          inline: { resolve: { noExternal: [/^@nestor/, "electron"] } },
        },
      })
    ).module;
  const [{ MeetingWindow }, contracts] = await Promise.all([
    load("../../src/main/live-assistant/meeting/meeting-window.ts"),
    load("../../../../packages/contracts/src/live-assistant/settings.ts"),
  ]);
  return { MeetingWindow, contracts };
}

const real = {
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
  now: Date.now,
};
/** Time that moves only when told to, and knows what still waits. */
export function fakeClock() {
  let now = 1_700_000_000_000;
  const waiting = new Set();
  const start = (run, ms = 0, every) => {
    const timer = { at: now + Math.max(0, ms), ms, run, every };
    timer.unref = timer.ref = () => timer;
    timer.refresh = () => ((timer.at = now + ms), waiting.add(timer), timer);
    waiting.add(timer);
    return timer;
  };
  globalThis.setTimeout = (run, ms) => start(run, ms);
  globalThis.setInterval = (run, ms) => start(run, ms, true);
  globalThis.clearTimeout = globalThis.clearInterval = (timer) =>
    waiting.delete(timer);
  Date.now = () => now;
  return {
    now: () => now,
    /** Of Nestor, not of the browser. */
    pending: () => [...waiting].filter(({ browsers }) => !browsers).length,
    async pass(ms) {
      const end = now + ms;
      for (;;) {
        await breathe();
        const next = [...waiting].sort((a, b) => a.at - b.at)[0];
        if (!next || next.at > end) break;
        now = Math.max(now, next.at);
        if (next.every) next.at = now + next.ms;
        else waiting.delete(next);
        next.run();
      }
      now = end;
      await breathe();
    },
    restore() {
      Object.assign(globalThis, {
        setTimeout: real.setTimeout,
        setInterval: real.setInterval,
        clearTimeout: real.clearTimeout,
        clearInterval: real.clearInterval,
      });
      Date.now = real.now;
    },
  };
}

const gone = (tab) => tab.left || tab.over;
const codeOf = (text) => /\b[a-z]{3}-[a-z]{4}-[a-z]{3}\b/.exec(text)?.[0];
/** What the address says, as in the extension's protocol.ts: every app names its meeting. */
const fingerprint = ({ app, code, name, nameless }) =>
  nameless
    ? undefined
    : createHash("sha256")
        .update(`${app}:${code ?? name}`)
        .digest("hex");
const jpeg = (name) =>
  Buffer.concat([
    Buffer.from([255, 216, 255, 224]),
    Buffer.from(name),
    Buffer.from([255, 217]),
  ]);
/** Which meeting a picture shows. */
export const shownIn = ({ bytes }) =>
  Buffer.from(bytes).subarray(4, -2).toString();

/**
 * tabs: { app, code, id, sight: "showing"|"behind"|"covered", fails, streamFails, slow, refuses, nameless, left, out }
 *   `streamFails`: only the pictures that a click on the icon allows. `left`: a page after the call.
 *   `out`: its address is a meeting's, but they left the call or didn't join yet.
 *   `over`: like `out`, and the browser saw them leave, so it names the tab no more.
 * windows: { id, pid, title, name, problem, hidden, appName }  `name` is what its picture shows.
 */
export class World {
  tabs = [];
  windows = [];
  permission = true;
  /** The paired browser runs. "new", "old" (connects without a click, but not only the lost tab), "0.3.0" or null. */
  extension = null;
  /** Everything asked of the browser, the helper or the screen. */
  asked = [];
  pictures = [];
  /** How long the window helper takes, in ms. */
  helper = 0;
  lag = () => (this.helper ? this.wait(this.helper) : undefined);
  /** The paired browser. */
  browser = "b";
  line = undefined;
  watchers = new Map();

  // The window helper.
  list(passive, Problem) {
    this.asked.push(passive ? "windows" : "windows+permission");
    if (!passive && !this.permission) throw new Problem("permission");
    return this.windows
      .filter(({ closed }) => !closed)
      .map(({ id, pid, title, appId, appName, floating, hidden }) => ({
        id,
        pid,
        title,
        ...(appId ? { appId } : {}),
        ...(appName ? { appName } : {}),
        ...(floating ? { floating } : {}),
        ...(hidden ? { hidden } : {}),
      }));
  }
  problemOf(target) {
    const found = this.windows.find(({ id }) => id === target.id);
    return !found || found.closed ? "closed" : found.problem;
  }
  photo(target, Problem) {
    this.asked.push("photo");
    const problem = this.permission ? this.problemOf(target) : "permission";
    if (problem) throw new Problem(problem);
    const { name } = this.windows.find(({ id }) => id === target.id);
    this.pictures.push(name);
    return new Uint8Array(jpeg(name));
  }
  watch(target, receive) {
    let timer;
    const tick = () => {
      this.asked.push("watch");
      const problem = this.problemOf(target);
      receive(
        ["unavailable", undefined].includes(problem)
          ? { labels: [] }
          : { error: problem },
      );
      timer =
        problem === "closed"
          ? undefined
          : setTimeout(tick, problem ? 1500 : 850);
    };
    timer = setTimeout(tick, 100);
    return () => clearTimeout(timer);
  }

  // The paired browser.
  relay() {
    const connected = !!this.extension;
    return {
      getPinnedState: () => ({
        pinnedBrowserId: this.browser,
        connected,
      }),
      status: () => ({
        pairedBrowsers: [
          { id: this.browser, updateRequired: this.extension !== "new" },
        ],
      }),
      rpc: async (id, method, { command }) => {
        this.asked.push(command.type);
        await this.wait(20);
        if (!this.extension) throw new Error("gone");
        if (command.type === "list") {
          if (this.extension !== "new")
            throw new Error("Invalid meeting command.");
          const open = this.tabs.filter((tab) => !gone(tab));
          return {
            tabs: open.map(({ id, app, name: title }) => ({ id, app, title })),
          };
        }
        const counts = {};
        const seen = new Set();
        for (const tab of this.tabs) {
          if (gone(tab)) continue;
          const { app } = tab;
          const meeting = fingerprint(tab);
          if (meeting && seen.has(meeting)) continue;
          if (meeting) seen.add(meeting);
          counts[app] = (counts[app] ?? 0) + 1;
        }
        return { counts };
      },
      openMeeting: (id, receive) => {
        if (!this.extension || this.line)
          throw new Error("Connect and pin your browser in Settings first.");
        this.asked.push("open line");
        const line = (this.line = { id, receive });
        return {
          close: () => {
            if (this.line !== line) return;
            clearTimeout(this.deadline);
            this.line = this.current = this.previous = undefined;
          },
          send: async (command) => {
            if (this.line !== line) throw new Error("Meeting ended.");
            await this.command(line, command);
          },
        };
      },
    };
  }
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  async command(line, command) {
    this.asked.push(command.type);
    await this.wait(10);
    if (this.line !== line || line.ended) throw new Error("Meeting ended.");
    if (this.extension === "0.3.0") {
      if (command.type === "arm") return this.giveUpAfter(120_000);
      if (!this.current?.started) throw new Error("Invalid meeting command.");
      if (["release", "connect"].includes(command.type))
        throw new Error("Invalid meeting command.");
    }
    if (["release", "arm"].includes(command.type)) this.current = undefined;
    if (command.type === "connect") return this.connect(line, command);
    if (command.type === "capture") void this.picture(line, command);
  }
  /** 0.3.0 ends the whole line by itself, and says only "closed". */
  giveUpAfter(ms) {
    clearTimeout(this.deadline);
    this.deadline = setTimeout(() => this.end(), ms);
    this.deadline.browsers = true;
  }
  end() {
    clearTimeout(this.deadline);
    const { line } = this;
    this.current = undefined;
    line?.receive({ type: "closed" });
    if (this.line === line) line.ended = true;
  }
  connect(line, { app, lost, tab: chosen, alone }) {
    const old = this.extension === "old";
    const same = (tab) => {
      const found = fingerprint(tab);
      return found && lost.meeting
        ? found === lost.meeting
        : tab.id === this.previous;
    };
    const rank = (tab) =>
      (tab.id === this.previous ? 4 : 0) + (tab.sight === "showing" ? 1 : 0);
    const [tab] = this.tabs
      .filter(
        (tab) =>
          !gone(tab) &&
          (!app || tab.app === app) &&
          (chosen === undefined || tab.id === chosen) &&
          (old || !lost || same(tab)),
      )
      .filter(
        (tab, _, found) =>
          !alone ||
          (!tab.out &&
            found.length === this.tabs.filter((other) => !gone(other)).length),
      )
      .sort((a, b) => rank(b) - rank(a));
    if (!tab) throw new Error("No meeting tab.");
    this.attach(line, tab, false);
  }
  attach(line, tab, everywhere) {
    const session = (this.current = { tab, everywhere });
    this.previous = tab.id;
    setTimeout(() => {
      if (
        this.line !== line ||
        this.current !== session ||
        !this.tabs.includes(tab)
      )
        return;
      if (tab.refuses) return this.letGo();
      const meeting = this.extension === "new" && fingerprint(tab);
      session.started = true;
      if (this.extension === "0.3.0")
        return line.receive({ type: "connected", app: tab.app });
      line.receive({
        type: "connected",
        app: tab.app,
        everywhere,
        ...(meeting ? { meeting } : {}),
      });
      this.tellSight();
    }, tab.slow ?? 60);
  }
  tellSight() {
    const { line, current } = this;
    if (!line || !current || current.everywhere) return;
    const { sight = "showing" } = current.tab;
    line.receive({
      type: "showing",
      showing: sight === "showing",
      ...(sight === "covered" ? { covered: true } : {}),
    });
  }
  async picture(line, { id, reasons }) {
    const session = this.current;
    await this.wait(40);
    if (!session || this.current !== session || this.line !== line) return;
    const { tab, everywhere } = session;
    const sight = everywhere ? "showing" : (tab.sight ?? "showing");
    const reason =
      sight === "behind"
        ? "not-showing"
        : sight === "covered"
          ? "covered"
          : (tab.fails ??
            (everywhere && tab.streamFails ? "no-frame" : undefined));
    if (reason === "silent") return;
    session.broken = reason === "no-frame";
    if (reason)
      return line.receive({
        type: "failed",
        id,
        ...(reasons ? { reason } : {}),
      });
    this.pictures.push(tab.name);
    line.receive({
      type: "image",
      id,
      jpeg: jpeg(tab.name).toString("base64"),
    });
  }

  // What people do outside Nestor.
  sight(tab, sight) {
    tab.sight = sight;
    if (this.current?.tab === tab) this.tellSight();
  }
  /** The icon belongs to the tab in front. */
  click(tab) {
    const { line, current } = this;
    this.sight(tab, "showing");
    if (!line || line.ended) return;
    const again = current?.tab === tab && current.everywhere && !current.broken;
    if (again && this.extension !== "0.3.0") return;
    if (this.extension === "0.3.0" && current)
      return current.tab === tab ? this.end() : undefined;
    clearTimeout(this.deadline);
    this.attach(line, tab, true);
  }
  closeTab(tab) {
    this.tabs = this.tabs.filter((other) => other !== tab);
    if (this.current?.tab === tab) this.letGo();
  }
  /** The page goes to another address, or loads again. */
  go(tab, facts) {
    Object.assign(tab, facts);
    if (this.current?.tab === tab) this.letGo();
  }
  /** They end the call. The page stays, and so does its address. */
  leave(tab) {
    tab.over = true;
    if (this.current?.tab === tab) this.letGo(true);
  }
  rejoin = (tab) => (tab.over = false);
  letGo(left) {
    this.current = undefined;
    if (this.extension === "0.3.0") return this.end();
    this.line?.receive({ type: "closed", ...(left && { left }) });
  }
  quitBrowser() {
    const { line } = this;
    clearTimeout(this.deadline);
    this.extension = null;
    this.line = this.current = this.previous = undefined;
    line?.receive(null);
  }
}

let tabIds = 1;
export const tab = (name, extra) => ({
  id: tabIds++,
  app: /^zoom/i.test(name) ? "Zoom" : /^teams/i.test(name) ? "Teams" : "Meet",
  code: codeOf(name),
  name,
  ...extra,
});
let ids = 100;
export const window = (name, extra) => ({
  id: ids++,
  pid: ids,
  name,
  title: codeOf(name)
    ? `Meet - ${name} - Google Chrome`
    : /^zoom/i.test(name)
      ? "Zoom Meeting"
      : name,
  ...extra,
});
