/* global console, performance, structuredClone */
// Finding, connecting and getting back to the meeting, against a made-up
// browser, window list and clock (meeting-world.mjs). No app, no browser:
//   node apps/desktop/browser-extension/tests/meeting-finder.mjs [part of a name]
import assert from "node:assert/strict";
import process from "node:process";
import {
  desktopCode,
  fakeClock,
  shownIn,
  tab,
  window,
  World,
} from "./meeting-world.mjs";

const { MeetingWindow, contracts } = await desktopCode();
const MIN = 60_000;
const A = "aaa-aaaa-aaa";
const B = "bbb-bbbb-bbb";

/** Whether what listens to the meeting fails. */
let nestorFails = false;

/** A started call, and what the person sees and presses in it. */
async function call(world, { mode = "suggest", sound, pictures = true } = {}) {
  globalThis.world = world;
  const clock = fakeClock();
  const settings = structuredClone(
    contracts.LiveAssistantSettingsSchema.parse({}),
  );
  settings.questions.mode = mode;
  settings.questions.screenQuestions = pictures;
  const events = [];
  const meeting = new MeetingWindow({ dir: "/", home: "/" });
  meeting.watch(settings, {
    emit: (event) =>
      events.push({ ...structuredClone(event), at: clock.now() }),
    changed() {
      events.push({ type: "changed", at: clock.now() });
      if (nestorFails) throw new Error("the core failed");
    },
  });
  nestorFails = false;
  const session = (status) =>
    meeting.event({
      type: "session",
      session: status && { id: "call", status },
    });
  const heard = (id) => {
    const next = structuredClone(settings);
    next.capture.systemAudio = true;
    next.capture.application = id ? { id, label: "tab" } : null;
    meeting.event({ type: "settings", settings: next });
  };
  if (sound) heard(sound);
  session("active");
  await clock.pass(1000);
  const nestor = {
    meeting,
    clock,
    events,
    session,
    heard,
    now: () => meeting.state(),
    offer: () => meeting.choices().offer,
    /** The one sentence that says why there is no picture. */
    said: () =>
      meeting.state()?.blocked?.message ?? meeting.choices().problem?.message,
    async press(wait = 4000) {
      await meeting.tabAction("connect", clock.pass(wait));
      await clock.pass(500);
    },
    async choose(name, kind = "window") {
      const listing = meeting.list();
      await clock.pass(30);
      const row = (await listing).find(
        ({ title, tab: isTab }) =>
          title.includes(name) && !!isTab === (kind === "tab"),
      );
      void meeting.select(row.token);
    },
    /** What a question about the screen would send now. */
    async picture() {
      const task = meeting.capture().then(shownIn, (error) => error);
      await clock.pass(4000);
      return task;
    },
    connected() {
      const state = meeting.state();
      return !!state && !state.blocked && !state.checking;
    },
    changes: () => events.filter(({ type }) => type === "changed").length,
  };
  return nestor;
}
const press = async (nestor, wait) => {
  const pressed = nestor.meeting.tabAction("connect");
  await nestor.clock.pass(wait ?? 9000);
  await pressed;
};
const shows = async (nestor, name) => {
  assert.ok(
    nestor.connected(),
    "not connected: " + (nestor.said() ?? JSON.stringify(nestor.now())),
  );
  assert.equal(await nestor.picture(), name);
};
/** They said yes to meeting A in one call, and start the next with these open. */
async function nextCall(facts, how) {
  const w = world({ extension: "new", tabs: [tab(A)] });
  const n = await call(w, how);
  await press(n);
  n.session(null);
  await n.clock.pass(1000);
  Object.assign(w, { tabs: [], windows: [] }, facts);
  w.pictures.length = 0;
  n.session("active");
  await n.clock.pass(2000);
  return { n, w };
}
const world = (facts) => Object.assign(new World(), facts);
const only = (world, name) =>
  assert.deepEqual(
    [...new Set(world.pictures)],
    name ? [name] : [],
    "pictures of",
  );

/** A picture of it fails, and Nestor has noticed. */
async function fail(nestor, what, facts) {
  Object.assign(what, facts);
  for (let i = 0; i < 2; i++) {
    await nestor.clock.pass(6000);
    await nestor.picture();
  }
  assert.ok(nestor.now().blocked, "noticed");
}

/**
 * What "Reconnect" (or "Use it") does in every state, as in STATES.md: how it
 * gets there, then what is connected or said after the press.
 */
const SOUND = "nestor.meeting-tab";
const zoomApp = (name) => window(name, { appName: "zoom.us" });
const clicked = async (n, w) => {
  w.click(w.tabs[0]);
  await n.clock.pass(1000);
};
const closed = async (n, w) => {
  await press(n);
  w.closeTab(w.tabs[0]);
  await n.clock.pass(20_000);
};
const reconnects = {
  "nothing open": { said: /No Meet, Teams or Zoom call is open/ },
  "one open": { tabs: [A], kind: "tab" },
  "several open": { tabs: [A, B], said: /More than one meeting is open/ },
  "a tab and the app's own call": {
    tabs: ["zoom left"],
    windows: [zoomApp("zoom app")],
    said: /More than one meeting is open/,
  },
  "tab connected": {
    tabs: [A],
    sound: SOUND,
    reach: clicked,
    kind: "tab",
    hint: undefined,
    not: ["connect"],
  },
  "tab behind another": {
    tabs: [A],
    reach: async (n, w) => {
      await press(n);
      w.sight(w.tabs[0], "behind");
      await n.clock.pass(1000);
    },
    said: /Return to the meeting tab.*Extensions menu/,
    not: ["connect"],
  },
  "tab's pictures fail, the icon's only": {
    tabs: [A],
    reach: async (n, w) => {
      await clicked(n, w);
      await fail(n, w.tabs[0], { streamFails: true });
    },
    kind: "tab",
  },
  "tab's pictures fail, the icon's only, and it gives the sound": {
    tabs: [A],
    sound: SOUND,
    reach: async (n, w) => {
      await clicked(n, w);
      await fail(n, w.tabs[0], { streamFails: true });
    },
    said: /still hears the call.*choose Nestor in the Extensions menu/,
    hint: undefined,
    not: ["connect"],
    async then(n, w) {
      w.tabs[0].streamFails = false;
      await clicked(n, w);
      assert.equal(n.meeting.choices().soundHint, undefined);
      await shows(n, A);
    },
  },
  "tab's pictures fail in every way": {
    tabs: [A],
    reach: async (n, w) => {
      await clicked(n, w);
      await fail(n, w.tabs[0], { fails: "no-frame" });
    },
    said: /sent no picture/,
  },
  "tab's pictures fail in every way, its window is open": {
    tabs: [A],
    windows: [window(A)],
    reach: async (n, w) => {
      await clicked(n, w);
      await fail(n, w.tabs[0], { fails: "no-frame" });
    },
    kind: "window",
  },
  "tab's page keeps moving": {
    tabs: [A],
    sound: SOUND,
    reach: async (n, w) => {
      await clicked(n, w);
      await fail(n, w.tabs[0], { fails: "moved" });
    },
    said: /layout kept changing/,
    hint: undefined,
    not: ["connect"],
  },
  "tab's pictures fail, extension 0.3.0": {
    extension: "0.3.0",
    tabs: [A],
    reach: async (n, w) => {
      await clicked(n, w);
      await fail(n, w.tabs[0], { fails: "no-frame" });
    },
    said: /sent no picture/,
  },
  "tab lost a moment ago, open again": {
    tabs: [A],
    reach: async (n, w) => {
      await press(n);
      w.go(w.tabs[0], {});
      await n.clock.pass(100);
    },
    kind: "tab",
  },
  "tab gone": {
    tabs: [A],
    reach: closed,
    said: /No Meet, Teams or Zoom call is open/,
  },
  "tab gone, its window is open": {
    tabs: [A],
    windows: [window(A)],
    async reach(n, w) {
      await press(n);
      w.closeTab(w.tabs[0]);
      await n.clock.pass(100);
    },
    kind: "window",
  },
  "tab gone, another offered": {
    tabs: [A, B],
    async reach(n, w) {
      await clicked(n, w);
      w.closeTab(w.tabs[0]);
      await n.clock.pass(20_000);
      assert.ok(n.offer());
    },
    kind: "tab",
    shows: B,
  },
  "tab lost, only another open and not offered yet": {
    tabs: [A, B],
    async reach(n, w) {
      await clicked(n, w);
      w.closeTab(w.tabs[0]);
      await n.clock.pass(100);
    },
    said: /The meeting tab is gone/,
    then: (n) => void assert.ok(n.offer()?.another),
  },
  "tab lost, extension 0.3.0": {
    extension: "0.3.0",
    tabs: [A],
    reach: async (n, w) => {
      await clicked(n, w);
      w.go(w.tabs[0], {});
      await n.clock.pass(3000);
    },
    said: /Lost the meeting tab.*choose Nestor in the Extensions menu/,
  },
  "tab lost, browser closed": {
    tabs: [A],
    reach: async (n, w) => {
      await press(n);
      w.tabs.length = 0;
      w.quitBrowser();
      await n.clock.pass(20_000);
    },
    said: /No Meet, Teams or Zoom call is open/,
  },
  "window connected": {
    extension: null,
    windows: [window(A)],
    reach: (n) => press(n),
    kind: "window",
  },
  "window hidden": {
    extension: null,
    windows: [window(A)],
    async reach(n, w) {
      await press(n);
      w.windows[0].problem = "hidden";
      await n.clock.pass(3000);
    },
    said: /minimized/,
  },
  "window hidden, its tab is open": {
    extension: null,
    tabs: [A],
    windows: [window(A)],
    async reach(n, w) {
      await press(n);
      w.windows[0].problem = "hidden";
      w.extension = "new";
      await n.clock.pass(3000);
    },
    kind: "tab",
  },
  "window's pictures fail": {
    extension: null,
    windows: [zoomApp("zoom one")],
    async reach(n, w) {
      await press(n);
      await fail(n, w.windows[0], { problem: "unavailable" });
    },
    said: /Couldn’t take a picture of the meeting window/,
  },
  "window's pictures fail, another is open": {
    extension: null,
    windows: [zoomApp("zoom one")],
    async reach(n, w) {
      await press(n);
      await fail(n, w.windows[0], { problem: "unavailable" });
      w.windows.push(zoomApp("zoom two"));
    },
    said: /More than one meeting is open/,
  },
  "window without permission": {
    extension: null,
    windows: [window(A)],
    reach: (_, w) => void (w.permission = false),
    said: /isn’t allowed to see your screen/,
    async then(n, w) {
      w.permission = true;
      await press(n);
      await shows(n, A);
    },
  },
  "window closed": {
    extension: null,
    windows: [window(A)],
    async reach(n, w) {
      await press(n);
      w.windows[0].closed = true;
      await n.clock.pass(3000);
    },
    said: /No Meet, Teams or Zoom call is open/,
  },
  "window closed, its tab is open": {
    extension: null,
    tabs: [A],
    windows: [window(A)],
    async reach(n, w) {
      await press(n);
      w.windows[0].closed = true;
      w.extension = "new";
      await n.clock.pass(100);
    },
    kind: "tab",
  },
  "stand-in window": {
    tabs: [A],
    windows: [window(A)],
    async reach(n, w) {
      await press(n);
      w.closeTab(w.tabs[0]);
      await n.clock.pass(20_000);
      assert.equal(n.now().kind, "window");
    },
    kind: "window",
  },
  "a window that is no meeting": {
    tabs: [A],
    windows: [window("Notes")],
    async reach(n) {
      await n.choose("Notes");
      await n.clock.pass(3000);
    },
    kind: "tab",
  },
  "connecting already": {
    tabs: [A],
    reach: (n) => void n.meeting.tabAction("connect"),
    kind: "tab",
    once: "connect",
  },
};

