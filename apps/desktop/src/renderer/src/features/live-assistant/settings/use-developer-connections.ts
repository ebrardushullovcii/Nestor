import type { LiveDeveloperConnection } from "@nestor/contracts";
import { useCallback, useEffect, useState } from "react";
import { failureText } from "../shell/attempt";

type Connections = readonly LiveDeveloperConnection[] | null;
/** As last read, so opening the settings again shows them at once. */
let last: Connections | undefined;

/** What each tool can do now; looked at again when the window is back in front, from a terminal. */
export function useDeveloperConnections() {
  const [connections, setConnections] = useState(last);
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const read = useCallback(async () => {
    setBusy(true);
    try {
      last = await window.nestor.liveAssistant.developerConnections();
      setConnections(last);
      setProblem("");
    } catch (reason) {
      setProblem(failureText(reason));
    } finally {
      setBusy(false);
    }
  }, []);
  useEffect(() => {
    const again = () => void read();
    again();
    window.addEventListener("focus", again);
    return () => window.removeEventListener("focus", again);
  }, [read]);
  return { connections, problem, busy, read };
}
