import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type {
  ApplyUploadFile,
  ApplyWriteResult,
  BrowserPageImage,
  BrowserPointerInput,
} from "@nestor/contracts";
import type { CompanionTab } from "./companion-tab";

export async function dispatchPointer(
  tab: CompanionTab,
  input: BrowserPointerInput,
  beforePress?: () => Promise<void>,
  modifiers = 0,
) {
  const { x, y } = input;
  const send = (type: string, x: number, y: number, buttons: number) =>
    tab.send("Input.dispatchMouseEvent", {
      type,
      x,
      y,
      buttons,
      ...(modifiers ? { modifiers } : {}),
      button: type === "mouseMoved" && !buttons ? "none" : "left",
      clickCount: type === "mouseMoved" ? 0 : 1,
    });
  await send("mouseMoved", x, y, 0);
  await beforePress?.();
  await send("mousePressed", x, y, 1);
  let atX = x,
    atY = y;
  try {
    if (input.action === "hold")
      await delay(input.durationMs, undefined, { signal: tab.signal });
    if (input.action === "drag") {
      const steps = Math.max(1, Math.ceil((input.durationMs ?? 160) / 16));
      for (let i = 1; i <= steps; i++) {
        await delay((input.durationMs ?? 160) / steps, undefined, {
          signal: tab.signal,
        });
        atX = x + ((input.endX! - x) * i) / steps;
        atY = y + ((input.endY! - y) * i) / steps;
        await send("mouseMoved", atX, atY, 1);
      }
    }
  } finally {
    await send("mouseReleased", atX, atY, 0);
  }
}

const keyCodes: Record<string, number> = {
  Backspace: 8,
  Tab: 9,
  Enter: 13,
  Escape: 27,
  " ": 32,
  PageUp: 33,
  PageDown: 34,
  End: 35,
  Home: 36,
  ArrowLeft: 37,
  ArrowUp: 38,
  ArrowRight: 39,
  ArrowDown: 40,
  Delete: 46,
};
export async function keyStroke(tab: CompanionTab, sequence: string) {
  const parts = sequence.length === 1 ? [sequence] : sequence.split("+");
  const last = parts.pop()!;
  const key = last === "Space" ? " " : last;
  const modifiers =
    (parts.includes("Alt") ? 1 : 0) |
    (parts.includes("Control") ? 2 : 0) |
    (parts.includes("Meta") ? 4 : 0) |
    (parts.includes("Shift") ? 8 : 0);
  const printable = key.length === 1;
  const windowsVirtualKeyCode =
    keyCodes[key] ?? (printable ? key.toUpperCase().charCodeAt(0) : 0);
  const code =
    key === " "
      ? "Space"
      : /^[a-z]$/iu.test(key)
        ? "Key" + key.toUpperCase()
        : /^\d$/u.test(key)
          ? "Digit" + key
          : key;
  const params = { key, code, windowsVirtualKeyCode, modifiers };
  const text =
    key === "Enter" ? "\r" : printable && !(modifiers & 7) ? key : "";
  await tab.send("Input.dispatchKeyEvent", {
    ...params,
    type: text ? "keyDown" : "rawKeyDown",
    text,
  });
  await tab.send("Input.dispatchKeyEvent", { ...params, type: "keyUp" });
}

export async function captureImage(
  tab: CompanionTab,
  name?: string,
): Promise<BrowserPageImage> {
  const [main, ...children] = await tab.refreshFrames();
  if (!main) throw new Error("The page has closed.");
  const view = await tab.call<{
    width: number;
    height: number;
    scrollX: number;
    scrollY: number;
  }>(
    main,
    "function(){return {width:innerWidth,height:innerHeight,scrollX,scrollY}}",
  );
  const viewport = { width: view.width, height: view.height };
  const frames = await Promise.all(
    children.map(async (world) => {
      const box = await tab.ownerBox(world).catch(() => null);
      return {
        id: world.id,
        name: world.name,
        origin: URL.parse(world.url)?.origin ?? "null",
        bounds: box ? { ...box, ...(await tab.toViewport(world)) } : null,
      };
    }),
  );
  let bounds = { x: 0, y: 0, ...viewport };
  if (name && name !== "main") {
    const matches = frames.filter(
      (frame) =>
        frame.id === name ||
        frame.name === name ||
        tab.refs.get(name)?.id === frame.id,
    );
    const box = matches.length === 1 ? matches[0]?.bounds : null;
    if (!box)
      throw new Error("Frame missing or ambiguous. Take another screenshot.");
    const x = Math.max(0, box.x),
      y = Math.max(0, box.y);
    bounds = {
      x,
      y,
      width: Math.min(view.width, box.x + box.width) - x,
      height: Math.min(view.height, box.y + box.height) - y,
    };
    if (bounds.width <= 0 || bounds.height <= 0)
      throw new Error("Frame is outside the viewport.");
  }
  const { data } = await tab.send<{ data: string }>("Page.captureScreenshot", {
    format: "png",
    ...(name && name !== "main"
      ? {
          clip: {
            ...bounds,
            x: bounds.x + view.scrollX,
            y: bounds.y + view.scrollY,
            scale: 1,
          },
        }
      : {}),
  });
  return {
    dataUrl: "data:image/png;base64," + data,
    bounds,
    viewport,
    frames,
    label: name ? "Current frame " + name : "Current page",
  };
}

