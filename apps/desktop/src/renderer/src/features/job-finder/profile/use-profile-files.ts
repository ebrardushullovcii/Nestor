import { useCallback, useEffect, useRef, useState } from "react";
import type { CandidateAsset, CandidateAssetKind } from "@nestor/contracts";
import { kindOptions } from "./profile-file-kinds";

/** Fired by Applications when it approves a letter into the person's files. */
const PROFILE_FILES_CHANGED_EVENT = "nestor:candidate-assets-changed";

function useRequestedAssetKind(
  requestedKind: string | null,
  assets: readonly CandidateAsset[],
) {
  const requestedKinds = (requestedKind ?? "")
    .split(",")
    .flatMap((value) =>
      kindOptions.filter((option) => option.value === value.trim()),
    )
    .map((option) => option.value);
  const requestedKey = requestedKinds.join(",");
  // Arriving from a card that asked for a transcript starts on Transcript.
  const [kind, setKind] = useState<CandidateAssetKind>(
    () => requestedKinds[0] ?? "portfolio",
  );
  useEffect(() => {
    if (!requestedKey) return;
    const kinds = requestedKey.split(",") as CandidateAssetKind[];
    const held = new Set(
      assets
        .filter((asset) => asset.deletedAt === null)
        .map((asset) => asset.kind),
    );
    setKind(kinds.find((value) => !held.has(value)) ?? kinds[0]!);
  }, [requestedKey, assets]);

  return { kind, setKind };
}

export function useProfileFiles(requestedKind: string | null) {
  const mountedRef = useRef(true);
  const [assets, setAssets] = useState<readonly CandidateAsset[]>([]);
  const { kind, setKind } = useRequestedAssetKind(requestedKind, assets);
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const [loadState, setLoadState] = useState<"loading" | "ready" | "error">(
    "loading",
  );
  const [status, setStatus] = useState<string | null>(null);

  const refreshAssets = useCallback(async (message?: string) => {
    try {
      const result = await window.nestor.jobFinder.listCandidateAssets({
        includeDeleted: true,
      });
      if (!mountedRef.current) return false;
      setAssets(result.assets);
      setLoadState("ready");
      setStatus(message ?? null);
      return true;
    } catch {
      if (!mountedRef.current) return false;
      setLoadState("error");
      setStatus("Your files could not be loaded.");
      return false;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void refreshAssets();
    const onChanged = () => void refreshAssets();
    window.addEventListener(PROFILE_FILES_CHANGED_EVENT, onChanged);
    return () => {
      mountedRef.current = false;
      window.removeEventListener(PROFILE_FILES_CHANGED_EVENT, onChanged);
    };
  }, [refreshAssets]);

  return {
    assets,
    mountedRef,
    kind,
    setKind,
    pendingAction,
    setPendingAction,
    loadState,
    status,
    setStatus,
    refreshAssets,
  };
}

export type ProfileFilesState = ReturnType<typeof useProfileFiles>;
