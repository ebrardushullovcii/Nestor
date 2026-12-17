import { captureSource } from "./capture-source";

type Plan = Parameters<typeof captureSource>[0];

// Reopen only the failed source. Never widen an application selection or
// replace an explicitly chosen microphone with the default device.
export function resilientSource(plan: Plan) {
  let current: ReturnType<typeof captureSource> | undefined;
  let closed = false;
  let finishing = false;
  let generation = 0;
  let retries = 0;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let pause = plan.waitForPauseMs;
  const media = navigator.mediaDevices;
  function lost(reason: string, denied = false) {
    ++generation;
    current?.release();
    current = undefined;
    if (denied) retries = 0;
    if (finishing) return;
    if (denied || retries >= 4) {
      plan.report(
        plan.speaker,
        reason + " Check the source, then pause and resume.",
      );
      return;
    }
    plan.report(plan.speaker, "Reconnecting… " + reason);
    const delay =
      plan.speaker === "me" && retries === 0 ? 250 : 500 * 3 ** retries;
    retries++;
    retry = setTimeout(start, delay);
  }
  function start() {
    if (closed) return;
    clearTimeout(retry);
    const id = ++generation;
    const valid = () => !closed && generation === id;
    const heartbeat = monitor(valid, retries > 0, {
      report: () => plan.report(plan.speaker, ""),
      stable: () => {
        retries = 0;
      },
    });
    const source = captureSource({
      ...plan,
      waitForPauseMs: pause,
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
  return controls(
    () => current,
    (ms) => {
      pause = ms;
    },
    {
      close,
      drain: () => {
        finishing = true;
        clearTimeout(retry);
      },
    },
  );
}
function controls(
  get: () => ReturnType<typeof captureSource> | undefined,
  update: (ms: number) => void,
  { close, drain }: { close: () => void; drain: () => void },
) {
  return {
    setPause(ms: number) {
      update(ms);
      get()?.setPause(ms);
    },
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
  { report, stable }: { report: () => void; stable: () => void },
) {
  let started: number | undefined;
  return () => {
    if (!valid() || !recovering) return;
    if (started === undefined) {
      started = Date.now();
      report();
    } else if (Date.now() - started > 10000) {
      recovering = false;
      stable();
    }
  };
}
