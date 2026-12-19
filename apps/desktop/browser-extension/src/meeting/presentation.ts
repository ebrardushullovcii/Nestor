import { visible, local, nameOf, teamsStage, streamName } from "./participants";
import type { Crop, Surface } from "./types";

const teamsShare = teamsStage + ' [data-stream-type="ScreenSharing"][data-tid]';
const teamsMedia =
  teamsShare + ' [data-tid="calling-stream"][data-type="screen-sharing"]';

export function stagePresenters(root: Document): Set<string> {
  const names = new Set<string>();
  for (const stream of root.querySelectorAll(teamsMedia)) {
    const tile = stream.closest<HTMLElement>(teamsShare);
    if (
      !tile ||
      !visible(stream) ||
      local(tile) ||
      !stream.querySelector("video,canvas")
    )
      continue;
    const name = streamName(tile);
    if (name) names.add(name);
  }
  return names;
}

const surfaceSelector = [
  teamsMedia,
  '[data-tid="shared-content"]',
  '[data-tid="screen-share-video"]',
  '[data-tid="screenshare-container"]',
  '[data-is-presentation="true"]',
  "[data-presentation-id]",
  ".share-view-container",
  ".sharing-layout__container",
  '[aria-label*="shared screen" i]',
  '[aria-label*="screen share" i]',
  '[aria-label*="presenting" i]',
  '[aria-label*="shared content" i]',
].join(",");

export function presenter(label: string): string | undefined {
  const match =
    /^(.+?)(?: is (?:now )?(?:presenting|sharing (?:their |the |a )?(?:screen|window|presentation|content))| \(presenting\))[.!]?$/iu.exec(
      label,
    ) ??
    /^(?:you(?:[’']re| are) )?(?:viewing|watching) (.+?)[’']s (?:shared )?screen[.!]?$/iu.exec(
      label,
    ) ??
    /^shared (?:screen|content) (?:from|by) (.+)$/iu.exec(label);
  return nameOf(match?.[1]);
}

// Meet puts the speaker's camera and their shared screen in separate
// tiles. The remote viewing control is inside the presentation tile and
// may be hidden until hover. Require the same name on the live stage.
function meetPresentation(node: Element, remote: string) {
  if (node.ownerDocument.location.hostname !== "meet.google.com") return false;
  const selector = "main [data-participant-id][data-tile-media-id]";
  const tile = node.closest(selector);
  if (!tile || tile.closest('[role="log"]') || local(tile)) return false;
  for (const control of tile.querySelectorAll(
    'button[aria-label$=" presentation" i]',
  )) {
    if (control.closest(selector) !== tile) continue;
    const match = /^don['’]t watch (.+?)['’]s presentation$/iu.exec(
      control.getAttribute("aria-label")!,
    );
    if (match && nameOf(match[1]) === remote) return true;
  }
  return false;
}

// Elements can come from the Zoom client's frame, where `instanceof` checks
// against this window's classes fail. Read the tag name instead.
const isVideo = (node: Element): node is HTMLVideoElement =>
  node.tagName === "VIDEO";

// A crop must be traceable to a single labelled media element. A participant
// camera can also fill the screen, so never pick by area alone.
export function surface(remote: string, root: Document): Surface | undefined {
  let found: Crop | undefined;
  let detached = false;
  for (const node of root.querySelectorAll<
    HTMLVideoElement | HTMLCanvasElement
  >("video,canvas")) {
    if (local(node)) continue;
    const meetTile = meetPresentation(node, remote);
    if (!meetTile && !node.closest(surfaceSelector)) continue;
    if (!visible(node)) {
      // Meet can retain the presenting label and tile after disconnecting
      // the video. A visible video waiting for its first frame is different.
      if (meetTile && isVideo(node) && !node.srcObject && !node.currentSrc)
        detached = true;
      continue;
    }
    const r = node.getBoundingClientRect();
    if (r.width < 160 || r.height < 90) continue;
    if (found) return;
    const video = isVideo(node) ? node : undefined;
    const width = video ? video.videoWidth : node.width;
    const height = video ? video.videoHeight : node.height;
    const track = (
      video?.srcObject as MediaStream | null | undefined
    )?.getVideoTracks?.()[0];
    if (
      !width ||
      !height ||
      (video &&
        (video.readyState < 2 ||
          video.ended ||
          track?.muted ||
          track?.readyState === "ended"))
    )
      return { loading: true };
    // A centered contain-fit video can fill the stage element with side
    // bars. Keep those bars out of the crop as the tile strip moves.
    const style = getComputedStyle(node);
    const centered =
      style.objectFit === "contain" && style.objectPosition === "50% 50%";
    const scale = Math.min(r.width / width, r.height / height);
    const padX = centered ? (r.width - width * scale) / 2 : 0;
    const padY = centered ? (r.height - height * scale) / 2 : 0;
    const left = Math.max(0, r.left + padX),
      top = Math.max(0, r.top + padY);
    const right = Math.min(innerWidth, r.right - padX),
      bottom = Math.min(innerHeight, r.bottom - padY);
    if (right - left < 160 || bottom - top < 90) continue;
    const box: Crop["box"] = [
      left / innerWidth,
      top / innerHeight,
      right / innerWidth,
      bottom / innerHeight,
    ];
    found = { box, width, height, aspect: innerWidth / innerHeight };
  }
  return found ?? (detached ? { detached: true } : undefined);
}