async function chooseFile(tab: CompanionTab, ref: string) {
  const world = tab.binding(ref);
  const { transport, browserId, tabId } = tab.options;
  let receive!: (backendNodeId: number) => void;
  const opened = new Promise<number>((resolve) => {
    receive = resolve;
  });
  const off = transport.onCdpEvent(browserId, tabId, (event) => {
    if (
      event.method === "Page.fileChooserOpened" &&
      event.sessionId === world.sessionId &&
      event.params.frameId === world.id &&
      typeof event.params.backendNodeId === "number"
    )
      receive(event.params.backendNodeId);
  });
  const timer = new AbortController();
  try {
    await tab.send(
      "Page.setInterceptFileChooserDialog",
      { enabled: true },
      world.sessionId,
    );
    await dispatchPointer(tab, { action: "click", ...(await tab.point(ref)) });
    const id = await Promise.race([
      opened,
      delay(2000, null, { signal: timer.signal }),
    ]);
    if (!id) throw new Error("This control did not open a file chooser.");
    return await tab.resolve(world, id);
  } finally {
    timer.abort();
    off();
    await tab
      .send(
        "Page.setInterceptFileChooserDialog",
        { enabled: false },
        world.sessionId,
      )
      .catch(() => undefined);
  }
}

export async function upload(
  tab: CompanionTab,
  ref: string,
  file: ApplyUploadFile,
): Promise<ApplyWriteResult> {
  const world = tab.binding(ref);
  const direct = await tab.element<boolean>(
    ref,
    `el=>el.matches('input[type="file"]')`,
  );
  const temp = await tab.options.transport.writeVerifiedTempUploadFile({
    bytes: file.bytes,
    fileName: file.name,
    sha256: createHash("sha256").update(file.bytes).digest("hex"),
  });
  let objectId: string | undefined;
  try {
    if (file.method === "drop" && !direct) {
      const { x, y } = await tab.point(ref);
      tab.uploads.add(temp);
      for (const type of ["dragEnter", "dragOver", "drop"])
        await tab.send("Input.dispatchDragEvent", {
          type,
          x,
          y,
          data: { items: [], files: [temp.path], dragOperationsMask: 1 },
        });
      return {
        ok: true,
        observedValue: "File dropped. Check the page for its response.",
      };
    }
    objectId = direct ? await tab.elementId(ref) : await chooseFile(tab, ref);
    // Some sites start reading the file and clear the input synchronously.
    // Observe the native selection in our isolated world, without claiming
    // that a selection proves successful delivery to the employer.
    await tab.call(
      world,
      `function(name, size, input) {
        this.fileSelections ??= new WeakMap();
        this.fileSelections.get(input)?.controller.abort();
        const matches = () => Array.from(input.files ?? []).some(f => f.name === name && f.size === size);
        const state = { matches, selected: false, controller: new AbortController() };
        const observe = event => {
          if (event.isTrusted && event.composedPath().includes(input) && matches()) state.selected = true;
        };
        this.fileSelections.set(input, state);
        for (const target of [window, input]) {
          for (const type of ["input", "change"])
            target.addEventListener(type, observe, { capture: true, signal: state.controller.signal });
        }
      }`,
      [file.name, file.bytes.byteLength],
      [objectId],
    );
    // Chrome can hold the file open after the input has already reset.
    // Keep the verified bytes available for later reads through tab disposal.
    tab.uploads.add(temp);
    let selection: { held: boolean; selected: boolean };
    try {
      await tab.send(
        "DOM.setFileInputFiles",
        { files: [temp.path], objectId },
        world.sessionId,
      );
      selection = await tab.call(
        world,
        `function(input) {
          const state = this.fileSelections.get(input);
          const result = { held: state.matches(), selected: state.selected };
          state.controller.abort();
          this.fileSelections.delete(input);
          return result;
        }`,
        [],
        [objectId],
      );
    } catch (error) {
      await tab
        .call(
          world,
          "function(input){this.fileSelections?.get(input)?.controller.abort()}",
          [],
          [objectId],
        )
        .catch(() => undefined);
      throw error;
    }
    if (!selection.held && !selection.selected)
      throw new Error(
        "The file input did not show a selection matching the expected name and size.",
      );
    tab.selections.set(ref, { name: file.name, size: file.bytes.byteLength });
    return {
      ok: true,
      observedValue: selection.held
        ? file.name
        : file.name +
          " was selected, then the page cleared the input. Check the site's upload response.",
      ...(direct ? { attachedControlRef: ref } : {}),
    };
  } finally {
    if (objectId) await tab.release(world, objectId);
    if (!tab.uploads.has(temp)) await temp.dispose();
  }
}
