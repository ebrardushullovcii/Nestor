import {
  LIVE_ASSISTANT_CHANNELS,
  type LiveAssistantEvent,
  type LiveAssistantSettings,
  type LivePin,
  type LivePinGroup,
  type LivePopupCommand,
  type LiveOpenTarget,
} from "@nestor/contracts";
import type { BrowserWindow, Rectangle, WebContents } from "electron";
import { createRegistry } from "./popup-registry";
import { createPinWindows } from "./pin-windows";
import { clearOfBar, liveBounds, pinBounds } from "./popup-place";
import { popupMove } from "./popup-move";
import { PopupToolbar } from "./popup-toolbar";
import { rememberBounds } from "./popup-native";
import { createShortcutBar } from "./shortcut-bar";
import { plainFailure } from "@nestor/live-assistant";

type PopupSettings = LiveAssistantSettings["popup"];

export interface PopupWindow {
  /** Where the popup is, when it can be seen. */
  readonly bounds: () => Rectangle | undefined;
  /** The window with the chat box for a button pressed in any of them. */
  readonly chatFor: (sender: WebContents) => WebContents;
  readonly visible: () => boolean;
  /** The chat box is on screen, not only the controls. */
  readonly chatVisible: () => boolean;
  /** There are pinned notes. */
  readonly pinned: () => boolean;
  readonly show: () => void;
  /** Hidden with "–", it is there again as it was. Never opens one, and "Hide everything" stays. */
  readonly comeBack: () => void;
  /** The answers beside the controls, where only those are on screen. */
  readonly reveal: () => void;
  /**
   * To the window with the chat box, which comes into view for it. `reveal`
   * false: only an open chat hears it, and nothing is shown for it.
   */
  readonly tellChat: (event: LiveAssistantEvent, reveal?: boolean) => void;
  readonly toggle: () => void;
  readonly move: ReturnType<typeof popupMove>;
  /** The bar with the call's shortcuts, whether or not the popup shows. */
  readonly showShortcuts: () => void;
  /** Whether it is there now. */
  readonly toggleShortcuts: () => boolean;
  /** Nothing takes a click, and nothing comes into view by itself. */
  readonly stealth: () => boolean;
  readonly apply: (settings: PopupSettings) => void;
  readonly pin: (snapshot: LivePin) => void;
  readonly readPins: (sender: number) => LivePinGroup | null;
  readonly hidden: () => boolean;
  readonly setHidden: (hidden: boolean) => void;
  /** Done once the app behind is in front again, where a press took it from there. */
  readonly command: (
    sender: number,
    command: LivePopupCommand,
  ) => void | Promise<void>;
  /** Stealth holds from here to the call's end. */
  readonly beginCall: () => void;
  readonly endCall: (closePins?: boolean) => void;
  readonly close: () => void;
}

interface PopupDeps {
  readonly currentDir: string;
  readonly settings: PopupSettings;
  /** Where the person put the popup or the shortcut bar. */
  readonly keepPlace: (
    place: Partial<Pick<PopupSettings, "bounds" | "shortcutBarBounds">>,
  ) => void;
  readonly onChanged: (now: Windows) => void;
  /** The popup or a pinned note kept crashing and is closed now. */
  readonly gaveUp: () => void;
  /** Live Assistant's settings, or where the CV is added, in the main window. */
  readonly openWorkspace: (target?: LiveOpenTarget) => void;
}

function popupCommands(
  { layer }: Registry,
  {
    toolbar,
    bar,
    openWorkspace,
  }: {
    toolbar: PopupToolbar;
    bar: ReturnType<typeof createShortcutBar>;
  } & Pick<PopupDeps, "openWorkspace">,
  pins: ReturnType<typeof createPinWindows>,
) {
  return (sender: number, command: LivePopupCommand) => {
    if (typeof command === "string") {
      if (command === "read") toolbar.read(sender);
      return layer.command(sender, command);
    }
    if ("workspace" in command)
      return toolbar.owns(sender) ? openWorkspace() : undefined;
    if ("settings" in command || "cv" in command)
      return toolbar.owns(sender) ? openWorkspace(command) : undefined;
    if ("toolbar" in command) return toolbar.command(sender, command.toolbar);
    if ("fit" in command) return bar.fit(sender, command.fit);
    if ("drag" in command) return bar.drag(sender, command.drag);
    if ("pinId" in command) return pins.command(sender, command);
    layer.command(sender, command);
  };
}

interface Windows {
  readonly shown: boolean;
  readonly pinned: boolean;
}
function tellChanges(
  tell: (now: Windows) => void,
  shown: () => boolean,
  pinned: () => boolean,
) {
  let last: Windows = { shown: false, pinned: false };
  return () => {
    const now = { shown: shown(), pinned: pinned() };
    if (now.shown === last.shown && now.pinned === last.pinned) return;
    last = now;
    tell(now);
  };
}

type Registry = ReturnType<typeof createRegistry>;
function closeWindows({ entries }: Registry, closePins: boolean) {
  for (const { window, pinned } of entries.values()) {
    if ((!pinned || closePins) && !window.isDestroyed()) window.destroy();
  }
}

const pinsIn = ({ entries }: Registry) =>
  [...entries.values()].filter((entry) => entry.pinned);

const openChat = ({ open }: Registry, saved: Rectangle | null) =>
  open(liveBounds(saved), "chat", saved ?? undefined);

