import {
  readDismissedBlockerKey,
  writeDismissedBlockerKey,
} from "./use-employer-blocker-notice";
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
