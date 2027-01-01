import {
  type DailyRunState,
  type UpdateDailyRunInput,
} from "@nestor/contracts";
import type { useToast } from "@renderer/components/ui/toast";
import { useCallback, useEffect, useRef, useState } from "react";

function describeError(error: unknown): string {
  return error instanceof Error
    ? error.message.replace(
        /^Error invoking remote method '[^']+': (Error: )?/u,
        "",
      ) || "Something went wrong."
    : "Something went wrong.";
}
export function useDailyScheduleDrafts() {
  const [timeDraft, setTimeDraft] = useState("09:00");
  const [capDraft, setCapDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const lastPersistedTimeRef = useRef<string | null>(null);
  const lastPersistedCapRef = useRef<number | null | undefined>(undefined);
  const syncDrafts = useCallback((next: DailyRunState, force = false) => {
    if (force || next.schedule.timeLocal !== lastPersistedTimeRef.current) {
      lastPersistedTimeRef.current = next.schedule.timeLocal;
      setTimeDraft(next.schedule.timeLocal);
    }
    if (force || next.schedule.dailySendCap !== lastPersistedCapRef.current) {
      lastPersistedCapRef.current = next.schedule.dailySendCap;
      setCapDraft(
        next.schedule.dailySendCap === null
          ? ""
          : String(next.schedule.dailySendCap),
      );
    }
  }, []);
  return {
    timeDraft,
    setTimeDraft,
    capDraft,
    setCapDraft,
    busy,
    setBusy,
    syncDrafts,
  };
}
export function useDailyRunState(input: {
  bridge: typeof window.nestor.dailyRun | undefined;
  drafts: ReturnType<typeof useDailyScheduleDrafts>;
}) {
  const { bridge } = input;
  const { syncDrafts } = input.drafts;
  const [state, setState] = useState<DailyRunState | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!bridge) return undefined;
    let cancelled = false;
    void bridge
      .getState()
      .then((initial) => {
        if (cancelled) return;
        setState(initial);
        syncDrafts(initial, true);
      })
      .catch(() => undefined);
    const unsub = bridge.onChange((next) => {
      if (cancelled) return;
      setState(next);
      syncDrafts(next);
    });
    return () => {
      cancelled = true;
      unsub();
    };
  }, [bridge, syncDrafts]);
  return { state, setState, busy, setBusy };
}
export function useDailyRunActions(input: {
  bridge: typeof window.nestor.dailyRun | undefined;
  showToast: ReturnType<typeof useToast>["showToast"];
  connection: ReturnType<typeof useDailyRunState>;
  drafts: ReturnType<typeof useDailyScheduleDrafts>;
}) {
  const { bridge, showToast } = input;
  const { setState, setBusy } = input.connection;
  const { syncDrafts } = input.drafts;
  const applyUpdate = useCallback(
    async (patch: UpdateDailyRunInput) => {
      if (!bridge) return;
      setBusy(true);
      try {
        const next = await bridge.update(patch);
        setState(next);
        syncDrafts(next);
      } catch (error) {
        showToast({ title: describeError(error), tone: "warning" });
      } finally {
        setBusy(false);
      }
    },
    [bridge, showToast, syncDrafts],
  );

  const runAction = useCallback(
    async (action: "run_now" | "pause" | "resume" | "stop") => {
      if (!bridge) return;
      setBusy(true);
      try {
        const next = await bridge.action({ action });
        setState(next);
      } catch (error) {
        showToast({ title: describeError(error), tone: "warning" });
      } finally {
        setBusy(false);
      }
    },
    [bridge, showToast],
  );

  return { applyUpdate, runAction };
}
