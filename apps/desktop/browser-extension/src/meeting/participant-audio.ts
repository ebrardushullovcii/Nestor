import type { LIVE_PCM_PACKET_SAMPLES } from "@nestor/contracts";
import { tileSelector, local, type AudioTile } from "./participants";
import type { ParticipantAudioData } from "./types";

// The same 96 ms packets as tab audio.
const PACKET: typeof LIVE_PCM_PACKET_SAMPLES = 1536;

interface Source {
  media: HTMLMediaElement;
  name: string;
}

// Only currently playing, audible audio from a known remote tile. No
// getUserMedia, page hooks, sender access or changes to playback.
function audioTrack(media: HTMLMediaElement) {
  if (
    !media.isConnected ||
    media.paused ||
    media.muted ||
    !media.volume ||
    local(media) ||
    media.closest('[role="log"]')
  )
    return;
  const tracks = (media.srcObject as MediaStream | null)?.getAudioTracks?.();
  if (tracks?.length !== 1) return;
  const track = tracks[0]!;
  if (!track.enabled || track.muted || track.readyState !== "live") return;
  const settings = track.getSettings();
  if (
    settings.deviceId !== track.id ||
    settings.groupId ||
    settings.displaySurface ||
    track.label !== "remote audio"
  )
    return;
  return track;
}

function candidates(tiles: readonly AudioTile[]) {
  const found = new Map<MediaStreamTrack, Source>();
  for (const [tile, name] of tiles) {
    for (const media of tile.querySelectorAll<HTMLMediaElement>(
      "audio,video",
    )) {
      if (media.closest(tileSelector) !== tile) continue;
      const track = audioTrack(media);
      if (!track) continue;
      if (
        found.has(track) ||
        [...found.values()].some((entry) => entry.name === name)
      )
        return new Map<MediaStreamTrack, Source>();
      found.set(track, { media, name });
    }
  }
  return found.size === 2 ? found : new Map<MediaStreamTrack, Source>();
}

async function pump(
  reader: ReadableStreamDefaultReader<AudioData>,
  send: (pcm: string) => void,
) {
  const pcm = new Int16Array(PACKET);
  let cursor = 0;
  let plane: Float32Array | undefined;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    try {
      const step = value.sampleRate / 16000;
      if (
        !Number.isInteger(step) ||
        step < 1 ||
        value.numberOfFrames % step !== 0
      )
        return;
      if (plane?.length !== value.numberOfFrames)
        plane = new Float32Array(value.numberOfFrames);
      value.copyTo(plane, { planeIndex: 0, format: "f32-planar" });
      for (let i = 0; i < plane.length; i += step) {
        let sum = 0;
        for (let j = 0; j < step; j++) sum += plane[i + j]!;
        pcm[cursor++] = Math.min(32767, Math.max(-32768, (sum / step) * 32768));
        if (cursor === pcm.length) {
          send(btoa(String.fromCharCode(...new Uint8Array(pcm.buffer))));
          cursor = 0;
        }
      }
    } finally {
      value.close();
    }
  }
}

export function participantAudio(send: (data: ParticipantAudioData) => void) {
  const readers = new Map<
    MediaStreamTrack,
    Source & { reader: ReadableStreamDefaultReader<AudioData> }
  >();
  const identities = new WeakMap<MediaStreamTrack, string>();
  function stop(track: MediaStreamTrack) {
    const active = readers.get(track);
    if (!active) return;
    readers.delete(track);
    void active.reader.cancel().catch(() => {});
  }
  function sync(tiles: readonly AudioTile[]) {
    const next = candidates(tiles);
    for (const [track, active] of readers) {
      const entry = next.get(track);
      if (entry?.media !== active.media || entry?.name !== active.name)
        stop(track);
    }
    for (const [track, { media, name }] of next) {
      if (readers.has(track)) continue;
      // A recycled tile can be renamed before the browser replaces its track.
      // Never reassign that live stream to a different participant.
      if (identities.has(track) && identities.get(track) !== name) continue;
      identities.set(track, name);
      try {
        const reader = new MediaStreamTrackProcessor<AudioData>({
          track,
          maxBufferSize: 3,
        }).readable.getReader();
        readers.set(track, { reader, media, name });
        const current = () => readers.get(track)?.reader === reader;
        void pump(reader, (pcm) => {
          if (current() && audioTrack(media) === track)
            send({ type: "participantAudio", name, pcm });
        })
          .catch(() => {})
          .finally(() => {
            if (current()) stop(track);
          });
      } catch {
        // Some browsers expose video processors only. Tab audio stays active.
      }
    }
  }
  return {
    sync,
    close: () => {
      for (const track of readers.keys()) stop(track);
    },
  };
}
