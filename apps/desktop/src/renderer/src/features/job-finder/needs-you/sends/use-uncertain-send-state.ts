import { useToast } from "@renderer/components/ui/toast";
import { useEffect, useRef, useState } from "react";

export function useUncertainSendState() {
  const { showToast } = useToast();
  // Each row tracks its own work. One shared busy flag locked every row,
  // navigation and Hide list while a single row was checked.
  // The value says which answer is being saved, so only that button spins.
  const [settlingIds, setSettlingIds] = useState<ReadonlyMap<number, boolean>>(
    () => new Map(),
  );
  const [checkingIds, setCheckingIds] = useState<ReadonlySet<number>>(
    () => new Set(),
  );
  // The same in-flight rows, readable from inside a running Check all loop.
  const inFlightRef = useRef<Set<number>>(new Set());
  const [checkingAll, setCheckingAll] = useState<{
    completed: number;
    total: number;
    stopping: boolean;
  } | null>(null);
  const [findings, setFindings] = useState<Readonly<Record<number, string>>>(
    {},
  );
  const [checkedUncertainIds, setCheckedUncertainIds] = useState<
    ReadonlySet<number>
  >(() => new Set());
  const stopAllRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      stopAllRef.current = true;
    };
  }, []);
  return {
    showToast,
    settlingIds,
    setSettlingIds,
    checkingIds,
    setCheckingIds,
    inFlightRef,
    checkingAll,
    setCheckingAll,
    findings,
    setFindings,
    checkedUncertainIds,
    setCheckedUncertainIds,
    stopAllRef,
    mountedRef,
  };
}