const cases = {
  async "tab: offered, one press, connected"() {
    const w = world({ extension: "new", tabs: [tab(A)] });
    const n = await call(w);
    assert.equal(n.offer()?.title, "Google Meet");
    assert.deepEqual(w.pictures, [], "pictured before the press");
    await press(n);
    assert.equal(n.now().kind, "tab");
    await shows(n, A);
  },
  async "window: offered, one press, connected"() {
    const w = world({ windows: [window(A)] });
    const n = await call(w);
    assert.equal(n.offer()?.title, "Google Meet");
    assert.ok(
      !w.asked.includes("windows+permission"),
      "asked for permission by itself",
    );
    await press(n);
    assert.equal(n.now().kind, "window");
    await shows(n, A);
  },
  async "people join after Start"() {
    const w = world({ extension: "new" });
    const n = await call(w);
    assert.equal(n.offer(), null);
    await n.clock.pass(20_000);
    w.tabs = [tab(A)];
    await n.clock.pass(9000);
    assert.equal(n.offer()?.title, "Google Meet");
  },

  // Fault 1 of 22 December.
  async "fault 1: a lost tab never becomes another meeting"() {
    const one = tab(A);
    const w = world({
      extension: "new",
      tabs: [one],
      windows: [window("zoom")],
    });
    const n = await call(w);
    await press(n);
    w.quitBrowser();
    await n.clock.pass(2 * MIN);
    only(w, A);
    assert.ok(!n.connected());
    assert.match(n.said(), /can’t reach the browser/);
    assert.equal(n.offer()?.title, "Zoom");
    w.extension = "new";
    await n.clock.pass(9000);
    await shows(n, A);
    assert.equal(n.offer(), null);
  },
  async "fault 1: with another Meet in a tab and a window"() {
    const one = tab(A);
    const w = world({ extension: "new", tabs: [one] });
    const n = await call(w);
    await press(n);
    w.tabs.push(tab(B));
    w.windows = [window(B)];
    w.closeTab(one);
    await n.clock.pass(2 * MIN);
    only(w, A);
    assert.equal(n.offer()?.another, true);
    // Pressing it is the choice.
    await press(n);
    await shows(n, B);
  },

  // Fault 2.
  async "fault 2: two Meet tabs ask"() {
    const w = world({
      extension: "new",
      tabs: [tab(A), tab(B, { sight: "behind" })],
    });
    const n = await call(w);
    await press(n);
    assert.equal(n.now(), null);
    assert.match(n.said(), /More than one meeting is open/);
    assert.equal(n.meeting.choices().problem.fix, "choose-source");
    only(w);
  },
  async "two open meetings ask which one before anything is pressed"() {
    for (const facts of [
      { extension: "new", tabs: [tab(A), tab(B)] },
      { windows: [window(A), window(B)] },
    ]) {
      const w = world(facts);
      const n = await call(w);
      assert.match(n.said(), /More than one meeting is open/);
      assert.equal(n.meeting.choices().problem.fix, "choose-source");
      assert.equal(n.now(), null);
      only(w);
      n.clock.restore();
    }
  },
  async "a Teams page that isn't offered can still be chosen"() {
    const teams = "Chat | Microsoft Teams";
    const w = world({ windows: [window(teams)] });
    const n = await call(w);
    assert.equal(n.offer(), null);
    await n.choose(teams);
    await n.clock.pass(2000);
    await shows(n, teams);
    n.clock.restore();
  },
  async "Teams: its own pages are no meeting, and the window becomes one on joining"() {
    const joined = "Weekly sync | Microsoft Teams";
    for (const page of [
      "Meet | Microsoft Teams",
      "Meeting join | " + joined,
      "Chat | Meeting notes | Microsoft Teams",
      "(2) Calendar | Microsoft Teams - Google Chrome",
      "Microsoft Teams",
    ]) {
      const its = window(page, { pid: 7 });
      const small = window("", { pid: 7, floating: true });
      const w = world({ windows: [its, small] });
      const n = await call(w);
      assert.equal(n.offer(), null, page);
      await press(n);
      assert.match(n.said(), /No Meet, Teams or Zoom call is open/, page);
      Object.assign(its, { title: joined, name: joined });
      small.title = "Meeting compact view | " + joined;
      await n.clock.pass(20_000);
      assert.equal(n.offer()?.title, "Microsoft Teams", page);
      await press(n);
      await shows(n, joined);
      n.clock.restore();
    }
  },
  async "Teams: pages in another language are no meeting"() {
    const w = world({ windows: [window("Kalender | Microsoft Teams")] });
    const n = await call(w);
    assert.equal(n.offer(), null);
    n.clock.restore();
  },
  async "Teams: a call is found while the main window is minimised"() {
    const its = { pid: 8, appName: "Microsoft Teams" };
    const main = window("Chat | Microsoft Teams", { ...its, hidden: true });
    const sync = window("Weekly sync | Microsoft Teams", its);
    const n = await call(world({ windows: [main, sync] }));
    assert.equal(n.offer()?.title, "Microsoft Teams");
    await press(n);
    await shows(n, sync.title);
    n.clock.restore();
  },
  async "Teams: a call in the browser's window is found"() {
    for (const browser of [
      " - Google Chrome",
      " and 3 more pages - Personal - Microsoft Edge",
    ]) {
      const name = "Weekly call | Microsoft Teams" + browser;
      const n = await call(world({ windows: [window(name)] }));
      await press(n);
      await shows(n, name);
      n.clock.restore();
    }
  },
  async "Teams: one call in several windows is one, and the full one is used"() {
    const name = "Weekly sync | Microsoft Teams";
    const small = "Meeting compact view | " + name;
    const its = { pid: 7, appName: "Microsoft Teams" };
    for (const minimised of [false, true]) {
      const w = world({
        windows: [
          window(small, { ...its, floating: true }),
          window("Meet | Microsoft Teams", its),
          ...(minimised ? [] : [window(name, its)]),
        ],
      });
      const n = await call(w);
      assert.equal(n.offer()?.title, "Microsoft Teams");
      await press(n);
      const shown = minimised ? small : name;
      await shows(n, shown);
      only(w, shown);
      n.clock.restore();
    }
  },
  async "Teams: the shared screen in a window of its own is pictured while it is there"() {
    const its = { pid: 7, appName: "Microsoft Teams" };
    const name = "Weekly sync | Microsoft Teams";
    const shared = window("Shared content | " + name, its);
    const w = world({
      windows: [
        shared,
        window(name, its),
        window("Chat | Microsoft Teams", its),
      ],
    });
    const n = await call(w);
    await press(n);
    await shows(n, shared.title);
    // The sharing ends, the call goes on.
    w.windows = w.windows.filter((one) => one !== shared);
    await n.clock.pass(9000);
    await shows(n, name);
    w.windows.unshift(shared);
    await n.clock.pass(1000);
    await shows(n, shared.title);
    n.clock.restore();
  },
  async "Teams: the shared screen is seen while the call is minimised"() {
    const its = { pid: 7, appName: "Microsoft Teams" };
    const name = "Weekly sync | Microsoft Teams";
    const main = window(name, its);
    const shared = window("Shared content | " + name, its);
    const w = world({ windows: [main, window("Chat | Microsoft Teams", its)] });
    const n = await call(w);
    await press(n);
    Object.assign(main, { problem: "hidden", hidden: true });
    await n.clock.pass(9000);
    assert.match(n.said(), /minimized/);
    w.windows.unshift(shared);
    await n.clock.pass(9000);
    await shows(n, shared.title);
    assert.match(n.now().note, /sees only the shared screen/);
    assert.ok(n.now().sharing, "something is shared");
    w.windows = w.windows.filter((one) => one !== shared);
    await n.clock.pass(9000);
    assert.match(n.said(), /minimized/);
    Object.assign(main, { problem: undefined, hidden: false });
    await n.clock.pass(9000);
    await shows(n, name);
    assert.equal(n.now().note, undefined);
    n.clock.restore();
  },
  async "fault 4: a reason goes when it is no longer true"() {
    for (const mode of ["suggest", "manual"]) {
      const w = world({ extension: "new", tabs: [tab(A), tab(B)] });
      const n = await call(w, { mode });
      await press(n);
      assert.match(n.said(), /More than one meeting is open/);
      await n.clock.pass(20_000);
      assert.match(n.said(), /More than one meeting is open/, "still true");
      w.tabs.pop();
      await n.clock.pass(9000);
      assert.equal(n.said(), undefined);
      await press(n);
      await shows(n, A);
      n.clock.restore();
    }
  },
  async "fault 2: two Meet windows ask"() {
    const w = world({ windows: [window(A), window(B)] });
    const n = await call(w);
    await press(n);
    assert.match(n.said(), /More than one meeting is open/);
    only(w);
  },
  async "two tabs in one window: both are listed, and the chosen one is used"() {
    for (const name of [A, B]) {
      const w = world({
        extension: "new",
        tabs: [tab(A), tab(B, { sight: "behind" })],
        windows: [window(A)],
      });
      const n = await call(w);
      const listing = n.meeting.list();
      await n.clock.pass(30);
      const rows = await listing;
      assert.deepEqual(
        rows.map(({ title, tab: isTab, meeting }) => [title, isTab, meeting]),
        [
          [A, true, "Meet"],
          [B, true, "Meet"],
        ],
      );
      await n.choose(name, "tab");
      await n.clock.pass(500);
      const shown = w.tabs.find((one) => one.name === name);
      w.sight(shown, "showing");
      await n.clock.pass(5000);
      await shows(n, name);
      only(w, name);
    }
  },
  async "an older extension lists the windows only"() {
    const w = world({
      extension: "old",
      tabs: [tab(A), tab(B)],
      windows: [window(A)],
    });
    const n = await call(w);
    const listing = n.meeting.list();
    await n.clock.pass(30);
    assert.deepEqual(
      (await listing).map((row) => [row.tab, row.meeting]),
      [[undefined, "Meet"]],
    );
    only(w);
  },
  async "fault 2: a Meet tab and another Meet window ask"() {
    const w = world({
      extension: "new",
      tabs: [tab(A)],
      windows: [window(A), window(B)],
    });
    const n = await call(w);
    await press(n);
    assert.match(n.said() ?? "", /More than one meeting is open/);
    only(w);
  },
  async "fault 2: a Meet tab and a Zoom window ask when none was offered"() {
    const w = world({
      extension: "new",
      tabs: [tab(A)],
      windows: [window(A), window("zoom")],
    });
    const n = await call(w, { mode: "manual" });
    assert.equal(n.offer(), null);
    await press(n);
    assert.match(n.said() ?? "", /More than one meeting is open/);
    only(w);
  },
  async "one meeting in two tabs or windows is one"() {
    const w = world({
      extension: "new",
      tabs: [tab(A), tab(A)],
      windows: [window(A), window(A, { floating: true })],
    });
    const n = await call(w);
    await press(n);
    await shows(n, A);
  },

  // Fault 3.
  async "fault 3: a failed connection leaves nothing behind"() {
    const w = world({
      windows: [
        window(A, { problem: "unavailable" }),
        window(A, { problem: "unavailable" }),
      ],
    });
    const n = await call(w);
    await press(n);
    assert.ok(!n.now());
    const before = n.changes();
    const photos = w.asked.filter((what) => what === "photo").length;
    await n.clock.pass(MIN);
    assert.equal(n.changes(), before, "told the core of changes");
    assert.equal(
      w.asked.filter((what) => what === "photo").length,
      photos,
      "kept taking pictures",
    );
    assert.ok(n.clock.pending() <= 1, n.clock.pending() + " timers");
  },
  async "fault 3: pictures that keep failing change nothing for the core"() {
    const one = tab(A, { fails: "no-frame" });
    const w = world({ extension: "new", tabs: [one] });
    const n = await call(w);
    await press(n);
    const before = n.changes();
    await n.clock.pass(MIN);
    assert.equal(
      n.changes(),
      before,
      n.changes() - before + " interruptions in a minute",
    );
    one.fails = undefined;
    await n.clock.pass(6000);
    await shows(n, A);
  },

  // Fault 4.
  async "fault 4: the reason is the true one"() {
    for (const [problem, words] of [
      ["hidden", /minimized or on another desktop/],
      ["covered", /Another window hides the meeting/],
      ["changed", /shows something else/],
      ["unavailable", /Couldn’t take a picture of the meeting window/],
    ]) {
      const w = world({ windows: [window(A, { problem })] });
      const n = await call(w);
      await press(n);
      assert.match(n.said(), words);
      await n.clock.pass(20_000);
      assert.match(n.said(), words, "later");
      n.clock.restore();
    }
  },
  async "fault 4: no permission is said, and never asked for by itself"() {
    const w = world({ permission: false, windows: [window(A)] });
    const n = await call(w);
    await press(n);
    assert.match(n.said(), /Allow it in the privacy settings/);
    w.asked.length = 0;
    await n.clock.pass(MIN);
    assert.ok(!w.asked.includes("windows+permission"));
    assert.match(n.said(), /Allow it in the privacy settings/);
    w.permission = true;
    await press(n);
    await shows(n, A);
  },
  async "fault 4: the reason of a tab, in the status and in a failed picture"() {
    const one = tab(A);
    const w = world({ extension: "new", tabs: [one] });
    const n = await call(w);
    await press(n);
    for (const [sight, words] of [
      ["behind", /Return to the meeting tab.*Extensions menu/],
      ["covered", /Another window or desktop hides/],
    ]) {
      w.sight(one, sight);
      await n.clock.pass(100);
      assert.match(n.said(), words);
      assert.match((await n.picture()).message, words);
      w.sight(one, "showing");
      await n.clock.pass(1000);
      await shows(n, A);
    }
    one.fails = "loading";
    assert.match((await n.picture()).message, /still loading/);
    await n.clock.pass(6000);
    assert.match(n.said(), /still loading/);
  },

  async "tab reloaded: back within three seconds, nothing offered"() {
    const one = tab(A);
    const w = world({ extension: "new", tabs: [one] });
    const n = await call(w);
    await press(n);
    n.events.length = 0;
    w.closeTab(one);
    await n.clock.pass(900);
    assert.match(n.said(), /reconnecting/);
    w.tabs = [one];
    await n.clock.pass(2100);
    await shows(n, A);
    assert.ok(!n.events.some(({ options }) => options?.offer));
  },
  async "tab closed for minutes and opened again"() {
    const one = tab(A);
    const w = world({ extension: "new", tabs: [one] });
    const n = await call(w);
    await press(n);
    w.closeTab(one);
    await n.clock.pass(3 * MIN);
    assert.match(n.said(), /meeting tab is gone/);
    w.tabs = [tab(A)];
    await n.clock.pass(7000);
    await shows(n, A);
  },
  async "lost a second time: the same again, from the start"() {
    const one = tab(A);
    const w = world({ extension: "new", tabs: [one] });
    const n = await call(w);
    await press(n);
    for (let time = 1; time <= 3; time++) {
      w.closeTab(one);
      w.tabs = [tab(B)];
      await n.clock.pass(500);
      assert.match(n.said(), /reconnecting/, `time ${time}`);
      assert.equal(n.offer(), null, `time ${time}`);
      await n.clock.pass(20_000);
      assert.match(n.said(), /tab is gone/);
      assert.equal(n.offer().another, true);
      // A press that finds nothing leaves no old reason for the next time.
      if (time === 2) w.tabs = [];
      await n.clock.pass(9000);
      if (time === 2) await press(n);
      w.tabs = [one];
      await n.clock.pass(9000);
      await shows(n, A);
    }
  },
  async "browser restarted after 25 s"() {
    const w = world({ extension: "new", tabs: [tab(A)] });
    const n = await call(w);
    await press(n);
    const { tabs } = w;
    w.quitBrowser();
    await n.clock.pass(25_000);
    assert.match(n.said(), /can’t reach the browser/);
    w.extension = "new";
    w.tabs = tabs.map((old) => ({ ...old, id: "new" + old.id }));
    await n.clock.pass(7000);
    await shows(n, A);
  },
  async "extension removed: the same meeting's window stands in and says so"() {
    const w = world({
      extension: "new",
      tabs: [tab(A)],
      windows: [window("zoom"), window(A)],
    });
    const n = await call(w);
    await press(n);
    w.quitBrowser();
    await n.clock.pass(5000);
    assert.match(n.said(), /reconnecting/);
    await n.clock.pass(9000);
    assert.equal(n.now().kind, "window");
    assert.match(n.now().note, /looks at its window instead/);
    await shows(n, A);
    w.extension = "new";
    await n.clock.pass(9000);
    assert.equal(n.now().kind, "tab");
    assert.equal(n.now().note, undefined);
    await shows(n, A);
  },
  async "a tab whose pictures fail gives way to its window, by a press only"() {
    const w = world({
      extension: "new",
      tabs: [tab(A, { fails: "silent" })],
      windows: [window(A)],
    });
    const n = await call(w);
    await press(n, 12_000);
    assert.equal(n.now().kind, "window");
    assert.match(n.now().note, /looks at its window instead/);
    await n.clock.pass(MIN);
    assert.equal(
      n.now().kind,
      "window",
      "went back to the tab that doesn't work",
    );
    await shows(n, A);
  },
  async "window minimised and back"() {
    const one = window(A);
    const w = world({ windows: [one] });
    const n = await call(w);
    await press(n);
    one.problem = "hidden";
    await n.clock.pass(1000);
    assert.match(n.said(), /minimized/);
    w.pictures.length = 0;
    await n.clock.pass(MIN);
    only(w);
    one.problem = undefined;
    await n.clock.pass(3000);
    await shows(n, A);
  },
  async "window closed, the same meeting opened again"() {
    const one = window(A);
    const w = world({ windows: [one, window(B)] });
    const n = await call(w);
    w.windows.pop();
    await press(n);
    w.windows.push(window(B));
    one.closed = true;
    await n.clock.pass(MIN);
    assert.match(n.said(), /window closed/);
    only(w, A);
    w.windows.push(window(A));
    await n.clock.pass(9000);
    await shows(n, A);
  },
  async "Zoom window closed: another is offered, never taken"() {
    const one = window("zoom one");
    const w = world({ windows: [one] });
    const n = await call(w);
    await press(n);
    one.closed = true;
    w.windows.push(window("zoom two"));
    await n.clock.pass(MIN);
    only(w, "zoom one");
    assert.ok(!n.connected());
    await press(n);
    await shows(n, "zoom two");
  },

  async "a late tab doesn't replace the window they chose"() {
    const one = tab(A);
    const w = world({
      extension: "new",
      tabs: [one],
      windows: [window("zoom")],
    });
    const n = await call(w);
    await press(n);
    w.closeTab(one);
    one.slow = 3000;
    w.tabs = [one];
    await n.clock.pass(1000);
    await n.choose("Zoom");
    await n.clock.pass(20_000);
    await shows(n, "zoom");
  },
  async "the window around a tab is listed only while that tab gives no picture"() {
    const one = tab(A);
    const w = world({ extension: "new", tabs: [one], windows: [window(A)] });
    const n = await call(w);
    const listed = async () => {
      const listing = n.meeting.list();
      await n.clock.pass(30);
      return (await listing).map((row) => (row.tab ? "tab" : "window"));
    };
    assert.deepEqual(await listed(), ["tab"]);
    await press(n);
    assert.equal(n.now().kind, "tab");
    assert.deepEqual(await listed(), ["tab"]);
    await fail(n, one, { fails: "no-frame" });
    assert.deepEqual(await listed(), ["tab", "window"]);
    await n.choose(A);
    await n.clock.pass(20_000);
    assert.equal(n.now().kind, "window");
    w.quitBrowser();
    await n.clock.pass(9000);
    assert.deepEqual(await listed(), ["window"]);
  },
  async "another meeting's window is never taken for a listed tab"() {
    const teams = "Meeting | Microsoft Teams";
    const w = world({
      extension: "new",
      tabs: [tab(A), tab(teams), tab("Meet")],
      windows: [
        window(B),
        window(teams, { appName: "Microsoft Teams" }),
        window(teams, {
          title: teams + " - Google Chrome",
          appName: "Google Chrome",
        }),
        window("Meeting notes", { appName: "Notes" }),
      ],
    });
    const n = await call(w);
    const listing = n.meeting.list();
    await n.clock.pass(30);
    assert.deepEqual(
      (await listing).filter((row) => !row.tab).map((row) => row.title),
      [window(B).title, teams, "Meeting notes"],
    );
  },
  async "a window chosen before the browser connected becomes its tab"() {
    const w = world({ windows: [window(A)] });
    const n = await call(w);
    await n.choose(A);
    await n.clock.pass(5000);
    await shows(n, A);
    Object.assign(w, { extension: "new", tabs: [tab(A)] });
    await n.clock.pass(9000);
    assert.equal(n.now().kind, "tab");
  },
  async "call source changed to the tab: the same meeting again"() {
    const w = world({ extension: "new", tabs: [tab(A)] });
    const n = await call(w);
    await press(n);
    w.tabs.push(tab("zoom"));
    n.heard("nestor.meeting-tab");
    await n.clock.pass(9000);
    only(w, A);
    await shows(n, A);
    assert.match(
      n.meeting.choices().soundHint,
      /open the meeting tab and choose Nestor in the browser’s Extensions menu/,
    );
    w.click(w.tabs[0]);
    await n.clock.pass(1000);
    assert.equal(n.meeting.choices().soundHint, undefined);
    await shows(n, A);
  },
  async "call source changed while paused: back after resuming"() {
    const w = world({ extension: "new", tabs: [tab(A)] });
    const n = await call(w);
    await press(n);
    n.session("paused");
    n.heard("nestor.meeting-tab");
    await n.clock.pass(5000);
    n.session("active");
    await n.clock.pass(3000);
    await shows(n, A);
  },
  async "a Reconnect that finds nothing doesn't forget the meeting"() {
    const one = tab(A);
    const w = world({ extension: "new", tabs: [one] });
    const n = await call(w);
    await press(n);
    w.closeTab(one);
    await n.clock.pass(20_000);
    await press(n);
    assert.ok(n.said());
    w.tabs = [one];
    await n.clock.pass(9000);
    await shows(n, A);
  },

  async "a press ended by a pause leaves no dead tab"() {
    const one = tab(A);
    const w = world({ extension: "new", tabs: [one] });
    const n = await call(w);
    await press(n);
    one.fails = "no-frame";
    await n.clock.pass(9000);
    one.slow = 300;
    void n.meeting.tabAction("connect");
    await n.clock.pass(100);
    n.session("paused");
    await n.clock.pass(3000);
    one.fails = undefined;
    n.session("active");
    await n.clock.pass(3000);
    await shows(n, A);
  },
  async "toolbar click connects, any time"() {
    const w = world({
      extension: "new",
      tabs: [tab(A), tab(B, { sight: "behind" })],
    });
    const n = await call(w, { mode: "manual" });
    w.click(w.tabs[1]);
    await n.clock.pass(1000);
    await shows(n, B);
    // And in the middle of a press.
    const pressed = n.meeting.tabAction("connect");
    await n.clock.pass(45);
    w.click(w.tabs[0]);
    await n.clock.pass(9000);
    await pressed;
    await shows(n, A);
    assert.equal(n.meeting.choices().connecting, false);
  },
  async "an old extension is never asked for the lost meeting"() {
    const one = tab(A);
    const w = world({ extension: "old", tabs: [one] });
    const n = await call(w);
    await press(n);
    await shows(n, A);
    assert.match(n.now().note, /out of date/);
    w.closeTab(one);
    w.tabs = [tab(B)];
    await n.clock.pass(MIN);
    only(w, A);
    w.tabs = [one];
    await press(n);
    await shows(n, A);
  },

  async "a meeting with pictures enabled stays visible across reconnects"() {
    const one = tab(A);
    const w = world({ extension: "new", tabs: [one], windows: [window(A)] });
    const n = await call(w);
    await press(n);
    await shows(n, A);
    // Reloaded, the browser gone, its window instead, the tab again, the sound changed.
    w.closeTab(one);
    w.tabs = [one];
    await n.clock.pass(3000);
    w.quitBrowser();
    await n.clock.pass(20_000);
    assert.equal(n.now().kind, "window");
    w.extension = "new";
    await n.clock.pass(9000);
    assert.equal(n.now().kind, "tab");
    n.heard("nestor.meeting-tab");
    await n.clock.pass(9000);
    await shows(n, A);
    n.session("paused");
    n.session("active");
    await n.clock.pass(3000);
    await shows(n, A);
    w.click(one);
    await n.clock.pass(1000);
    assert.equal(n.now().kind, "tab");
    assert.equal(n.meeting.choices().soundHint, undefined);
    await shows(n, A);
    const other = tab(B);
    w.tabs.push(other);
    w.click(other);
    await n.clock.pass(1000);
    await shows(n, B);
    await n.choose(A, "tab");
    await n.clock.pass(1000);
    await shows(n, A);
  },
  async "choosing a meeting and reconnecting respect the picture opt-out"() {
    const one = tab(A);
    const w = world({ extension: "new", tabs: [one], windows: [window(B)] });
    const n = await call(w, { pictures: false });
    assert.equal(n.offer(), null);
    w.click(one);
    await n.clock.pass(1000);
    assert.equal(n.now().kind, "tab");
    n.heard("nestor.meeting-tab");
    n.session("paused");
    n.session("active");
    await n.clock.pass(9000);
    assert.equal(n.now().kind, "tab");
    await n.choose(B);
    await n.clock.pass(1000);
    assert.equal(n.now().kind, "window");
    await n.choose(A, "tab");
    await n.clock.pass(1000);
    assert.equal(n.now().kind, "tab");
    only(w, null);
  },
  async "a press that connects nothing takes no pictures"() {
    const w = world({ windows: [window(A), window(B)] });
    const n = await call(w, { pictures: false });
    await press(n);
    only(w, null);
  },
  // 9.
  async "a pause ends connecting"() {
    const one = tab(A, { slow: 5000 });
    const w = world({ extension: "new", tabs: [one] });
    const n = await call(w);
    void n.meeting.tabAction("connect");
    await n.clock.pass(2000);
    assert.equal(n.meeting.choices().connecting, true);
    n.session("paused");
    assert.equal(n.meeting.choices().connecting, false);
    await n.clock.pass(9000);
    assert.equal(n.now(), null, "connected while paused");
    n.session("active");
    await n.clock.pass(9000);
    assert.equal(n.offer()?.title, "Google Meet");
    one.slow = 60;
    await press(n);
    await shows(n, A);
  },
  // 10.
  async "a window chosen during a search ends it"() {
    for (const tabs of [[], [tab(A, { slow: 4000 })], [tab(B), tab(B)]]) {
      const w = world({
        extension: "new",
        tabs,
        windows: [window(A), window("zoom")],
      });
      const n = await call(w);
      const pressed = n.meeting.tabAction("connect");
      await n.choose("Zoom");
      await n.clock.pass(20_000);
      await pressed;
      await shows(n, "zoom");
      assert.equal(n.meeting.choices().connecting, false);
      n.clock.restore();
    }
  },
  async "a picture on its way is thrown away when they choose another meeting"() {
    for (const wait of [1, 15, 35]) {
      const w = world({
        extension: "new",
        tabs: [tab(A)],
        windows: [window("zoom")],
      });
      const n = await call(w);
      await press(n);
      const listing = n.meeting.list();
      await n.clock.pass(30);
      const row = (await listing).find((one) => !one.tab);
      const picture = n.meeting.capture().then(shownIn, () => "none");
      await n.clock.pass(wait);
      n.meeting.select(row.token);
      await n.clock.pass(4000);
      assert.equal(await picture, "none");
      await shows(n, "zoom");
      n.clock.restore();
    }
  },
  async "a click just before another choice doesn't win"() {
    const one = tab(A);
    const w = world({
      extension: "new",
      tabs: [one],
      windows: [window("zoom")],
    });
    const n = await call(w);
    const listing = n.meeting.list();
    await n.clock.pass(30);
    const row = (await listing).find((one) => !one.tab);
    w.click(one);
    await n.clock.pass(55);
    n.meeting.select(row.token);
    await n.clock.pass(9000);
    await shows(n, "zoom");
    only(w, "zoom");
  },
  // 16.
  async "extension 0.3.0: the icon works minutes into the call, and the hint goes"() {
    const one = tab(A);
    const w = world({ extension: "0.3.0", tabs: [one] });
    const n = await call(w, { sound: "nestor.meeting-tab" });
    await n.clock.pass(5 * MIN);
    assert.match(
      n.meeting.choices().soundHint,
      /open the meeting tab and choose Nestor in the browser’s Extensions menu/,
    );
    w.click(one);
    await n.clock.pass(1000);
    await shows(n, A);
    assert.equal(n.meeting.choices().soundHint, undefined);
    await n.clock.pass(5 * MIN);
    await shows(n, A);
    n.session("paused");
    await n.clock.pass(5 * MIN);
    n.session("active");
    await n.clock.pass(2000);
    await shows(n, A);
  },
  async "extension 0.3.0: Use it says what to do, a click connects"() {
    const one = tab(A);
    const w = world({ extension: "0.3.0", tabs: [one] });
    const n = await call(w);
    await press(n);
    assert.match(n.said(), /Reload Nestor Browser Companion/);
    w.click(one);
    await n.clock.pass(1000);
    await shows(n, A);
    n.meeting.select(null);
    await n.clock.pass(9000);
    assert.equal(w.current, undefined, "the browser still holds the tab");
  },
  // Suspected 4.
  async "call source changed: a Zoom tab is known by its place"() {
    const w = world({ extension: "new", tabs: [tab("zoom one")] });
    const n = await call(w);
    await press(n);
    w.tabs.push(tab("zoom two"));
    n.heard("nestor.meeting-tab");
    await n.clock.pass(9000);
    await shows(n, "zoom one");
    only(w, "zoom one");
  },

  // code-review/REPORT-2.md, "Meeting rewrite".
  async "M1: a tab whose address loses the meeting comes back"() {
    for (const app of ["teams one", "zoom one"]) {
      const one = tab(app);
      const w = world({ extension: "new", tabs: [one] });
      const n = await call(w);
      await press(n);
      w.go(one, { nameless: true });
      await n.clock.pass(3000);
      await shows(n, app);
      // It is still known by its name, so another in that tab isn't taken.
      w.go(one, { nameless: false, name: app + " other" });
      await n.clock.pass(MIN);
      only(w, app);
      w.go(one, { name: app });
      await n.clock.pass(9000);
      await shows(n, app);
      n.clock.restore();
    }
  },
  async "M2: another Zoom or Teams call can be accepted"() {
    for (const app of ["zoom", "teams"])
      for (const next of ["tab", "window"]) {
        const one = tab(app + " one");
        const w = world({ extension: "new", tabs: [one] });
        const n = await call(w);
        await press(n);
        w.closeTab(one);
        const title = "Meeting | Microsoft Teams";
        if (next === "tab") w.tabs.push(tab(app + " two"));
        else
          w.windows.push(
            window(app + " two", app === "teams" ? { title } : {}),
          );
        await n.clock.pass(20_000);
        only(w, app + " one");
        assert.ok(n.offer(), "offered");
        // "Reconnect" would take the other one.
        assert.equal(n.now().blocked.fix, "choose-source");
        await press(n);
        await shows(n, app + " two");
        n.clock.restore();
      }
  },
  async "M3: a click on the icon while a press looks at windows wins"() {
    for (const at of [200, 400, 500, 600, 700, 800]) {
      const w = world({ extension: "new", tabs: [tab(A)], helper: 300 });
      const n = await call(w, { sound: "nestor.meeting-tab" });
      await n.clock.pass(3000);
      const pressed = n.meeting.tabAction("connect");
      await n.clock.pass(at);
      const other = tab("zoom one");
      w.tabs.push(other);
      w.click(other);
      await n.clock.pass(80);
      n.events.length = 0;
      await n.clock.pass(9000);
      await pressed;
      await shows(n, "zoom one");
      assert.equal(n.meeting.choices().soundHint, undefined, `at ${at}`);
      const said = n.events.map(({ meeting }) => meeting?.blocked?.message);
      assert.ok(!said.some(Boolean), `at ${at}: ${said.join()}`);
      n.clock.restore();
    }
  },
  async "M4: a press that fails says why, also while something is connected"() {
    const one = window("zoom one", { problem: "unavailable" });
    const w = world({ windows: [one] });
    const n = await call(w);
    await n.choose("Zoom");
    await n.clock.pass(3000);
    assert.match(n.said(), /Couldn’t take a picture/);
    w.windows.push(window("zoom two"));
    await press(n);
    assert.match(n.now().blocked.message, /More than one meeting is open/);
    await n.clock.pass(20_000);
    assert.match(n.now().blocked.message, /More than one/, "still true");
    w.windows.pop();
    await n.clock.pass(9000);
    assert.match(n.now().blocked.message, /Couldn’t take a picture/);
    one.problem = undefined;
    await n.clock.pass(6000);
    await shows(n, "zoom one");
  },
  async "M4: a window that is no meeting, then Find my meeting"() {
    const w = world({ windows: [window("Notes")] });
    const n = await call(w);
    await n.choose("Notes");
    await n.clock.pass(3000);
    await press(n);
    assert.match(n.said(), /No Meet, Teams or Zoom call is open/);
    await shows(n, "Notes");
    w.windows.push(window(A));
    await press(n);
    await shows(n, A);
  },
  async "M5: something that listens fails: the meeting is connected all the same"() {
    const one = tab(A);
    const w = world({ extension: "new", tabs: [one] });
    const n = await call(w);
    nestorFails = true;
    w.click(one);
    await n.clock.pass(3000);
    await shows(n, A);
    assert.ok(n.changes() > 0);
    w.go(one, {});
    await n.clock.pass(3000);
    await shows(n, A);
    w.tabs.push(tab(B));
    w.closeTab(one);
    await n.clock.pass(20_000);
    await press(n);
    assert.equal(n.meeting.choices().connecting, false);
    await shows(n, B);
  },
  async "M6: the sound hint says only what is known"() {
    const hints = (n) =>
      n.events
        .filter(({ options }) => options)
        .map(({ options }) => options.soundHint)
        .filter((hint, i, all) => hint !== all[i - 1]);
    for (const helper of [0, 300]) {
      const one = tab(A);
      const w = world({ extension: "new", tabs: [one], helper });
      const n = await call(w, { sound: "nestor.meeting-tab" });
      for (const hint of hints(n).filter(Boolean))
        assert.match(
          hint,
          /open the meeting tab and choose Nestor in the browser’s Extensions menu/,
        );
      w.click(one);
      await n.clock.pass(1000);
      n.events.length = 0;
      w.quitBrowser();
      await n.clock.pass(10_000);
      assert.match(n.meeting.choices().soundHint, /browser is closed/);
      for (const hint of hints(n).filter(Boolean))
        assert.match(hint, /browser is closed/);
      n.clock.restore();
    }
    const n = await call(world({ browser: null }), {
      sound: "nestor.meeting-tab",
    });
    assert.match(
      n.meeting.choices().soundHint,
      /Settings → Audio and choose Set up extension/,
    );
  },
  async "M9: a window they chose stays while its tab shows nothing"() {
    for (const facts of [{ sight: "behind" }, { fails: "no-frame" }]) {
      const w = world({
        extension: "new",
        tabs: [tab(A, facts)],
        windows: [window(A)],
      });
      const n = await call(w);
      await press(n);
      await n.choose(A);
      n.events.length = 0;
      await n.clock.pass(MIN);
      assert.equal(n.now().kind, "window");
      await shows(n, A);
      const said = n.events.map(({ meeting }) => meeting?.blocked?.message);
      assert.ok(!said.some(Boolean), said.join());
      n.clock.restore();
    }
  },
  async "M10: Reconnect on a tab whose pictures work again keeps the sound"() {
    const one = tab(A);
    const w = world({ extension: "new", tabs: [one], windows: [window(A)] });
    const n = await call(w, { sound: "nestor.meeting-tab" });
    w.click(one);
    await n.clock.pass(1000);
    await fail(n, one, { fails: "no-frame" });
    one.fails = undefined;
    await press(n);
    await shows(n, A);
    assert.equal(n.meeting.choices().soundHint, undefined);
  },
  async "M11: extension 0.3.0 says at once that it needs a click"() {
    const one = tab(A);
    const w = world({ extension: "0.3.0", tabs: [one] });
    const n = await call(w);
    w.click(one);
    await n.clock.pass(1000);
    await shows(n, A);
    w.go(one, {});
    await n.clock.pass(200);
    assert.match(
      n.said(),
      /Lost the meeting tab.*choose Nestor in the Extensions menu/,
    );
    await n.clock.pass(MIN);
    assert.match(
      n.said(),
      /Lost the meeting tab.*choose Nestor in the Extensions menu/,
    );
    w.click(one);
    await n.clock.pass(1000);
    await shows(n, A);
    w.closeTab(one);
    await n.clock.pass(30_000);
    assert.match(n.said(), /meeting tab is gone/);
  },
  async "N1: a failed press hides no newer reason"() {
    const one = window("zoom one");
    const w = world({ windows: [one] });
    const n = await call(w);
    await press(n);
    await fail(n, one, { problem: "unavailable" });
    w.windows.push(window("zoom two"));
    await press(n);
    assert.match(n.said(), /More than one meeting is open/);
    one.problem = "hidden";
    await n.clock.pass(3000);
    assert.match(n.said(), /minimized/);
    one.problem = undefined;
    await n.clock.pass(9000);
    await shows(n, "zoom one");
    one.problem = "covered";
    await n.clock.pass(9000);
    assert.match(n.said(), /Another window hides the meeting/);
    // Also when a press fails while that is the reason.
    await press(n);
    assert.match(n.said(), /Another window hides the meeting/);
    only(w, "zoom one");
  },
  async "N3: the tab is tried again once the chosen window can't be seen"() {
    const one = tab(A, { sight: "behind" });
    const its = window(A);
    const w = world({ extension: "new", tabs: [one], windows: [its] });
    const n = await call(w);
    await press(n);
    await n.choose(A);
    await n.clock.pass(20_000);
    w.sight(one, "showing");
    w.asked.length = 0;
    await n.clock.pass(MIN);
    assert.equal(n.now().kind, "window", "it works, so it stays");
    assert.ok(!w.asked.includes("connect"));
    its.problem = "covered";
    await n.clock.pass(12_000);
    assert.equal(n.now().kind, "tab");
    await shows(n, A);
  },
  async "M7: a Zoom or Teams tab beside a call in the app itself: they choose"() {
    const titles = { zoom: "Zoom Meeting", teams: "Meeting | Microsoft Teams" };
    const apps = { zoom: "zoom.us", teams: "Microsoft Teams" };
    for (const app of ["zoom", "teams"]) {
      const inApp = window(app + " app", {
        title: titles[app],
        appName: apps[app],
      });
      const w = world({
        extension: "new",
        tabs: [tab(app + " left")],
        windows: [inApp],
      });
      const n = await call(w);
      await press(n);
      assert.match(n.said(), /More than one meeting is open/);
      assert.deepEqual(w.pictures, []);
      await n.choose(titles[app]);
      await n.clock.pass(30_000);
      await shows(n, app + " app");
      only(w, app + " app");
      n.clock.restore();
    }
  },
  async "M7: the browser's own window of that call is no second meeting"() {
    for (const own of [
      { appName: "Google Chrome", appId: "com.google.Chrome" },
      // Teams or Zoom installed from the browser is still a tab of it.
      { appName: "Zoom", appId: "com.google.Chrome.app.abcdef" },
    ]) {
      const w = world({
        extension: "new",
        tabs: [tab("zoom one")],
        windows: [window("zoom one", own)],
      });
      const n = await call(w);
      await press(n);
      assert.equal(n.now()?.kind, "tab", n.said());
      await shows(n, "zoom one");
      n.clock.restore();
    }
  },
  async "M7: they leave the web call and join in the app"() {
    const one = tab("zoom one");
    const w = world({ extension: "new", tabs: [one] });
    const n = await call(w);
    await press(n);
    await n.clock.pass(3000);
    w.pictures.length = 0;
    w.windows.push(window("zoom app", { appName: "zoom.us" }));
    w.go(one, { left: true });
    await n.clock.pass(MIN);
    only(w, undefined);
    await press(n);
    await shows(n, "zoom app");
    only(w, "zoom app");
  },
  async "N4: a tab comes back whatever other windows are open"() {
    const goes = {
      reload: (w, one) => w.go(one, {}),
      restart: async (w, one, n) => {
        w.quitBrowser();
        await n.clock.pass(3000);
        w.extension = "new";
      },
      sound: (w, one, n) => n.heard("com.example.other"),
    };
    for (const go of Object.values(goes))
      for (const icon of [true, false])
        for (const early of [true, false]) {
          const one = tab("teams web");
          const inApp = window("teams app", {
            title: "Weekly meeting | Microsoft Teams",
            appName: "Microsoft Teams",
          });
          const w = world({ extension: "new", tabs: [one] });
          const n = await call(w, { sound: SOUND });
          if (icon) w.click(one);
          else await press(n);
          await n.clock.pass(3000);
          if (early) w.windows.push(inApp);
          await n.clock.pass(9000);
          await go(w, one, n);
          if (!early) w.windows.push(inApp);
          await n.clock.pass(20_000);
          await shows(n, "teams web");
          only(w, "teams web");
          n.clock.restore();
        }
  },
  async "N5: Reconnect on the app's window never goes to the page they left"() {
    for (const problem of ["covered", "unavailable"]) {
      const its = window("zoom app", { appName: "zoom.us" });
      const w = world({ extension: "new", tabs: [tab("zoom left")] });
      const n = await call(w);
      await press(n);
      w.windows.push(its);
      await n.clock.pass(9000);
      await n.choose("Zoom Meeting");
      await n.clock.pass(9000);
      await fail(n, its, { problem });
      w.pictures.length = 0;
      await press(n);
      assert.equal(n.now().kind, "window");
      its.problem = undefined;
      await n.clock.pass(9000);
      await shows(n, "zoom app");
      only(w, "zoom app");
      n.clock.restore();
    }
  },
  async "another browser is paired during the call: the line moves with it"() {
    const one = tab(A);
    const w = world({ extension: "new", tabs: [one] });
    const n = await call(w);
    await press(n);
    const { line } = w;
    w.browser = "c";
    await n.clock.pass(9000);
    assert.notEqual(w.line, line);
    await n.clock.pass(3000);
    await shows(n, A);
  },
  async "the call sound changes during a press: the press goes on"() {
    const w = world({ extension: "new", tabs: [tab(A, { slow: 1500 })] });
    const n = await call(w);
    const pressed = n.meeting.tabAction("connect");
    await n.clock.pass(500);
    n.heard("nestor.meeting-tab");
    await n.clock.pass(9000);
    await pressed;
    await shows(n, A);
    assert.equal(n.meeting.choices().connecting, false);
  },
  async "somebody starts sharing during a test picture: no reason is made up"() {
    const w = world({ windows: [window(A)] });
    const n = await call(w);
    await n.choose(A);
    n.events.length = 0;
    w.helper = 300;
    n.meeting.source.reset();
    void n.meeting.source.check();
    await n.clock.pass(100);
    n.meeting.source.reset();
    await n.clock.pass(3000);
    const said = n.events.map(({ meeting }) => meeting?.blocked?.message);
    assert.ok(!said.some(Boolean), said.join());
    assert.ok(n.connected());
  },

  async "pause stops everything, resume goes on"() {
    const w = world({ extension: "new", tabs: [tab(A)] });
    const n = await call(w);
    await press(n);
    n.session("paused");
    await n.clock.pass(3000);
    w.asked.length = 0;
    await n.clock.pass(MIN);
    assert.deepEqual(w.asked, []);
    assert.equal(n.clock.pending(), 0, "timers");
    n.session("active");
    await n.clock.pass(1000);
    await shows(n, A);
  },
  async "pause with a lost tab: nothing runs and nothing pretends to"() {
    const one = tab(A);
    const w = world({ extension: "new", tabs: [one] });
    const n = await call(w);
    await press(n);
    w.closeTab(one);
    n.session("paused");
    await n.clock.pass(1000);
    w.asked.length = 0;
    await n.clock.pass(MIN);
    assert.equal(n.clock.pending(), 0, "timers");
    assert.doesNotMatch(n.said(), /is reconnecting/);
    w.tabs = [one];
    n.session("active");
    await n.clock.pass(2000);
    await shows(n, A);
  },
  async "End stops everything, in every state"() {
    const one = tab(A);
    const states = {
      nothing: () => undefined,
      connected: (n) => press(n),
      connecting: (n) => void n.meeting.tabAction("connect"),
      lost: async (n, w) => (await press(n), w.closeTab(one)),
      "line opening": () => undefined,
    };
    for (const [name, reach] of Object.entries(states)) {
      const w = world({ extension: "new", tabs: [one], windows: [window(A)] });
      const n = await call(w);
      await reach(n, w);
      n.session(null);
      await n.clock.pass(7000);
      assert.equal(n.now(), null, name);
      assert.deepEqual(
        n.meeting.choices(),
        { offer: null, connecting: false },
        name,
      );
      w.asked.length = 0;
      w.tabs = [one];
      await n.clock.pass(MIN);
      assert.deepEqual(w.asked, [], name);
      assert.equal(n.clock.pending(), 0, name + ": timers");
      assert.equal(w.line, undefined, name + ": line to the browser");
      n.clock.restore();
    }
  },
  async "Stop using it: nothing is asked again in this call"() {
    const w = world({ extension: "new", tabs: [tab(A)] });
    const n = await call(w);
    await press(n);
    n.meeting.select(null);
    await n.clock.pass(MIN);
    assert.equal(n.now(), null);
    assert.equal(n.offer(), null);
    only(w, A);
  },

  // The next call: a yes from the call before counts only for that meeting,
  // while they are in it and no other can be meant.
  async "next call: connected again only when nothing else can be meant"() {
    const joined = () => tab(A);
    const left = () => tab(A, { out: true });
    const again = {
      "in it": { tabs: [joined()] },
      "in it, its window in front": { tabs: [joined()], windows: [window(A)] },
      "in two tabs, one of them left": { tabs: [left(), joined()] },
      "in two windows": {
        tabs: [joined()],
        windows: [window(A), window(A)],
      },
    };
    const asks = {
      left: { tabs: [left()] },
      "left, the next is open": { tabs: [left(), tab(B)] },
      "in it, another tab": { tabs: [joined(), tab(B)] },
      "in it, a Teams call": { tabs: [joined(), tab("teams one")] },
      "in it, another browser": { tabs: [joined()], windows: [window(B)] },
      "in it, a window without a code": {
        tabs: [joined()],
        windows: [{ ...window("Weekly"), title: "Meet - Weekly - Safari" }],
      },
      "in it, the Zoom app": {
        tabs: [joined()],
        windows: [zoomApp("zoom app")],
      },
      "in it, may not look at windows": { tabs: [joined()], permission: false },
      "only its window": { windows: [window(A)] },
      "only the next": { tabs: [tab(B)] },
    };
    for (const [name, facts] of Object.entries({ ...again, ...asks })) {
      const { n, w } = await nextCall(facts);
      if (name in again) {
        assert.ok(n.connected(), name);
        only(w, A);
      } else {
        assert.equal(n.now(), null, name + ": connected by itself");
        assert.ok(n.offer(), name + ": not asked");
        only(w);
      }
      n.clock.restore();
    }
  },
  async "next call: Manual connects nothing by itself"() {
    const { n, w } = await nextCall({ tabs: [tab(A)] }, { mode: "manual" });
    assert.equal(n.now(), null);
    only(w);
  },
  async "next call: started before the next meeting, which is then asked about"() {
    const { n, w } = await nextCall({ tabs: [tab(A)] });
    assert.ok(n.connected());
    w.tabs.push(tab(B));
    await n.clock.pass(9000);
    assert.equal(n.now(), null, "kept the earlier meeting");
    assert.match(n.said(), /More than one meeting is open/);
    w.pictures.length = 0;
    await n.clock.pass(MIN);
    only(w);
    w.closeTab(w.tabs[0]);
    await n.clock.pass(9000);
    await press(n);
    await shows(n, B);
  },
  async "next call: a meeting they press for stays when another opens"() {
    const { n, w } = await nextCall({ tabs: [tab(A, { out: true })] });
    await press(n);
    w.tabs.push(tab(B));
    await n.clock.pass(MIN);
    await shows(n, A);
  },
  async "next call: joined later in the same tab, and after a reload"() {
    const one = tab(A, { out: true });
    const { n, w } = await nextCall({ tabs: [one] });
    assert.equal(n.now(), null);
    one.out = false;
    await n.clock.pass(9000);
    await shows(n, A);
    w.go(one, { out: true });
    await n.clock.pass(9000);
    assert.equal(n.now(), null);
    one.out = false;
    await n.clock.pass(9000);
    await shows(n, A);
  },

  // Any order of events: only a person's choice may change the meeting.
  async "random calls: never another meeting, nothing left running"() {
    const seed = Number(process.env.SEED);
    for (
      let one = seed || Number(process.env.FROM ?? 1);
      one <= (seed || Number(process.env.CALLS ?? 1000));
      one++
    )
      await randomCall(one);
  },
};

