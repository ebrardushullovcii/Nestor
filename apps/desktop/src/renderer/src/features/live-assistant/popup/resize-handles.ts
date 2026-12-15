import type { LiveResizeEdge } from "@nestor/contracts";

const insets: Record<LiveResizeEdge, string> = {
  n: "0 12px auto",
  s: "auto 12px 0",
  w: "12px auto 12px 0",
  e: "12px 0 12px auto",
  nw: "0 auto auto 0",
  ne: "0 0 auto auto",
  sw: "auto auto 0 0",
  se: "auto 0 0 auto",
};

// Windows places frameless resize borders outside the visible window.
// Keep a second grip inside, reachable even against the edge of a display.
export function installResizeHandles() {
  if (navigator.platform !== "Win32") return;
  const request = (resize: LiveResizeEdge | "move" | "end") =>
    void window.nestor.liveAssistant.setPopupView({ resize });
  for (const edge of Object.keys(insets) as LiveResizeEdge[]) {
    const grip = document.createElement("div");
    const corner = edge.length === 2;
    Object.assign(grip.style, {
      position: "fixed",
      zIndex: "2147483647",
      inset: insets[edge],
      width: corner ? "12px" : "ew".includes(edge) ? "6px" : "auto",
      height: corner ? "12px" : "ns".includes(edge) ? "6px" : "auto",
      cursor: edge + "-resize",
      webkitAppRegion: "no-drag",
      touchAction: "none",
      userSelect: "none",
    });
    grip.onpointerdown = (event) => {
      if (event.button !== 0 || !event.isPrimary) return;
      event.preventDefault();
      grip.setPointerCapture(event.pointerId);
      request(edge);
    };
    grip.onpointermove = (event) => {
      if (grip.hasPointerCapture(event.pointerId)) request("move");
    };
    grip.onlostpointercapture = () => request("end");
    document.body.append(grip);
  }
}
