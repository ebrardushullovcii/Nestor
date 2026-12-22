import { provider } from "./protocol";
import type { TabSettings } from "./types";

/** A remote tile with its own audio, and the name shown on it. */
export type AudioTile = [Element, string];

// Only return a visible name from a dedicated participant field. Provider IDs
// and tile identities live in this document and never travel to the desktop.
// Teams web's light meeting client renders remote streams in a stage menu.
// Its self preview can move inside the grid when a share ends. Only remote
// video tiles carry the voice outline. Never use an arbitrary test ID as a name.
export const teamsStage =
  '[data-tid="stage-layout"] [data-tid="only-videos-wrapper"]';
const teamsVideo = teamsStage + ' [data-stream-type="Video"][data-tid]';
export function streamName(tile: HTMLElement): string | undefined {
  const name = nameOf(tile.dataset.tid);
  if (!name) return;
  const text = tile.innerText?.trim();
  if (text && text.split("\n").some((line) => nameOf(line) === name))
    return name;
}

export const tileSelector = [
  teamsVideo,
  "[data-participant-id]",
  "[data-requested-participant-id]",
  '[data-tid="participant-tile"]',
  '[data-tid="video-tile"]',
  ".video-avatar__video-container",
  ".video-avatar__avatar",
].join(",");
// Meet has used this both for every tile's name and for the person's own tile.
const selfName = "[data-self-name]";
const nameSelector = [
  '[data-tid="participant-name"]',
  '[data-tid="display-name"]',
  selfName,
  ".video-avatar__avatar-title",
  ".video-avatar__avatar-name",
].join(",");
const self = '[data-is-self="true"],[data-self="true"],[data-is-local="true"]';