async function randomCall(seed) {
  let state = seed * 2654435761;
  const random = (n) => {
    state = Math.imul(state ^ (state >>> 15), 2246822519) + 0x9e3779b9;
    return ((state ^ (state >>> 13)) >>> 0) % n;
  };
  const names = [A, B, "zoom"];
  const w = world({
    extension: [null, "new", "new", "new", "old", "0.3.0"][random(6)],
    helper: [0, 0, 40, 300][random(4)],
  });
  // Only the new extension says which meeting is in a tab.
  const known = ["new", null].includes(w.extension);
  const n = await call(w, { mode: random(4) ? "suggest" : "manual" });
  const log = [];
  let status = "active";
  // Which meeting may be pictured: the connected one, one just clicked, and for
  // a while after a press any, as that one press may take the only one open.
  let connected, clicked, pressed, pictured;
  const check = () => {
    for (const name of w.pictures.splice(0)) {
      const fine = pressed || name === connected || name === clicked;
      assert.ok(
        fine,
        `seed ${seed}: a picture of ${name}, connected to ${connected}\n${log.join("\n")}`,
      );
      connected = name;
      pictured = true;
      if (name === clicked) clicked = undefined;
    }
  };
  const acts = {
    "open tab": () =>
      w.tabs.push(tab(names[random(3)], { slow: [60, 60, 2500][random(3)] })),
    "open window": () => w.windows.push(window(names[random(3)])),
    "close tab": () =>
      w.tabs.length && w.closeTab(w.tabs[random(w.tabs.length)]),
    "close window": () =>
      w.windows.length && (w.windows[random(w.windows.length)].closed = true),
    "hide tab": () =>
      w.tabs.length &&
      w.sight(
        w.tabs[random(w.tabs.length)],
        ["showing", "behind", "covered"][random(3)],
      ),
    "hide window": () =>
      w.windows.length &&
      (w.windows[random(w.windows.length)].problem = [
        undefined,
        "hidden",
        "covered",
        "unavailable",
      ][random(4)]),
    "another address": () => {
      const one = w.tabs[random(w.tabs.length || 1)];
      if (one) w.go(one, one.app === "Meet" ? {} : { nameless: !!random(2) });
    },
    "browser quits": () => w.quitBrowser(),
    "browser opens": () => (w.extension = "new"),
    pause: () =>
      n.session((status = status === "active" ? "paused" : "active")),
    press() {
      if (status !== "active") return;
      pressed = true;
      pictured = false;
      void n.meeting.tabAction("connect").catch(() => undefined);
    },
    async choose() {
      const listing = n.meeting.list();
      await n.clock.pass(Math.max(w.helper, 20) + 5);
      const rows = await listing.catch(() => []);
      if (!rows.length) return;
      const row = rows[random(rows.length)];
      check();
      connected = names.find((name) => row.title.toLowerCase().includes(name));
      clicked = pressed = undefined;
      n.meeting.select(row.token);
      // The browser may be in the middle of one, which Nestor throws away.
      await n.clock.pass(15);
      w.pictures.length = 0;
    },
    click() {
      if (!w.tabs.length || !w.line) return;
      const one = w.tabs[random(w.tabs.length)];
      w.click(one);
      if (w.current?.tab === one) clicked = one.name;
    },
    "change call source": () =>
      n.heard(random(2) ? "nestor.meeting-tab" : null),
  };
  for (let i = 0; i < 25; i++) {
    const all = Object.keys(acts);
    const act = all[random(all.length)];
    check();
    const wait = [50, 400, 3000, 15_000][random(4)];
    log.push(`${act}, then ${wait} ms`);
    if (process.env.SEED)
      console.log(
        n.clock.now() % 1e7,
        log.at(-1),
        "|",
        w.tabs.map((t) => t.name + (t.sight ?? "")).join(),
        "|",
        w.windows
          .filter((o) => !o.closed)
          .map((o) => o.name + (o.problem ?? ""))
          .join(),
        "|",
        JSON.stringify(n.now()),
        JSON.stringify(n.meeting.choices()),
        w.pictures.join(),
      );
    await acts[act]();
    await n.clock.pass(wait);
    check();
    // Connected by that click, though out of sight or paused.
    if (clicked && w.current?.started && w.current.tab.name === clicked)
      connected = clicked;
    if (status === "paused" && wait === 15_000) {
      w.asked.length = 0;
      await n.clock.pass(MIN);
      assert.deepEqual(
        w.asked.filter((what) => what !== "release"),
        [],
        `seed ${seed}: running while paused\n${log.join("\n")}`,
      );
      assert.equal(
        n.clock.pending(),
        0,
        `seed ${seed}: timers while paused\n${log.join("\n")}`,
      );
    }
    if (wait === 15_000)
      assert.equal(
        n.meeting.choices().connecting,
        false,
        `seed ${seed}: still connecting\n${log.join("\n")}`,
      );
    // One that connected out of sight has no picture yet.
    if (wait === 15_000 && status === "active" && (pictured || !n.now()))
      pressed = false;
  }
  // Whatever happened, the same meeting in sight again is connected again.
  const text = log.join("\n");
  if (
    known &&
    status === "active" &&
    n.now()?.title === "Google Meet" &&
    /-/.test(connected ?? "") &&
    !pressed &&
    !clicked
  ) {
    for (const one of w.windows) one.problem = undefined;
    w.quitBrowser();
    w.extension = "new";
    w.tabs = [tab(connected), tab(connected === A ? B : A)];
    await n.clock.pass(30_000);
    assert.ok(
      n.connected(),
      `seed ${seed}: didn't come back: ${n.said()}\n${text}`,
    );
    check();
  }
  n.session(null);
  await n.clock.pass(10_000);
  w.asked.length = 0;
  await n.clock.pass(MIN);
  assert.deepEqual(
    w.asked,
    [],
    `seed ${seed}: still running after End\n${log.join("\n")}`,
  );
  assert.equal(
    n.clock.pending(),
    0,
    `seed ${seed}: timers after End\n${log.join("\n")}`,
  );
  n.clock.restore();
}

