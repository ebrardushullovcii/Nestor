import {
  participants,
  nameOf,
  visible,
  local,
  type AudioTile,
} from "./participants";
import { presenter, surface, stagePresenters } from "./presentation";
import { recentChat } from "./meeting-chat";
import type { SignalsData, Surface, TabSettings } from "./types";

interface Caption {
  time: number;
  name: string;
  node: Element;
  last: ChildNode | null;
}
export interface MeetingSample {
  data: SignalsData;
  media?: Surface | undefined;
  audioTiles?: AudioTile[];
}

const controls = [
  "speaking",
  "speaker:",
  "talking",
  "presenting",
  "sharing",
  "viewing",
  "watching",
  "shared screen",
  "shared content",
]
  .map((k) => '[aria-label*="' + k + '" i]')
  .join(",");
export function inspectMeeting(changed: WeakSet<Element>, root: Document) {
  let previousPresenter: string | undefined,
    shareId = 0;
  const freshness = new WeakMap<Element, Caption>();
  const readTiles = participants(root);
  // A recently changed caption with a dedicated author field can identify its
  // speaker. Old captions stay on screen, so ignore static lines after 2.5 s.
  function captionAuthors() {
    const authors = new Set<string>();
    const history = freshness;
    const nodes = root.querySelectorAll(
      '[data-caption-speaker], [data-tid="closed-caption-speaker-name"], [data-tid="caption-speaker-name"], .closed-caption-user-name, .live-transcription-speaker-name, [aria-label*="captions" i] [data-speaker-name]',
    );
    if (nodes.length > 64) return authors;
    for (const node of nodes) {
      if (!visible(node)) continue;
      // A caption row may have an empty author attribute and contain speech.
      // Only dedicated speaker elements can supply text.
      const name = nameOf(
        node.getAttribute("data-caption-speaker") ??
          node.getAttribute("data-speaker-name") ??
          node.textContent,
      );
      const row =
        node.closest('[data-caption-row], [role="listitem"]') ??
        node.parentElement;
      if (!name || !row) continue;
      let seen = history.get(row);
      if (
        !seen ||
        seen.name !== name ||
        seen.node !== node ||
        seen.last !== row.lastChild ||
        changed.has(row)
      ) {
        seen = { time: performance.now(), name, node, last: row.lastChild };
        history.set(row, seen);
        changed.delete(row);
      }
      if (performance.now() - seen.time < 2500) authors.add(name);
    }
    return authors;
  }

  return function sample(settings: TabSettings): MeetingSample {
    const result: SignalsData = { type: "signals", labels: [] };
    let media: Surface | undefined;
    if (
      !settings.speakerNames &&
      !settings.detectSharing &&
      !settings.participants &&
      !settings.cropPresentation
    ) {
      if (settings.meetingChat) result.chat = recentChat(root);
      return { data: result, media };
    }
    const { people, speakers, borders, duplicate, localNames, audioTiles } =
      readTiles(settings);
    const presenters =
      settings.detectSharing || settings.cropPresentation
        ? stagePresenters(root)
        : new Set<string>();
    let ownShare = [...presenters].some((name) => localNames.has(name));
    const nodes = root.querySelectorAll(controls);
    if (nodes.length > 128) return { data: result, media };
    for (const el of nodes) {
      if (!visible(el) || el.closest('[role="log"]')) continue;
      const label = el.getAttribute("aria-label")!.trim();
      if (label.length > 180) continue;
      const name = presenter(label);
      if (
        /^(?:you(?: are|[’']re)? (?:presenting|sharing)|stop (?:presenting|sharing))/i.test(
          label,
        ) ||
        (name && (local(el) || localNames.has(name)))
      )
        ownShare = true;
      if (local(el)) continue;
      if (settings.speakerNames) {
        const match =
          /^(?:active speaker|speaking|talking)\s*[:：]\s*(.+)$/iu.exec(
            label,
          ) ??
          /^(.+?)(?: is |, |, currently | \()(?:(?:currently )?speaking|talking)\)?[.]?$/iu.exec(
            label,
          );
        const speaker = nameOf(match?.[1]);
        if (speaker && !localNames.has(speaker)) speakers.add(speaker);
      }
      if ((settings.detectSharing || settings.cropPresentation) && name)
        presenters.add(name);
    }
    let remote =
      !ownShare && presenters.size === 1 ? [...presenters][0] : undefined;
    if (remote) {
      media = surface(remote, root);
      if (media && "detached" in media) remote = undefined;
    }
    if (remote !== previousPresenter) {
      previousPresenter = remote;
      shareId++;
    }
    if (remote) {
      result.shareId = shareId;
      result.labels.push("Remote presenter is presenting");
      if (settings.speakerNames || settings.participants)
        result.presenter = remote;
      if (media && "loading" in media) result.loading = true;
      else if (media && "box" in media)
        result.resolution = media.width + "×" + media.height;
    }
    if (settings.meetingChat) result.chat = recentChat(root);
    if (settings.participants) result.people = people;
    if (!settings.speakerNames) return { data: result, media };
    const candidates = speakers.size
      ? speakers
      : settings.captionNames
        ? captionAuthors()
        : new Set<string>();
    const source = candidates.size ? candidates : borders;
    const [speaker] = source;
    if (
      source.size > 1 ||
      (speaker && (duplicate.has(speaker) || localNames.has(speaker)))
    )
      result.mixed = true;
    else if (speaker) {
      if (speakers.size) result.labels.push("Active speaker: " + speaker);
      else if (candidates.size) result.captionName = speaker;
      else result.borderName = speaker;
    }
    // Two fresh caption rows may describe successive turns. Require active
    // indicators for both people before trying to separate their audio.
    if (
      source.size === 2 &&
      (speakers.size || !candidates.size) &&
      [...source].every((name) => !duplicate.has(name) && !localNames.has(name))
    )
      result.activePair = [...source] as [string, string];
    return { data: result, media, audioTiles };
  };
}
