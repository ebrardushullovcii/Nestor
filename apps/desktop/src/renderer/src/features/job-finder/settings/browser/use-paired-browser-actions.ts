import { useEffect, useState } from "react";
import { type CompanionPairedBrowser } from "@nestor/contracts";

import { type Feedback } from "./settings-external-browser-parts";

import type {
  BrowserConnection,
  SaveBrowserPreference,
} from "./use-browser-connection";
import type { BrowserProfileSelection } from "./use-browser-profile-selection";
import { writeClipboard } from "./use-browser-pairing";

export function usePairedBrowserActions(
  connection: BrowserConnection,
  profiles: BrowserProfileSelection,
  save: SaveBrowserPreference,
) {
  const { status, companion, run, setFeedback, setStatus } = connection;
  const { pinnedId, pinnedOnline } = profiles;
  const [copiedExtensionsUrl, setCopiedExtensionsUrl] = useState(false);
  const [tests, setTests] = useState<Record<string, Feedback>>({});
  const copyExtensionsUrl = async () => {
    if (await writeClipboard("chrome://extensions")) {
      setCopiedExtensionsUrl(true);
      window.setTimeout(() => setCopiedExtensionsUrl(false), 2000);
      return;
    }
    setFeedback({
      tone: "danger",
      text: "Couldn't copy chrome://extensions. Type it into your browser address bar.",
    });
  };

  const testBrowser = async (browser: CompanionPairedBrowser) => {
    if (!companion) return;
    setTests((all) => ({
      ...all,
      [browser.id]: { tone: "neutral", text: "Checking…" },
    }));
    let result: Feedback;
    try {
      const outcome = await companion.testConnection({ browserId: browser.id });
      result = outcome.ok
        ? {
            tone: "positive",
            text:
              outcome.latencyMs === null
                ? "Working."
                : `Working · answered in ${Math.round(outcome.latencyMs)} ms.`,
          }
        : {
            tone: "danger",
            text: "No answer. Make sure this browser is open, then test again.",
          };
    } catch {
      result = { tone: "danger", text: "The test didn't finish. Try again." };
    }
    setTests((all) => ({ ...all, [browser.id]: result }));
  };

  const unpair = async (browser: CompanionPairedBrowser) => {
    if (!companion) return;
    const next = await run(
      `unpair:${browser.id}`,
      () => companion.unpairBrowser({ browserId: browser.id }),
      `Couldn't disconnect ${browser.name}. Try again.`,
    );
    if (!next) return;
    setStatus(next);
    if (pinnedId === browser.id) await save({ pinnedBrowserId: null });
    setFeedback({ tone: "neutral", text: `${browser.name} is disconnected.` });
  };

  // Clear stale per-browser test results (for example green "Working · answered
  // in 1 ms.") as soon as that browser disconnects or is removed.
  useEffect(() => {
    if (!status) return;
    const connectedIds = new Set(
      status.pairedBrowsers.filter((b) => b.connected).map((b) => b.id),
    );
    setTests((prev) => {
      let changed = false;
      const next: Record<string, Feedback> = {};
      for (const [id, result] of Object.entries(prev)) {
        if (connectedIds.has(id) || result?.tone !== "positive") {
          next[id] = result;
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [status]);

  // Clear transient "Opening <browser>…" feedback as soon as the pinned
  // browser comes online so Settings doesn't show "Opening…" alongside
  // "Connected" and "Working".
  useEffect(() => {
    if (!pinnedOnline) return;
    setFeedback((prev) =>
      prev && prev.tone === "positive" && prev.text.startsWith("Opening ")
        ? null
        : prev,
    );
  }, [pinnedOnline]);

  return { tests, copiedExtensionsUrl, copyExtensionsUrl, testBrowser, unpair };
}
