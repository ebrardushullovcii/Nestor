import { useEffect, useRef, useState } from "react";
import {
  externalBrowserPreferenceOf,
  type CompanionPairedBrowser,
  type CompanionStatus,
  type ExternalBrowserMode,
  type ExternalBrowserPreferencePatch,
  type JobFinderSettings,
  type UpdateWorkspaceBehaviorInput,
} from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { cn } from "@renderer/lib/cn";
import {
  FeedbackLine,
  PairedBrowserRow,
  PairingCard,
  Pill,
  ProfilePickerRow,
  companionBridge,
  ModePicker,
  profileOptionLabel,
  type Feedback,
} from "./settings-external-browser-parts";
import { SETTINGS_MEASURE_CLASS } from "./settings-row";

interface SettingsExternalBrowserSectionProps {
  onUpdateWorkspaceBehavior: (
    input: UpdateWorkspaceBehaviorInput,
  ) => Promise<boolean | void> | void;
  settings: JobFinderSettings;
}

export function SettingsExternalBrowserSection({
  onUpdateWorkspaceBehavior,
  settings,
}: SettingsExternalBrowserSectionProps) {
  const companion = companionBridge();
  const saved = externalBrowserPreferenceOf({
    externalBrowser: settings.externalBrowser ?? null,
  });
  const [mode, setMode] = useState<ExternalBrowserMode>(saved.mode);
  const [modeFailed, setModeFailed] = useState(false);
  const [status, setStatus] = useState<CompanionStatus | null>(null);
  const [profileKey, setProfileKey] = useState<string>("");
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [copied, setCopied] = useState(false);
  const [copiedExtensionsUrl, setCopiedExtensionsUrl] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [tests, setTests] = useState<Record<string, Feedback>>({});
  const pairingStartedRef = useRef<{
    knownIds: Set<string>;
    sawCode: boolean;
  } | null>(null);

  useEffect(() => setMode(saved.mode), [saved.mode]);

  useEffect(() => {
    if (!companion) return undefined;
    let alive = true;
    companion.getStatus().then(
      (next) => alive && setStatus(next),
      () =>
        alive &&
        setFeedback({
          tone: "danger",
          text: "Nestor couldn't check your browser connection. Reopen Settings to try again.",
        }),
    );
    const unsubscribe = companion.onStatusChanged((next) => {
      if (alive) setStatus(next);
    });
    return () => {
      alive = false;
      unsubscribe();
    };
  }, [companion]);

  const save = async (patch: ExternalBrowserPreferencePatch) => {
    try {
      const result = await onUpdateWorkspaceBehavior({
        externalBrowser: patch,
      });
      return result !== false;
    } catch {
      return false;
    }
  };

  const detected = status?.detectedProfiles ?? [];
  const savedProfile = detected.find(
    (profile) =>
      profile.family === saved.preferredFamily &&
      profile.profileDirectory === saved.preferredProfileDirectory,
  );
  const paired = status?.pairedBrowsers ?? [];
  const pinnedId =
    status !== null ? status.pinnedBrowserId : saved.pinnedBrowserId;
  const pinned = paired.find((browser) => browser.id === pinnedId);
  // Only use a sole-browser fallback for default profile-dropdown preselection;
  // never mask an unpinned/orphaned browser as "Connected" or "In use".
  const profileHintBrowser =
    pinned ?? (paired.length === 1 ? paired[0] : undefined);
  const matchedPinnedProfile = profileHintBrowser
    ? (detected.find(
        (profile) =>
          profileHintBrowser.browserFamily !== null &&
          profile.family === profileHintBrowser.browserFamily &&
          profileHintBrowser.profileDirectory !== null &&
          profile.profileDirectory === profileHintBrowser.profileDirectory,
      ) ??
      detected.find(
        (profile) =>
          profileHintBrowser.browserFamily !== null &&
          profile.family === profileHintBrowser.browserFamily,
      ) ??
      detected.find((profile) =>
        profileHintBrowser.name
          .toLowerCase()
          .includes(profile.browserLabel.toLowerCase()),
      ))
    : undefined;
  const fallbackDetectedProfile =
    detected.find((profile) => profile.isDefaultSystemBrowser) ?? detected[0];
  const selectedProfile =
    detected.find((profile) => profile.key === profileKey) ??
    savedProfile ??
    matchedPinnedProfile ??
    fallbackDetectedProfile;
  const pairing = status?.pairing ?? null;
  const autoPinnedIdRef = useRef<string | null>(null);

  const pin = async (browser: CompanionPairedBrowser, quiet = false) => {
    if (!companion) return;
    setBusy(`pin:${browser.id}`);
    try {
      setStatus(await companion.pinBrowser({ browserId: browser.id }));
      const ok = await save({ pinnedBrowserId: browser.id });
      if (!quiet || !ok) {
        setFeedback(
          ok
            ? { tone: "positive", text: `Nestor will use ${browser.name}.` }
            : { tone: "danger", text: "That choice was not saved. Try again." },
        );
      }
    } catch {
      setFeedback({
        tone: "danger",
        text: `Couldn't switch to ${browser.name}. Try again.`,
      });
    } finally {
      setBusy(null);
    }
  };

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

  const chooseMode = async (next: ExternalBrowserMode) => {
    if (next === mode) return;
    const previous = mode;
    setMode(next);
    setModeFailed(false);
    if (!(await save({ mode: next }))) {
      setMode(previous);
      setModeFailed(true);
    }
  };

  const chooseProfile = async (key: string) => {
    const profile = detected.find((candidate) => candidate.key === key);
    if (!profile) return;
    setProfileKey(key);
    const ok = await save({
      preferredFamily: profile.family,
      preferredProfileDirectory: profile.profileDirectory,
      preferredProfileLabel: profileOptionLabel(profile),
    });
    setFeedback(
      ok
        ? null
        : {
            tone: "danger",
            text: "That browser choice was not saved. Pick it again.",
          },
    );
  };

  const run = async <T,>(
    key: string,
    action: () => Promise<T>,
    fail: string,
  ) => {
    setBusy(key);
    try {
      return await action();
    } catch {
      setFeedback({ tone: "danger", text: fail });
      return undefined;
    } finally {
      setBusy(null);
    }
  };

  const launch = async (
    key: string,
    action: () => Promise<{ launched: boolean }>,
    opened: string,
    fail: string,
  ) => {
    const result = await run(key, action, fail);
    if (result)
      setFeedback(
        result.launched
          ? { tone: "positive", text: opened }
          : { tone: "danger", text: fail },
      );
  };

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

  const writeClipboard = async (text: string) => {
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

  const pinnedOnline = Boolean(pinned && status?.pinnedBrowserOnline);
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

  const statusPill = pinned ? (
    pinnedOnline ? (
      <Pill tone="positive">Connected · {pinned.name}</Pill>
    ) : (
      <Pill tone="warning">Pinned browser closed</Pill>
    )
  ) : paired.length > 0 ? (
    busy?.startsWith("pin:") ? (
      <Pill tone="neutral">Selecting browser…</Pill>
    ) : (
      <Pill tone="warning">Connected · choose a browser below</Pill>
    )
  ) : (
    <Pill tone="neutral">Not connected yet</Pill>
  );
  const pinnedOffline = Boolean(pinned) && !pinnedOnline;

  return (
    <div
      className="grid min-w-0 gap-3 border-t border-(--surface-panel-border) pt-3"
      data-settings-external-browser
    >
      <div className="grid min-w-0 max-w-[70ch] gap-0.5">
        <h4 className="text-(length:--text-body) font-medium leading-5 text-foreground">
          Where searches and applications run
        </h4>
        <p className="text-(length:--text-small) leading-5 text-foreground-soft">
          Connect a browser profile to use its existing sign-ins. Tabs open in a
          collapsed Nestor group by default. To use a separate window, open the
          Nestor Browser Companion extension’s settings.
        </p>
      </div>
      <ModePicker
        connected={paired.length > 0}
        onChange={(next) => void chooseMode(next)}
        value={mode}
      />
      {modeFailed ? (
        <p
          className="text-(length:--text-small) leading-5 text-destructive"
          role="alert"
        >
          That choice was not saved. Pick it again.
        </p>
      ) : null}

      {!companion ? (
        <p className="max-w-[70ch] text-(length:--text-small) leading-5 text-foreground-soft">
          Connecting your own browser isn't available in this copy of Nestor
          yet.
        </p>
      ) : (
        <div className="grid min-w-0">
          <ProfilePickerRow
            loading={status === null}
            onChoose={(key) => void chooseProfile(key)}
            profiles={detected}
            selected={selectedProfile}
          />

          <div className="grid min-w-0 gap-3 border-t border-(--surface-panel-border) py-3 last:pb-0">
            {/* Status pills share the row with 32px compact buttons, so they
                take the same 32px tier (K2) instead of sitting ~26px tall. */}
            <div className="flex min-w-0 flex-wrap items-center gap-2 [&>[data-external-browser-status]]:h-8">
              {statusPill}
              {pinnedOffline && pinned ? (
                <Button
                  disabled={busy !== null}
                  onClick={() =>
                    void launch(
                      "launch-pinned",
                      () =>
                        companion.launchProfile({
                          browserId: pinned.id,
                        }),
                      `Opening ${pinned.name}…`,
                      `Couldn't open ${pinned.name}. Open it yourself, then come back.`,
                    )
                  }
                  size="compact"
                  variant="outline"
                >
                  Open pinned browser
                </Button>
              ) : null}
              {pairing ? null : (
                <Button
                  disabled={busy !== null}
                  onClick={() => void startPairing()}
                  size="compact"
                  variant={paired.length > 0 ? "outline" : "primary"}
                >
                  Connect selected browser
                </Button>
              )}
            </div>

            {pairing ? (
              <PairingCard
                copied={copied}
                disabled={busy !== null}
                onCancel={() => void cancelPairing()}
                onCopy={() => void copyCode(pairing.code)}
                onOpenExtensions={() =>
                  void launch(
                    "launch-extensions",
                    () =>
                      companion.launchProfile({
                        profileKey:
                          pairing.targetProfileKey ??
                          selectedProfile?.key ??
                          null,
                        openExtensionsPage: true,
                      }),
                    "Opened your browser's extensions page.",
                    "Couldn't open your browser. Open it yourself and go to its extensions page.",
                  )
                }
                onRevealFolder={() =>
                  void launch(
                    "reveal",
                    () => companion.revealExtensionFolder(),
                    "Opened the Nestor extension folder.",
                    "Couldn't open the extension folder. Try again.",
                  )
                }
                pairing={pairing}
              />
            ) : null}

            <FeedbackLine
              feedback={feedback}
              testId="external-browser-feedback"
            />

            {paired.length > 0 ? (
              <ul
                aria-label="Connected browsers"
                className={cn("grid min-w-0 gap-2", SETTINGS_MEASURE_CLASS)}
              >
                {paired.map((browser) => (
                  <PairedBrowserRow
                    browser={browser}
                    copiedExtensionsUrl={copiedExtensionsUrl}
                    disabled={busy !== null}
                    isPinned={browser.id === pinned?.id}
                    key={browser.id}
                    onCopyExtensionsUrl={() => void copyExtensionsUrl()}
                    onOpenExtensions={() =>
                      void launch(
                        `launch-extensions:${browser.id}`,
                        () =>
                          companion.launchProfile({
                            browserId: browser.id,
                            openExtensionsPage: true,
                          }),
                        "Opened your browser's extensions page.",
                        "Couldn't open your browser. Open it yourself and go to its extensions page.",
                      )
                    }
                    onPin={() => void pin(browser)}
                    onRevealFolder={() =>
                      void launch(
                        "reveal",
                        () => companion.revealExtensionFolder(),
                        "Opened the Nestor extension folder.",
                        "Couldn't open the extension folder. Try again.",
                      )
                    }
                    onTest={() => void testBrowser(browser)}
                    onUnpair={() => void unpair(browser)}
                    testFeedback={tests[browser.id] ?? null}
                    testing={tests[browser.id]?.text === "Checking…"}
                  />
                ))}
              </ul>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}