const pinsBeside = (
  registry: Registry,
  popup: () => {
    live: BrowserWindow | null;
    settings: PopupSettings;
    bar: ReturnType<typeof createShortcutBar>;
  },
) =>
  createPinWindows((grouped) => {
    const { live, settings, bar } = popup();
    const pinned = pinsIn(registry).length;
    const beside = live?.getBounds() ?? liveBounds(settings.bounds);
    const free = clearOfBar(pinBounds(beside, pinned, grouped), bar.bounds());
    return registry.open(free, "pinned");
  });

const barBeside = (
  registry: Registry,
  { keepPlace }: PopupDeps,
  popup: () => {
    live: BrowserWindow | null;
    settings: PopupSettings;
    toolbar: PopupToolbar;
  },
) =>
  createShortcutBar(registry, () => {
    const { live, settings, toolbar } = popup();
    return {
      saved: settings.shortcutBarBounds,
      onBounds: (shortcutBarBounds) => keepPlace({ shortcutBarBounds }),
      popup: live?.getBounds() ?? liveBounds(settings.bounds),
      strip: toolbar.strip()?.getBounds(),
    };
  });

/**
 * What a shortcut puts there is seen, like an answer, also when the chat opens
 * for it. In stealth nothing comes into view by itself: the chat gets it while
 * hidden, and shows it when they show the popup.
 */
const tellChat =
  (into: {
    show: () => void;
    open: () => void;
    stealth: () => boolean;
    toolbar: PopupToolbar;
    live: () => BrowserWindow | null;
  }) =>
  (event: LiveAssistantEvent, reveal = true) => {
    const shown = reveal && !into.stealth();
    if (shown) into.show();
    else if (reveal) into.open();
    const live = into.live();
    if (!live || live.isDestroyed()) return;
    if (shown) into.toolbar.reveal();
    const { webContents } = live;
    const send = () => webContents.send(LIVE_ASSISTANT_CHANNELS.event, event);
    if (webContents.isLoading()) webContents.once("did-finish-load", send);
    else send();
  };

function togglePopup(
  registry: Registry,
  toolbar: PopupToolbar,
  show: () => void,
) {
  if (registry.hidden()) return;
  if (registry.wanted()) {
    toolbar.closeSettings();
    registry.want(false);
  } else {
    show();
    // Its button to show the answers can't be clicked then.
    if (registry.layer.stealth()) toolbar.reveal();
  }
}

export function createPopupWindow(deps: PopupDeps): PopupWindow {
  let settings = deps.settings;
  let live: BrowserWindow | null = null;
  const visible = () => !!toolbar.window()?.isVisible();
  const pinned = () => pinsIn(registry).length > 0;
  const changed = tellChanges(deps.onChanged, visible, pinned);
  const registry = createRegistry({ ...deps, changed });
  const toolbar = new PopupToolbar(registry, () => live);
  const move = popupMove(() => toolbar.window());
  let flushBounds: (() => void) | undefined;
  const bar = barBeside(registry, deps, () => ({ live, settings, toolbar }));
  const pins = pinsBeside(registry, () => ({ live, settings, bar }));
  const stealth = () => registry.layer.stealth();
  const show = () => (registry.want(true), open());
  // A shortcut needs a chat box even when hidden: it shows only if wanted.
  function open() {
    if (live) return;
    const window = (live = openChat(registry, settings.bounds));
    flushBounds = rememberBounds(window, (bounds) =>
      deps.keepPlace({ bounds }),
    );
    window.once("closed", () => {
      if (live !== window) return;
      live = null;
      toolbar.close();
      flushBounds = undefined;
      registry.want(false);
      changed();
    });
  }
  return {
    bounds: () => (visible() ? toolbar.window()?.getBounds() : undefined),
    visible,
    chatVisible: () => !!live?.isVisible(),
    pinned,
    chatFor(sender) {
      if (!live || !toolbar.owns(sender.id)) return sender;
      toolbar.reveal();
      return live.webContents;
    },
    show() {
      if (registry.hidden()) return;
      show();
      toolbar.reveal();
    },
    comeBack: () => void (live && !stealth() && registry.want(true)),
    reveal: () => void (stealth() || toolbar.reveal()),
    tellChat: tellChat({ show, open, stealth, toolbar, live: () => live }),
    stealth,
    toggle: () => togglePopup(registry, toolbar, show),
    move,
    ...bar.commands,
    command: popupCommands(registry, { ...deps, toolbar, bar }, pins),
    hidden: registry.hidden,
    setHidden(hidden) {
      if (hidden) toolbar.closeSettings();
      registry.setHidden(hidden);
    },
    pin: (snapshot) => pins.add(snapshot),
    readPins: (id) => pins.read(id),
    apply(next) {
      settings = next;
      registry.apply(next);
    },
    beginCall: () => registry.layer.during(true),
    endCall(closePins = true) {
      move.cancel();
      registry.want(false);
      flushBounds?.();
      bar.close();
      closeWindows(registry, closePins);
      // Only the pins left should take the mouse back from the meeting.
      registry.layer.during(false);
      registry.setHidden(false);
    },
    close() {
      closeWindows(registry, true);
      registry.setHidden(false);
    },
  };
}

/**
 * Runs what a popup button asked for. The detached controls have no room for
 * a message, so their failures show in the window with the answers.
 */
export async function explainInChat(
  popup: PopupWindow,
  sender: WebContents,
  action: () => unknown,
) {
  try {
    await action();
  } catch (error) {
    const chat = popup.chatFor(sender);
    if (chat === sender || chat.isDestroyed()) throw error;
    const event: LiveAssistantEvent = {
      type: "problem",
      message: plainFailure(error),
    };
    chat.send(LIVE_ASSISTANT_CHANNELS.event, event);
  }
}
