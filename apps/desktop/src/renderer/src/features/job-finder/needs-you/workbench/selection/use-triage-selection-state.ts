import { useRef, useState } from "react";
import type { OlderResult } from "../../list/rows/older-waiting";

export function useTriageSelectionState() {
  const [selected, setSelected] = useState<ReadonlySet<number>>(new Set());
  const [together, setTogether] = useState<{
    taskIds: number[];
    formText?: string;
  }>();
  const [busy, setBusy] = useState(false);
  const inputs = useRef(new Map<string, HTMLElement>());
  const [olderResult, setOlderResult] = useState<OlderResult | null>(null);
  // Where focus goes once the answered card (`from`) has left the screen.
  const [focusNext, setFocusNext] = useState<{
    from: string;
    to: string | null;
  } | null>(null);
  return {
    selected,
    setSelected,
    together,
    setTogether,
    busy,
    setBusy,
    inputs,
    olderResult,
    setOlderResult,
    focusNext,
    setFocusNext,
  };
}
