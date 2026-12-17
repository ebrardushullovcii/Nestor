/* global document, innerWidth, innerHeight, getComputedStyle */
import { provider } from "./protocol.mjs";

// The Zoom web client can run in a full-tab iframe on the same meeting
// route. Never search arbitrary frames or follow a replacement document.
export function meetingDocument() {
  const { href, pathname } = document.location;
  if (provider(href) !== "Zoom" || !pathname.startsWith("/wc/"))
    return document;
  const frame = document.querySelector("iframe#webclient");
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
export function aligned(root) {
  if (root === document) return true;
  const frame = root.defaultView?.frameElement;
  if (!frame || !frame.isConnected || frame.contentDocument !== root)
    return false;
  const box = frame.getBoundingClientRect();
  return (
    box.left === 0 &&
    box.top === 0 &&
    box.width === innerWidth &&
    box.height === innerHeight &&
    root.defaultView.innerWidth === innerWidth &&
    root.defaultView.innerHeight === innerHeight &&
    getComputedStyle(frame).visibility === "visible"
  );
}