for (const [name, state] of Object.entries(reconnects))
  cases["Reconnect: " + name] = async () => {
    const { tabs = [], windows = [], extension = "new" } = state;
    const w = world({
      extension,
      tabs: tabs.map((one) => tab(one)),
      windows: windows.map((one) => ({ ...one })),
    });
    const n = await call(w, { sound: state.sound });
    await state.reach?.(n, w);
    if (!state.once) w.asked.length = 0;
    await press(n);
    const { asked } = w;
    if (state.kind) {
      assert.equal(n.now()?.kind, state.kind, n.said());
      await shows(n, state.shows ?? tabs[0] ?? windows[0].name);
    } else assert.match(n.said() ?? JSON.stringify(n.now()), state.said);
    assert.equal(n.meeting.choices().connecting, false);
    if ("hint" in state) {
      const { soundHint } = n.meeting.choices();
      if (state.hint) assert.match(soundHint ?? "", state.hint);
      else assert.equal(soundHint, undefined);
    }
    for (const what of state.not ?? [])
      assert.ok(!asked.includes(what), "asked for " + what);
    if (state.once)
      assert.equal(asked.filter((what) => what === state.once).length, 1);
    await state.then?.(n, w);
  };

/** They leave meeting A, whose page and window stay open under its name. */
async function afterLeaving(facts) {
  const w = world({
    extension: "new",
    tabs: [tab(A)],
    windows: [window(A)],
    ...facts,
  });
  const n = await call(w);
  await press(n);
  w.leave(w.tabs[0]);
  await n.clock.pass(1000);
  w.pictures.length = 0;
  return { n, w };
}
const LEFT = /no longer in the meeting/;
cases["They leave: it says so once, and looks at nothing"] = async () => {
  const { n, w } = await afterLeaving();
  assert.match(n.said(), LEFT);
  const before = n.changes();
  const said = new Set();
  for (let i = 0; i < 60; i++) {
    await n.clock.pass(1000);
    said.add(n.said());
  }
  assert.deepEqual([...said].length, 1, [...said].join(" | "));
  assert.equal(n.changes(), before, "the screen kept changing");
  assert.equal(n.offer(), null, "offered the call they left");
  assert.equal(n.meeting.choices().soundHint, undefined);
  // Also a press doesn't take the window that still has its name.
  await press(n);
  assert.ok(!n.connected());
  only(w);
};
cases["They leave: joining again reconnects"] = async () => {
  const { n, w } = await afterLeaving();
  await n.clock.pass(MIN);
  w.rejoin(w.tabs[0]);
  await n.clock.pass(10_000);
  await shows(n, A);
};
cases["They leave: another meeting is offered, not taken"] = async () => {
  const { n, w } = await afterLeaving();
  w.tabs.push(tab(B));
  await n.clock.pass(10_000);
  assert.ok(n.offer(), "not offered");
  only(w);
  await press(n);
  await shows(n, B);
};
cases["They leave: another meeting in a window is offered"] = async () => {
  const { n, w } = await afterLeaving();
  w.windows.push(window(B));
  await n.clock.pass(10_000);
  assert.ok(n.offer(), "not offered");
  only(w);
  await press(n);
  await shows(n, B);
};
cases["Reconnect: paused"] = async () => {
  const n = await call(world({ extension: "new", tabs: [tab(A)] }));
  n.session("paused");
  await assert.rejects(n.meeting.tabAction("connect"), /Resume your call/);
};

const wanted = process.argv[2] ?? "";
let failed = 0;
console.error = () => undefined;
for (const [name, run] of Object.entries(cases)) {
  if (!name.includes(wanted)) continue;
  const started = performance.now();
  try {
    await run();
    console.log(
      "PASS",
      name,
      `(${Math.round(performance.now() - started)} ms)`,
    );
  } catch (error) {
    failed++;
    console.log(
      "FAIL",
      name +
        "\n    " +
        String(process.env.STACK ? error.stack : error.message)
          .split("\n")
          .slice(0, 30)
          .join("\n    "),
    );
  }
}
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
