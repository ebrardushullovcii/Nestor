import { provider } from "./protocol";

// The Zoom web client can run in a full-tab iframe on the same meeting
// route. Never search arbitrary frames or follow a replacement document.
export function meetingDocument(): Document | null {
  const { href, pathname } = document.location;
  if (provider(href) !== "Zoom" || !pathname.startsWith("/wc/"))
    return document;
  const frame = document.querySelector<HTMLIFrameElement>("iframe#webclient");
  if (!frame) return document;
  const child = frame.contentDocument;
  if (
    !child ||
    child.location.origin !== document.location.origin ||
    child.location.pathname !== pathname
  )
    return null;
  return child;
}

// A frame-local crop is valid in tab coordinates only for a full-viewport
// client. Recheck at capture time, including after window resizes.
export function aligned(root: Document): boolean {
  if (root === document) return true;
  const view = root.defaultView;
  const frame = view?.frameElement as HTMLIFrameElement | null | undefined;
  if (!view || !frame || !frame.isConnected || frame.contentDocument !== root)
    return false;
  const box = frame.getBoundingClientRect();
  return (
    box.left === 0 &&
    box.top === 0 &&
    box.width === innerWidth &&
    box.height === innerHeight &&
    view.innerWidth === innerWidth &&
    view.innerHeight === innerHeight &&
    getComputedStyle(frame).visibility === "visible"
  );
}