export function nameOf(text: string | null | undefined): string | undefined {
  const name = text
    ?.trim()
    .replace(/\s+\((?:guest|organizer|unverified|presenter|host)\)$/iu, "");
  if (
    !name ||
    !/^[\p{L}\p{M}][\p{L}\p{M}\p{N} .’'_-]{0,69}$/u.test(name) ||
    /\b(?:you|me|your|muted|unknown|no one|everyone|someone|nobody|not|participants?|is speaking|myself|stop|start|local)\b/i.test(
      name,
    )
  )
    return;
  return name;
}
export function visible(node: Element | null | undefined): boolean {
  if (
    !node ||
    node.closest(
      '[hidden],[aria-hidden="true"],input,textarea,[contenteditable="true"]',
    )
  )
    return false;
  return (
    node.getClientRects().length > 0 &&
    getComputedStyle(node).visibility === "visible"
  );
}
export function local(node: Element): boolean {
  return !!node.closest(self);
}

const voiceRing = '[data-tid="voice-level-stream-outline"]';

/** Teams light paints it on a pseudo-element. Its idle border is transparent. */
function lit(ring: Element): boolean {
  const style = getComputedStyle(ring, "::before");
  if (!visible(ring) || style.opacity !== "1") return false;
  const color =
    Number.parseFloat(style.outlineWidth) >= 2 && style.outlineStyle !== "none"
      ? style.outlineColor
      : Number.parseFloat(style.borderTopWidth) >= 2 &&
          style.borderTopStyle !== "none"
        ? style.borderTopColor
        : "";
  const rgb = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(color)?.slice(1).map(Number);
  return (
    !!rgb && Math.max(...rgb) - Math.min(...rgb) > 65 && Math.max(...rgb) > 130
  );
}

/** Zoom's own count of the people in the call, beside its toolbar button. */
function zoomCount(root: Document, people: 1 | 2) {
  return visible(
    root.querySelector(
      `.footer-participants-button button[aria-label*="participants list pane,[${people}]"]`,
    ),
  );
}

// Zoom does not mark the local avatar itself. Only use the dedicated
// roster label or a single avatar when the toolbar confirms a solo call.
function zoomSelf(root: Document, tiles: NodeListOf<HTMLElement>) {
  for (const label of root.querySelectorAll(
    ".participants-li .participants-item__name-label",
  )) {
    if (
      !visible(label) ||
      !/^\((?:me|you)\)$/i.test((label.textContent ?? "").trim())
    )
      continue;
    const field = label
      .closest(".participants-item__name-section")
      ?.querySelector(".participants-item__display-name");
    if (visible(field)) return nameOf(field!.textContent);
  }
  const only = tiles[0];
  if (
    tiles.length !== 1 ||
    !only?.matches(".video-avatar__avatar,.video-avatar__video-container")
  )
    return;
  const field = only.querySelector(nameSelector);
  if (zoomCount(root, 1) && visible(field)) return nameOf(field!.textContent);
}

const isMuted = (tile: Element) =>
  tile.matches('[data-muted="true"],[data-is-muted="true"]') ||
  // The second is Meet's, on the microphone mark of a muted person's tile.
  !!tile.querySelector(
    '[aria-label="Microphone muted" i],[aria-label*="unmute someone else" i]',
  );

export function participants(root: Document) {
  const zoom = provider(root.location.href) === "Zoom";
  let ownName: string | undefined;
  const known = new Map<string, { name: string; time: number }>();
  return function sample(settings: TabSettings) {
    const read = new Set<string | Element>(),
      duplicate = new Set<string>(),
      names = new Set<string>(),
      speakers = new Set<string>();
    const localNames = new Set<string>();
    const audioTiles = new Map<Element, string>();
    const tiles = root.querySelectorAll<HTMLElement>(tileSelector);
    // On one tile alone it may name the person using Nestor.
    const unsure = root.querySelectorAll(selfName).length < 2;
    if (zoom) {
      ownName = zoomSelf(root, tiles) ?? ownName;
      if (ownName) localNames.add(ownName);
    }
    const now = performance.now();
    for (const [key, item] of known)
      if (now - item.time > 8000) known.delete(key);
    if (tiles.length <= 96)
      for (const tile of tiles) {
        if (
          !visible(tile) ||
          tile.closest('[role="log"]') ||
          tile.parentElement?.closest(tileSelector)
        )
          continue;
        const teams = tile.matches(teamsVideo);
        const ring = teams ? tile.querySelector(voiceRing) : null;
        if (teams && !ring) continue;
        const id =
          tile.dataset.participantId || tile.dataset.requestedParticipantId;
        const field = tile.querySelector(nameSelector);
        if (unsure && field?.matches(selfName) && !local(tile)) continue;
        const raw =
          (teams && streamName(tile)) ||
          tile.dataset.participantName ||
          (visible(field) && field!.textContent) ||
          "";
        const own = local(tile) || /\s*\((you|me)\)$/i.test(raw);
        const name =
          nameOf(raw.replace(/\s*\((you|me)\)$/i, "")) ||
          (!raw && id && known.get(id)?.name);
        if (!name) continue;
        if (own || name === ownName) {
          localNames.add(name);
          continue;
        }
        if (id && raw) {
          if (!known.has(id) && known.size >= 96)
            known.delete(known.keys().next().value!);
          known.set(id, { name, time: now });
        }
        if (settings.participantAudio && raw) audioTiles.set(tile, name);
        const key = id || tile;
        if (read.has(key)) continue;
        read.add(key);
        if (names.has(name)) duplicate.add(name);
        names.add(name);
        if (!settings.speakerNames || isMuted(tile)) continue;
        if (
          tile.matches(
            '[data-is-speaking="true"],[data-speaking="true"],[data-active-speaker="true"]',
          ) ||
          tile.querySelector(
            '[aria-label="Speaking" i],[data-tid="speaking-indicator"][data-active="true"]',
          ) ||
          // Teams draws this ring from the person's voice.
          (ring && lit(ring))
        )
          speakers.add(name);
      }
    // Nobody else can be talking when the call itself counts two people.
    const [other] =
      zoom && ownName && names.size === 1 && zoomCount(root, 2) ? names : [];
    return {
      audioTiles: [...audioTiles].filter(
        ([, name]) => !duplicate.has(name) && !localNames.has(name),
      ) as AudioTile[],
      other,
      speakers,
      duplicate,
      localNames,
    };
  };
}
