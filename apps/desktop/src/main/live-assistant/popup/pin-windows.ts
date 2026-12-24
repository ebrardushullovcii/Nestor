import {
  LIVE_ASSISTANT_CHANNELS,
  type LivePin,
  type LivePinChange,
  type LivePinnedNote,
  type LivePopupCommand,
} from "@nestor/contracts";
import type { BrowserWindow } from "electron";

interface Group {
  window: BrowserWindow;
  grouped: boolean;
  notes: Map<number, LivePinnedNote>;
}

export function createPinWindows(open: (grouped: boolean) => BrowserWindow) {
  const groups = new Map<number, Group>();
  const detaching = new Set<number>();
  let sequence = 0;
  function create(note: LivePinnedNote, grouped: boolean) {
    const window = open(grouped);
    const sender = window.webContents.id;
    groups.set(sender, { window, grouped, notes: new Map([[note.id, note]]) });
    window.once("closed", () => groups.delete(sender));
    return window;
  }
  function notify(group: Group, change: LivePinChange) {
    group.window.webContents.send(LIVE_ASSISTANT_CHANNELS.readPins, change);
  }
  function remove(group: Group, id: number) {
    if (group.window.isDestroyed() || !group.notes.delete(id)) return;
    if (group.notes.size) notify(group, { id, pin: null });
    else group.window.destroy();
  }
  return {
    /** Pins collect on one board. A single one can be taken off it. */
    add(pin: LivePin) {
      const note = { id: ++sequence, pin };
      const board = [...groups.values()].find((g) => g.grouped);
      if (!board) {
        create(note, true);
        return;
      }
      board.notes.set(note.id, note);
      notify(board, note);
    },
    read(sender: number) {
      const group = groups.get(sender);
      return group
        ? { grouped: group.grouped, notes: [...group.notes.values()] }
        : null;
    },
    command(
      sender: number,
      { pinId, action }: Extract<LivePopupCommand, { pinId: number }>,
    ) {
      const group = groups.get(sender);
      const note = group?.notes.get(pinId);
      if (!group || !note || detaching.has(pinId)) return;
      if (action === "close") return remove(group, pinId);
      if (!group.grouped) return;
      const window = create(note, false);
      detaching.add(pinId);
      window.once("closed", () => detaching.delete(pinId));
      window.once("ready-to-show", () => {
        if (!window.isDestroyed()) remove(group, pinId);
        detaching.delete(pinId);
      });
    },
  };
}
