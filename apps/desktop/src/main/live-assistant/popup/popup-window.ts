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
import { liveBounds, pinBounds } from "./popup-place";
import { PopupToolbar } from "./popup-toolbar";
import { rememberBounds } from "./popup-native";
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
  /** Nothing takes a click, and nothing comes into view by itself. */
  readonly stealth: () => boolean;
  readonly apply: (settings: PopupSettings) => void;
  readonly pin: (snapshot: LivePin) => void;
  readonly readPins: (sender: number) => LivePinGroup | null;
  readonly hidden: () => boolean;
  readonly setHidden: (hidden: boolean) => void;
  readonly command: (sender: number, command: LivePopupCommand) => void;
  /** Stealth holds from here to the call's end. */
  readonly beginCall: () => void;
  readonly endCall: (closePins?: boolean) => void;
  readonly close: () => void;
}

interface PopupDeps {
  readonly currentDir: string;
  readonly settings: PopupSettings;
  readonly onBounds: (bounds: Rectangle) => void;
  readonly onChanged: (now: Windows) => void;
  /** The popup or a pinned note kept crashing and is closed now. */
  readonly gaveUp: () => void;
  /** Live Assistant's settings, or where the CV is added, in the main window. */
  readonly openWorkspace: (target: LiveOpenTarget) => void;
}

function popupCommands(
  { entries, layer }: Registry,
  {
    toolbar,
    openWorkspace,
  }: { toolbar: PopupToolbar } & Pick<PopupDeps, "openWorkspace">,
  pins: ReturnType<typeof createPinWindows>,
) {
  return (sender: number, command: LivePopupCommand) => {
    if (
      typeof command === "object" &&
      ("settings" in command || "cv" in command)
    )
      return toolbar.owns(sender) ? openWorkspace(command) : undefined;
    if (typeof command === "object" && "toolbar" in command)
      return toolbar.command(sender, command.toolbar);
    if (command === "read") toolbar.read(sender);
    if (command === "restore" && entries.has(sender)) toolbar.restore();
    if (typeof command === "object" && "pinId" in command)
      pins.command(sender, command);
    else layer.command(sender, command);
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

const hasPins = ({ entries }: Registry) =>
  [...entries.values()].some((entry) => entry.pinned);

const openChat = ({ open }: Registry, saved: Rectangle | null) =>
  open(liveBounds(saved), "chat", saved ?? undefined);

const pinsBeside = (
  registry: Registry,
  popup: () => { live: BrowserWindow | null; saved: Rectangle | null },
) =>
  createPinWindows((grouped) => {
    const { live, saved } = popup();
    const pinned = registry.entries.size - Number(!!live);
    const beside = live?.getBounds() ?? liveBounds(saved);
    return registry.open(pinBounds(beside, pinned, grouped), "pinned");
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

export function createPopupWindow(deps: PopupDeps): PopupWindow {
  let settings = deps.settings;
  let live: BrowserWindow | null = null;
  const visible = () => !!toolbar.window()?.isVisible();
  const pinned = () => hasPins(registry);
  const changed = tellChanges(deps.onChanged, visible, pinned);
  const registry = createRegistry({ ...deps, changed });
  const toolbar = new PopupToolbar(registry, () => live);
  let flushBounds: (() => void) | undefined;
  const pins = pinsBeside(registry, () => ({ live, saved: settings.bounds }));
  const stealth = () => registry.layer.stealth();
  const show = () => (registry.want(true), open());
  // A shortcut needs a chat box even when hidden: it shows only if wanted.
  function open() {
    if (live) return;
    const window = (live = openChat(registry, settings.bounds));
    flushBounds = rememberBounds(window, deps.onBounds);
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
    toggle() {
      if (registry.hidden()) return;
      if (registry.wanted()) {
        toolbar.putAway();
        registry.want(false);
      } else {
        show();
        // Its button to show the answers can't be clicked then.
        if (stealth()) toolbar.reveal();
      }
    },
    command: popupCommands(registry, { ...deps, toolbar }, pins),
    hidden: registry.hidden,
    setHidden(hidden) {
      if (hidden) toolbar.putAway();
      registry.setHidden(hidden);
    },
    pin: (snapshot) => pins.add(snapshot),
    readPins: (id) => pins.read(id),
    apply(next) {
      settings = next;
      registry.apply(next);
    },
    beginCall: () => registry.layer.during(true),
    // The shortcuts end with the call, so the pins left take clicks again.
    endCall(closePins = true) {
      registry.layer.during(false);
      registry.want(false);
      flushBounds?.();
      closeWindows(registry, closePins);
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
