import type { LiveProviderStatus } from "@nestor/contracts";
import { useEffect, useState } from "react";

type Problem = { providerId: string; message: string };

/** The Providers list: which keys are saved, and adding or removing one. */
export function useProviders() {
  const bridge = window.nestor.liveAssistant;
  const [providers, setProviders] = useState<readonly LiveProviderStatus[]>();
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  useEffect(() => {
    let live = true;
    const read = () =>
      void bridge.listProviders().then((list) => live && setProviders(list));
    read();
    // A key added or removed in another list or window.
    const unsubscribe = bridge.onEvent((event) => {
      if (event.type === "status") read();
    });
    return () => {
      live = false;
      unsubscribe();
    };
  }, [bridge]);
  const run = async (
    providerId: string,
    work: () => Promise<readonly LiveProviderStatus[]>,
  ) => {
    setBusy(providerId);
    setProblem(null);
    try {
      setProviders(await work());
      return true;
    } catch (error) {
      setProblem({
        providerId,
        message: error instanceof Error ? error.message : String(error),
      });
      return false;
    } finally {
      setBusy(null);
    }
  };
  return {
    providers,
    busy,
    problem,
    connect: (providerId: string, apiKey: string) =>
      run(providerId, () => bridge.connectProvider({ providerId, apiKey })),
    disconnect: (providerId: string) =>
      run(providerId, () => bridge.disconnectProvider(providerId)),
    openKeyPage: (providerId: string) =>
      void bridge.openProviderKeyPage(providerId),
  };
}
