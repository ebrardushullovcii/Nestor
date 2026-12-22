/** Only positive meeting UI labels count. A roster, a Share button or silence
 * never identifies a speaker. Avoid assigning a mixed audio chunk to one person. */
const active = /^(?:active speaker|speaking|talking)\s*[:：]\s*(.+)$/iu;
const suffix =
  /^(.+?)(?: is |, |, currently | \()(?:(?:currently )?speaking|talking)\)?[.]?$/iu;
const presentation =
  /^(?:(?:you(?:[’']re| are) )?(?:viewing|watching) (.+?)[’']s (?:shared )?screen|(.+?) is (?:now )?(?:presenting|sharing (?:their |the |a )?(?:screen|window|presentation|content))|(.+?) \(presenting\)|shared (?:screen|content) (?:from|by) (.+?))[.!]?$/iu;
const namePattern = /^[\p{L}\p{M}][\p{L}\p{M}\p{N} .’'_-]{0,69}$/u;
function presenterName(label: string) {
  const name = presentation.exec(label)?.slice(1).find(Boolean)?.trim();
  if (
    name &&
    namePattern.test(name) &&
    !/\b(?:you|me|myself|nobody|no one|not|stop|start)\b/i.test(name)
  )
    return name;
}
function activeName(label: string) {
  const name = (active.exec(label) ?? suffix.exec(label))?.[1]
    ?.trim()
    .replace(
      /(?:, |\s+\()(?:meeting )?(?:guest|unverified|organizer|host|presenter|unmuted)\)?$/iu,
      "",
    );
  if (
    !name ||
    !namePattern.test(name) ||
    /\b(?:you|me|muted|not|nobody|someone|no one|participants?|unknown|speaker|unidentified|everyone|stop|start)\b/i.test(
      name,
    )
  )
    return;
  return name;
}
export function meetingSignals(labels: readonly string[]) {
  const speakers = new Set<string>();
  const presenters = new Set<string>();
  let ownShare = false;
  for (const raw of labels) {
    const label = raw.trim();
    if (
      /^(?:you(?: are|[’']re)? (?:presenting|sharing)|stop (?:presenting|sharing))/i.test(
        label,
      )
    )
      ownShare = true;
    const presenter = presenterName(label);
    if (presenter) presenters.add(presenter);
    const name = activeName(label);
    if (!name) continue;
    speakers.add(name);
  }
  const sharing = !ownShare && presenters.size === 1;
  return {
    sharing,
    presenter: sharing ? [...presenters][0] : undefined,
    speaker: speakers.size === 1 ? ([...speakers][0] ?? null) : null,
    mixed: speakers.size > 1,
    pair: speakers.size === 2 ? [...speakers] : undefined,
  };
}

/** How long a caption line counts as speech after its last change. */
const CAPTION_MS = 2500;

type Sample = {
  time: number;
  /** From a caption, which can still show the previous person. */
  caption?: boolean;
  speaker: string | null;
  mixed: boolean;
  pair?: readonly string[] | undefined;
};
export function speakerSamples() {
  let history: Sample[] = [];
  return {
    clear() {
      history = [];
    },
    push(value: Sample) {
      history.push(value);
      while (
        history.length > 540 ||
        (history[0] && value.time - history[0].time > 90_000)
      )
        history.shift();
    },
    overlapping(this: void, start: string, end: string) {
      const from = Date.parse(start),
        to = Date.parse(end);
      let first: number | undefined;
      let pair: readonly string[] | undefined;
      let sustained = false;
      const names = new Set<string>();
      for (const sample of history) {
        if (sample.time < from || sample.time > to) continue;
        if (sample.speaker) names.add(sample.speaker);
        if (!sample.mixed) {
          first = undefined;
          continue;
        }
        if (!sample.pair) return;
        pair = sample.pair;
        for (const name of pair) names.add(name);
        first ??= sample.time;
        if (sample.time - first >= 180) sustained = true;
      }
      return sustained && names.size === 2 ? pair : undefined;
    },
    during(this: void, start: string, end: string) {
      const from = Date.parse(start),
        to = Date.parse(end);
      const heard = history.filter((s) => s.time >= from && s.time <= to);
      // Captions run behind the voice. Until the line must have changed while
      // this was being said, it may still be the previous person's.
      const matches = heard.some((s) => s.caption)
        ? heard.filter((s) => s.mixed || s.time - CAPTION_MS >= from)
        : heard;
      const names = new Set(matches.map((s) => s.speaker).filter(Boolean));
      if (matches.some((s) => s.mixed)) return { mixed: true } as const;
      if (names.size > 1)
        return matches.some((s) => s.caption)
          ? undefined
          : ({ mixed: true } as const);
      if (!names.size) return;
      const known = matches.filter((s) => s.speaker);
      if (
        known.length < 2 ||
        known.length * 2 < matches.length ||
        known[known.length - 1]!.time - known[0]!.time < 350
      )
        return;
      return known[0]?.speaker ?? undefined;
    },
  };
}
