import { useEffect, useRef, useState } from "react";

import type { BrowserConnection } from "./use-browser-connection";
import type { BrowserProfileSelection } from "./use-browser-profile-selection";

export function useBrowserPairing(
  connection: BrowserConnection,
  profiles: BrowserProfileSelection,
) {
  const { status, companion, run, setStatus, setFeedback } = connection;
  const { paired, selectedProfile, pin } = profiles;
  const [copied, setCopied] = useState(false);
  const pairingStartedRef = useRef<{
    knownIds: Set<string>;
    sawCode: boolean;
  } | null>(null);
  const autoPinnedIdRef = useRef<string | null>(null);
  // A browser that finishes connecting from this screen becomes the one in
  // use when none was chosen yet, so the person isn't left one click short.
  useEffect(() => {
    const started = pairingStartedRef.current;
    if (!status || !started) return;
    if (status.pairing) {
      started.sawCode = true;
      return;
    }
    if (!started.sawCode) return;
    pairingStartedRef.current = null;
    const added = status.pairedBrowsers.find(
      (b) => !started.knownIds.has(b.id),
    );
    if (!added) return;
    setFeedback({ tone: "positive", text: `${added.name} is connected.` });
    const pinnedIsLive = status.pairedBrowsers.some(
      (b) => b.id === status.pinnedBrowserId && b.connected,
    );
    if (status.pinnedBrowserId !== added.id && !pinnedIsLive) {
      void pin(added, true);
    }
  }, [status]);

  // If exactly one browser is paired and no valid paired browser is pinned yet
  // (including when an orphaned pinnedBrowserId points to a missing record),
  // pin it automatically so runtime actions and Settings agree.
  useEffect(() => {
    if (!companion || !status) return;
    if (status.pairedBrowsers.length !== 1) return;
    const only = status.pairedBrowsers[0];
    if (!only) return;
    if (status.pinnedBrowserId === only.id) {
      autoPinnedIdRef.current = only.id;
      return;
    }
    if (autoPinnedIdRef.current === only.id) return;
    autoPinnedIdRef.current = only.id;
    void pin(only, true);
  }, [companion, status]);

  const startPairing = async () => {
    if (!companion) return;
    setCopied(false);
    pairingStartedRef.current = {
      knownIds: new Set(paired.map((b) => b.id)),
      sawCode: false,
    };
    const next = await run(
      "pair",
      () =>
        companion.startPairing({ profileKey: selectedProfile?.key ?? null }),
      "Nestor couldn't make a connection code. Try again.",
    );
    if (next) {
      setStatus(next);
      setFeedback(null);
    } else {
      pairingStartedRef.current = null;
    }
  };

  const cancelPairing = async () => {
    if (!companion) return;
    pairingStartedRef.current = null;
    const next = await run(
      "cancel",
      () => companion.cancelPairing(),
      "Couldn't cancel. Try again.",
    );
    if (next) {
      setStatus(next);
      setFeedback({ tone: "neutral", text: "Connection canceled." });
    }
  };

  const copyCode = async (code: string) => {
    if (await writeClipboard(code)) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
      return;
    }
    setFeedback({
      tone: "danger",
      text: "Couldn't copy the code. Select it and copy it yourself.",
    });
  };

  return { copied, startPairing, cancelPairing, copyCode };
}

export async function writeClipboard(text: string) {
  try {
    const bridgeCopy = window.nestor?.jobFinder?.writeClipboardText;
    if (typeof bridgeCopy === "function") {
      await bridgeCopy(text);
    } else {
      await navigator.clipboard.writeText(text);
    }
    return true;
  } catch {
    return false;
  }
}
