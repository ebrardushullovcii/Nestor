import type { LiveProviderStatus } from "@nestor/contracts";
import { useCallback, useEffect, useState } from "react";
import { failureText } from "../shell/attempt";
import { providerRoute } from "../settings/answer-route";
import { useLiveValue } from "../state/live-store";

type Problem = { providerId: string; message: string };

/** The Providers list: which keys are saved, and adding or removing one. */
export function useProviders() {
  const bridge = window.nestor.liveAssistant;
  const [providers, setProviders] = useState<readonly LiveProviderStatus[]>();
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [unread, setUnread] = useState("");
  /** The company that answers, once it has a key. */
  const inUse = useLiveValue(({ status, settings }) =>
    providerRoute(status) ? settings.answer.providerId : null,
  );
  const read = useCallback(() => {
    setUnread("");
    bridge
      .listProviders()
      .then(setProviders, (reason: unknown) => setUnread(failureText(reason)));
  }, [bridge]);
  useEffect(() => {
    read();
    // A key added or removed in another list or window.
    const unsubscribe = bridge.onEvent((event) => {
      if (event.type === "status") read();
    });
    return unsubscribe;
  }, [bridge, read]);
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
      setProblem({ providerId, message: failureText(error) });
      return false;
    } finally {
      setBusy(null);
    }
  };
  return {
    providers,
    inUse,
    unread,
    read,
    busy,
    problem,
    /** Without a key it uses the one already saved. */
    connect: (providerId: string, apiKey?: string) =>
      run(providerId, () => bridge.connectProvider({ providerId, apiKey })),
    disconnect: (providerId: string) =>
      run(providerId, () => bridge.disconnectProvider(providerId)),
    openKeyPage: (providerId: string) =>
      void bridge
        .openProviderKeyPage(providerId)
        .catch((reason: unknown) =>
          setProblem({ providerId, message: failureText(reason) }),
        ),
  };
}
