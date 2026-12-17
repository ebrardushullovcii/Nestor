/* global getComputedStyle, performance */
import { provider } from "./protocol.mjs";
// Only return a visible name from a dedicated participant field. Provider IDs
// and tile identities live in this document and never travel to the desktop.
// Teams web's light meeting client renders remote streams in a stage menu.
// Its self preview can move inside the grid when a share ends. Only remote
// video tiles carry the voice outline. Never use an arbitrary test ID as a name.
export const teamsStage =
  '[data-tid="stage-layout"] [data-tid="only-videos-wrapper"]';
const teamsVideo = teamsStage + ' [data-stream-type="Video"][data-tid]';
export function streamName(tile) {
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
const nameSelector = [
  '[data-tid="participant-name"]',
  '[data-tid="display-name"]',
  "[data-self-name]",
  ".video-avatar__avatar-title",
  ".video-avatar__avatar-name",
].join(",");
const self = '[data-is-self="true"],[data-self="true"],[data-is-local="true"]';

export function nameOf(text) {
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
export function visible(node) {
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
export function local(node) {
  return !!node.closest(self);
}

const voiceRing = '[data-tid="voice-level-stream-outline"]';

function highlighted(tile, ring) {
  // Teams light paints the active ring on a pseudo-element, independently
  // of focus or selection on the tile. Its idle border is transparent.
  const style = ring
    ? getComputedStyle(ring, "::before")
    : getComputedStyle(tile);
  if (ring && (!visible(ring) || style.opacity !== "1")) return false;
  const color =
    Number.parseFloat(style.outlineWidth) >= 2 && style.outlineStyle !== "none"
      ? style.outlineColor
      : Number.parseFloat(style.borderTopWidth) >= 2 &&
          style.borderTopStyle !== "none"
        ? style.borderTopColor
        : "";
  const rgb = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(color)?.slice(1).map(Number);
  return (
    rgb && Math.max(...rgb) - Math.min(...rgb) > 65 && Math.max(...rgb) > 130
  );
}

// Zoom does not mark the local avatar itself. Only use the dedicated
// roster label or a single avatar when the toolbar confirms a solo call.
function zoomSelf(root, tiles) {
  for (const label of root.querySelectorAll(
    ".participants-li .participants-item__name-label",
  )) {
    if (!visible(label) || !/^\((?:me|you)\)$/i.test(label.textContent.trim()))
      continue;
    const field = label
      .closest(".participants-item__name-section")
      ?.querySelector(".participants-item__display-name");
    if (visible(field)) return nameOf(field.textContent);
  }
  if (
    tiles.length !== 1 ||
    !tiles[0].matches(".video-avatar__avatar,.video-avatar__video-container")
  )
    return;
  const count = root.querySelector(
    '.footer-participants-button button[aria-label*="participants list pane,[1]"]',
  );
  const field = tiles[0].querySelector(nameSelector);
  if (visible(count) && visible(field)) return nameOf(field.textContent);
}

export function participants(root) {
  const zoom = provider(root.location.href) === "Zoom";
  let ownName;
  const known = new Map();
  return function read(settings) {
    const people = new Map(),
      duplicate = new Set(),
      names = new Set(),
      speakers = new Set(),
      borders = new Set();
    const localNames = new Set();
    const audioTiles = new Map();
    let hasVoiceRing = false;
    const tiles = root.querySelectorAll(tileSelector);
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
        const raw =
          (teams && streamName(tile)) ||
          tile.dataset.participantName ||
          (visible(field) && field.textContent) ||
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
            known.delete(known.keys().next().value);
          known.set(id, { name, time: now });
        }
        if (settings.participantAudio && raw) audioTiles.set(tile, name);
        const key = id || tile;
        if (people.has(key)) continue;
        if (names.has(name)) duplicate.add(name);
        names.add(name);
        const person = { name };
        if (
          tile.matches('[data-muted="true"],[data-is-muted="true"]') ||
          tile.querySelector('[aria-label="Microphone muted" i]')
        )
          person.muted = true;
        if (
          tile.matches('[data-hand-raised="true"]') ||
          tile.querySelector('[aria-label="Hand raised" i]')
        )
          person.hand = true;
        if (
          tile.matches('[data-video-off="true"]') ||
          tile.querySelector('[aria-label="Camera off" i]')
        )
          person.cameraOff = true;
        people.set(key, person);
        if (settings.speakerNames && !person.muted) {
          if (
            tile.matches(
              '[data-is-speaking="true"],[data-speaking="true"],[data-active-speaker="true"]',
            ) ||
            tile.querySelector(
              '[aria-label="Speaking" i],[data-tid="speaking-indicator"][data-active="true"]',
            )
          )
            speakers.add(name);
          if (settings.visualSpeaker && highlighted(tile, ring)) {
            borders.add(name);
            if (ring) hasVoiceRing = true;
          }
        }
      }
    // A dedicated audio indicator also works in a one-to-one call. A
    // generic colored border on the only tile could just be focus.
    if (names.size < 2 && !hasVoiceRing) borders.clear();
    return {
      audioTiles: [...audioTiles].filter(
        ([, name]) => !duplicate.has(name) && !localNames.has(name),
      ),
      people: [...people.values()].slice(0, 24),
      speakers,
      borders,
      duplicate,
      localNames,
    };
  };
}
