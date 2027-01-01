import { useCallback, useRef, useState } from "react";

export function useShortlistBlockerFocus() {
  const [dismissedBlockerKey, setDismissedBlockerKeyState] = useState<
    string | null
  >(() => readDismissedBlockerKey());
  const setDismissedBlockerKey = useCallback((next: string | null) => {
    setDismissedBlockerKeyState(next);
    writeDismissedBlockerKey(next);
  }, []);
  const [blockersExpanded, setBlockersExpanded] = useState(false);
  const dismissBlockersButtonRef = useRef<HTMLButtonElement | null>(null);
  const showBlockersButtonRef = useRef<HTMLButtonElement | null>(null);
  const pendingBlockerFocusRef = useRef<"show" | "dismiss" | null>(null);

  return {
    dismissedBlockerKey,
    setDismissedBlockerKey,
    blockersExpanded,
    setBlockersExpanded,
    dismissBlockersButtonRef,
    showBlockersButtonRef,
    pendingBlockerFocusRef,
  };
}

const BLOCKER_DISMISSED_STORAGE_KEY = "nestor.shortlisted-blocker-dismissed-v1";

function readDismissedBlockerKey(): string | null {
  try {
    return window.sessionStorage.getItem(BLOCKER_DISMISSED_STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeDismissedBlockerKey(key: string | null): void {
  try {
    if (key === null) {
      window.sessionStorage.removeItem(BLOCKER_DISMISSED_STORAGE_KEY);
    } else {
      window.sessionStorage.setItem(BLOCKER_DISMISSED_STORAGE_KEY, key);
    }
  } catch {
    // Ignore storage errors in restricted environments.
  }
}
