import { useEffect, useState } from "react";
import {
  type CompanionLaunchProfileInput,
  type CompanionLaunchResult,
  type CompanionStatus,
  type ExternalBrowserMode,
  type ExternalBrowserPreferencePatch,
  type UpdateWorkspaceBehaviorInput,
} from "@nestor/contracts";

import { type Feedback } from "./settings-external-browser-parts";

import type { BrowserCompanionBridge } from "@nestor/contracts";
import { pasteAddress } from "@renderer/lib/paste-address";

export type SaveBrowserPreference = (
  patch: ExternalBrowserPreferencePatch,
) => Promise<boolean>;

export function useExternalBrowserMode(
  savedMode: ExternalBrowserMode,
  onUpdateWorkspaceBehavior: (
    input: UpdateWorkspaceBehaviorInput,
  ) => Promise<boolean | void> | void,
) {
  const [mode, setMode] = useState(savedMode);
  const [modeFailed, setModeFailed] = useState(false);
  useEffect(() => setMode(savedMode), [savedMode]);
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

  return { mode, modeFailed, chooseMode, save };
}

export function useBrowserConnection(
  companion: BrowserCompanionBridge | undefined,
) {
  const [status, setStatus] = useState<CompanionStatus | null>(null);
  const [statusReadFailed, setStatusReadFailed] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    if (!companion) return undefined;
    let alive = true;
    let receivedUpdate = false;
    companion.getStatus().then(
      (next) => {
        if (alive && !receivedUpdate) setStatus(next);
      },
      () => {
        if (!alive || receivedUpdate) return;
        setStatusReadFailed(true);
        setFeedback({
          tone: "danger",
          text: "Nestor couldn't check your browser connection. Reopen Settings to try again.",
        });
      },
    );
    const unsubscribe = companion.onStatusChanged((next) => {
      receivedUpdate = true;
      if (alive) setStatus(next);
    });
    return () => {
      alive = false;
      unsubscribe();
    };
  }, [companion]);

  const run = async <T>(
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
    action: () => Promise<CompanionLaunchResult>,
    opened: string,
    fail: string,
  ) => {
    const result = await run(key, action, fail);
    if (result)
      setFeedback(
        result.launched
          ? {
              tone: "positive",
              text: result.copiedAddress
                ? pasteAddress(result.copiedAddress)
                : opened,
            }
          : { tone: "danger", text: fail },
      );
  };
  const openExtensionsPage = (
    key: string,
    browser: Pick<CompanionLaunchProfileInput, "browserId" | "profileKey">,
  ) =>
    launch(
      key,
      () => companion!.launchProfile({ ...browser, openExtensionsPage: true }),
      "Opened your browser's extensions page.",
      "Couldn't open your browser. Open it yourself and go to its extensions page.",
    );

  return {
    companion,
    status,
    statusReadFailed,
    setStatus,
    feedback,
    setFeedback,
    busy,
    setBusy,
    run,
    launch,
    openExtensionsPage,
  };
}
export type BrowserConnection = ReturnType<typeof useBrowserConnection>;
