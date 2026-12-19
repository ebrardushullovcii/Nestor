import type { BrowserWindow } from "electron";

// One quiet period for the entire layer. No polling, global hooks or IPC on mouse move.
export function createPopupIdle(enabled: boolean, paint: () => void) {
  const visible = new Set<BrowserWindow>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let dimmed = false;

  function change(next: boolean) {
    if (dimmed === next) return;
    dimmed = next;
    paint();
  }
  function wake() {
    change(false);
    if (!enabled || !visible.size) {
      clearTimeout(timer);
      timer = undefined;
    } else if (timer) timer.refresh();
    else
      timer = setTimeout(() => {
        timer = undefined;
        change(true);
      }, 10_000);
  }
  function listen(window: BrowserWindow, active: boolean) {
    if (window.isDestroyed()) return;
    const contents = window.webContents;
    if (active) {
      contents.on("before-mouse-event", wake);
      contents.on("before-input-event", wake);
      window.on("focus", wake);
    } else {
      contents.off("before-mouse-event", wake);
      contents.off("before-input-event", wake);
      window.off("focus", wake);
    }
  }
  return {
    wake,
    dimmed: () => dimmed,
    enable(next: boolean) {
      if (enabled === next) return;
      enabled = next;
      visible.forEach((window) => listen(window, enabled));
      wake();
    },
    visibility: (window: BrowserWindow, show: boolean) => {
      if (visible.has(window) === show) return;
      if (show) visible.add(window);
      else visible.delete(window);
      if (enabled) listen(window, show);
      if (show || !visible.size) wake();
    },
  };
}
