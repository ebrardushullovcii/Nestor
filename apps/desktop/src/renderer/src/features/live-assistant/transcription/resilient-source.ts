import type { LiveSoundReport } from "@nestor/contracts";
import { captureSource } from "./capture-source";

type Plan = Omit<Parameters<typeof captureSource>[0], "report"> & {
  /** Why the source is not heard. Its next packet says it is back. */
  failed: (problem: LiveSoundReport["problem"]) => void;
};

// Reopen only the failed source. Never widen an application selection or
// replace an explicitly chosen microphone with the default device.
export function resilientSource(plan: Plan) {
  let current: ReturnType<typeof captureSource> | undefined;
  let closed = false;
  let finishing = false;
  let generation = 0;
  let retries = 0;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const media = navigator.mediaDevices;
  function lost(reason: string, denied = false) {
    ++generation;
    current?.release();
    current = undefined;
    if (denied) retries = 0;
    if (finishing) return;
    const state = denied ? "refused" : "reconnecting";
    plan.failed({ state, message: reason.slice(0, 500) });
    if (denied) return;
    // A closed app or an unplugged headset may be back at any moment, and
    // what is said until then is lost: never give up, only slow down.
    const delay = retries < 60 ? Math.min(250 * 2 ** retries, 1000) : 3000;
    retries++;
    retry = setTimeout(start, delay);
  }
  function start() {
    if (closed) return;
    clearTimeout(retry);
    const id = ++generation;
    const valid = () => !closed && generation === id;
    const heartbeat = monitor(valid, retries > 0, () => {
      retries = 0;
    });
    const source = captureSource({
      ...plan,
      heartbeat,
      report: (_, message, denied) => {
        if (valid()) lost(message, denied);
      },
      send: async (chunk) => {
        if (valid()) await plan.send(chunk);
      },
    });
    if (valid()) current = source;
    else source.release();
  }
  function devicesChanged() {
    if (!closed && !finishing && !current && retries && plan.speaker === "me") {
      retries = 1;
      start();
    }
  }
  start();
  media?.addEventListener?.("devicechange", devicesChanged);
  function close() {
    closed = true;
    clearTimeout(retry);
    media?.removeEventListener?.("devicechange", devicesChanged);
  }
  return controls(() => current, {
    close,
    drain: () => {
      finishing = true;
      clearTimeout(retry);
    },
  });
}
function controls(
  get: () => ReturnType<typeof captureSource> | undefined,
  { close, drain }: { close: () => void; drain: () => void },
) {
  return {
    release() {
      close();
      get()?.release();
    },
    async finish() {
      drain();
      try {
        await get()?.finish();
      } finally {
        close();
      }
    },
  };
}
function monitor(
  valid: () => boolean,
  recovering: boolean,
  stable: () => void,
) {
  let started: number | undefined;
  return () => {
    if (!valid() || !recovering) return;
    started ??= Date.now();
    if (Date.now() - started > 10000) {
      recovering = false;
      stable();
    }
  };
}
