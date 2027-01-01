import type { CandidateAsset, CandidateAssetKind } from "@nestor/contracts";
import { getJobFinderErrorDetail } from "../../shared/notices/describe-failure";
import { formatKind } from "./profile-file-kinds";
import type { ProfileFilesState } from "./use-profile-files";

export function buildProfileFileActions({
  pendingAction,
  setPendingAction,
  setStatus,
  kind,
  refreshAssets,
  mountedRef,
}: ProfileFilesState) {
  async function addFile() {
    if (pendingAction) return;
    setPendingAction("import");
    setStatus(null);
    try {
      const result = await window.nestor.jobFinder.importCandidateAsset({
        kind,
        sensitivity: "sensitive",
        // Every file added here is added in order to be attached; the old
        // "only stored on this device" choice hid the file from every form.
        consentScope: "job_application_attachment",
        retention: "until_deleted",
      });
      if (result.status === "cancelled") {
        setStatus(null);
      } else {
        await refreshAssets(`Added ${result.asset.originalName}.`);
      }
    } catch (error) {
      setStatus(
        getJobFinderErrorDetail(error) ?? "That file could not be added.",
      );
    } finally {
      if (mountedRef.current) setPendingAction(null);
    }
  }

  async function removeFile(asset: CandidateAsset) {
    if (pendingAction) return;
    setPendingAction(asset.id);
    setStatus(null);
    try {
      await window.nestor.jobFinder.deleteCandidateAsset({
        assetId: asset.id,
      });
      await refreshAssets(
        `Removed ${asset.originalName}. Restore it within 7 days if you change your mind.`,
      );
    } catch {
      setStatus(`${asset.originalName} could not be removed. Try again.`);
    } finally {
      if (mountedRef.current) setPendingAction(null);
    }
  }

  async function restoreFile(asset: CandidateAsset) {
    if (pendingAction) return;
    setPendingAction(`restore:${asset.id}`);
    setStatus(null);
    try {
      const result = await window.nestor.jobFinder.restoreCandidateAsset({
        assetId: asset.id,
        retention: asset.retention,
      });
      await refreshAssets(`Restored ${result.asset.originalName}.`);
    } catch {
      setStatus(
        `${asset.originalName} could not be restored. The saved copy may be gone.`,
      );
    } finally {
      if (mountedRef.current) setPendingAction(null);
    }
  }

  async function changeFileKind(
    asset: CandidateAsset,
    nextKind: CandidateAssetKind,
  ) {
    if (pendingAction || nextKind === asset.kind) return;
    setPendingAction(`kind:${asset.id}`);
    setStatus(null);
    try {
      await window.nestor.jobFinder.updateCandidateAssetKind({
        assetId: asset.id,
        kind: nextKind,
      });
      await refreshAssets(
        `Changed ${asset.originalName} to ${formatKind(nextKind)}.`,
      );
    } catch (error) {
      setStatus(
        getJobFinderErrorDetail(error) ??
          `${asset.originalName} could not be updated.`,
      );
    } finally {
      if (mountedRef.current) setPendingAction(null);
    }
  }

  return {
    addFile,
    removeFile,
    restoreFile,
    changeFileKind,
    openFile: (asset: CandidateAsset) => openSavedProfileFile(asset, setStatus),
    pendingAction,
  };
}

async function openSavedProfileFile(
  asset: CandidateAsset,
  setStatus: ProfileFilesState["setStatus"],
) {
  setStatus(null);
  try {
    const result = await window.nestor.jobFinder.openCandidateAsset({
      assetId: asset.id,
    });
    if (result.outcome !== "opened") {
      setStatus(
        result.outcome === "not_found"
          ? `${asset.originalName} is no longer saved. Add it again if you still need it.`
          : `${asset.originalName} could not be opened on this device.`,
      );
    }
  } catch {
    setStatus(`${asset.originalName} could not be opened. Try again.`);
  }
}

export type ProfileFileActions = ReturnType<typeof buildProfileFileActions>;
