import type { LiveResizeEdge } from "@nestor/contracts";

/** How far inside the window an edge or corner can be grabbed. */
const EDGE = 8;
const CORNER = 20;
const insets: Record<LiveResizeEdge, string> = {
  n: `0 ${CORNER}px auto`,
  s: `auto ${CORNER}px 0`,
  w: `${CORNER}px auto ${CORNER}px 0`,
  e: `${CORNER}px 0 ${CORNER}px auto`,
  nw: "0 auto auto 0",
  ne: "0 0 auto auto",
  sw: "auto auto 0 0",
  se: "auto 0 0 auto",
};

/** Always the window's own, however close a button is. */
const RIM = 4;
const CLICKABLE = "a,button,input,textarea,select,summary,label";

/** Whether a control is under the pointer, where a wide edge would take its click. */
function overControl(grips: readonly HTMLElement[], x: number, y: number) {
  if (Math.min(x, y, innerWidth - x, innerHeight - y) < RIM) return false;
  const under = document
    .elementsFromPoint(x, y)
    .find((node) => !grips.includes(node as HTMLElement));
  return !!under?.closest(CLICKABLE);
}

/** macOS shows no resize cursor while the meeting is in front, so the edge lights up too. */
function lightUp(grip: HTMLElement, edge: LiveResizeEdge) {
  const line = "3px solid var(--primary)";
  const style: Partial<CSSStyleDeclaration> = { opacity: "0" };
  if (edge.includes("n")) style.borderTop = line;
  if (edge.includes("s")) style.borderBottom = line;
  if (edge.includes("w")) style.borderLeft = line;
  if (edge.includes("e")) style.borderRight = line;
  const radius = "var(--radius-panel)";
  if (edge === "nw") style.borderTopLeftRadius = radius;
  if (edge === "ne") style.borderTopRightRadius = radius;
  if (edge === "sw") style.borderBottomLeftRadius = radius;
  if (edge === "se") style.borderBottomRightRadius = radius;
  Object.assign(grip.style, style, {
    boxSizing: "border-box",
    transition: "opacity 120ms ease 100ms",
  });
  const show = () => (grip.style.opacity = "1");
  const hide = () => (grip.style.opacity = "0");
  grip.addEventListener("pointerenter", show);
  grip.addEventListener("pointermove", show);
  grip.addEventListener("pointerleave", hide);
  // Someone at the keyboard isn't resizing, wherever the pointer was left.
  document.addEventListener("keydown", hide, true);
}

function makeGrip(edge: LiveResizeEdge) {
  const grip = document.createElement("div");
  const corner = edge.length === 2;
  const size = (along: string) =>
    corner ? CORNER + "px" : along.includes(edge) ? EDGE + "px" : "auto";
  Object.assign(grip.style, {
    position: "fixed",
    zIndex: "2147483647",
    inset: insets[edge],
    width: size("ew"),
    height: size("ns"),
    cursor: edge + "-resize",
    webkitAppRegion: "no-drag",
    touchAction: "none",
    userSelect: "none",
  });
  return grip;
}

// On Windows these windows have no frame to resize, and a frameless macOS panel
// shows no resize cursor. Keep a grip inside on both, reachable even against
// the edge of a display. A press that macOS takes for
// its own resize never reaches the page, so the two can't move one window.
function installResizeHandles() {
  if (!/^(?:Mac|Win32)/.test(navigator.platform)) return;
  // The floating controls, settings and shortcuts have one size.
  if (/\/(?:toolbar|settings|shortcuts)$/.test(location.hash)) return;
  const request = (resize: LiveResizeEdge | "move" | "end") =>
    void window.nestor.liveAssistant.setPopupView({ resize });
  const grips: HTMLElement[] = [];
  let resizing = false;
  for (const edge of Object.keys(insets) as LiveResizeEdge[]) {
    const grip = makeGrip(edge);
    grip.dataset.resizeEdge = edge;
    if (/^Mac/.test(navigator.platform)) lightUp(grip, edge);
    grip.onpointerdown = (event) => {
      if (event.button !== 0 || !event.isPrimary) return;
      event.preventDefault();
      grip.setPointerCapture(event.pointerId);
      resizing = true;
      request(edge);
    };
    grip.onpointermove = (event) => {
      if (grip.hasPointerCapture(event.pointerId)) request("move");
    };
    grip.onlostpointercapture = () => {
      resizing = false;
      request("end");
    };
    grips.push(grip);
  }
  document.body.append(...grips);
  document.addEventListener(
    "pointermove",
    ({ clientX, clientY }) => {
      if (resizing) return;
      const events = overControl(grips, clientX, clientY) ? "none" : "auto";
      for (const grip of grips) grip.style.pointerEvents = events;
    },
    { capture: true, passive: true },
  );
}

/** The edges of a popup window: how it is resized, and what the system doesn't draw of them. */
export function installEdges() {
  const { dataset } = document.documentElement;
  if (/^Win32/.test(navigator.platform)) dataset.ownEdge = "";
  if (location.hash.endsWith("/shortcuts")) dataset.ownCorners = "";
  installResizeHandles();
}
