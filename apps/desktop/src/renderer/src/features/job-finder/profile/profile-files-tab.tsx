import type { CandidateAsset, CandidateAssetKind } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { Disclosure } from "@renderer/components/ui/disclosure";
import { FormSelect } from "../shared/form-select";
import { ProfileSectionHeader } from "../shared/profile-section-header";
import { kindOptions } from "./profile-file-kinds";
import { useProfileFiles } from "./use-profile-files";
import { buildProfileFileActions } from "./profile-file-actions";
import { renderProfileFileRow, ProfileRemovedFiles } from "./profile-file-rows";

export function ProfileFilesTab({
  requestedKind = null,
}: {
  /**
   * The kinds a link asked for (`?kind=portfolio,transcript`). The picker
   * starts on the first one the person has no file of yet.
   */
  requestedKind?: string | null;
} = {}) {
  const files = useProfileFiles(requestedKind);
  const fileActions = buildProfileFileActions(files);
  const { addFile } = fileActions;
  const {
    kind,
    setKind,
    refreshAssets,
    loadState,
    status,
    pendingAction,
    assets,
  } = files;
  const activeAssets = assets.filter((asset) => asset.deletedAt === null);
  const reusableAssets = activeAssets.filter((asset) => !asset.forJob);
  const jobSpecificAssets = activeAssets.filter((asset) =>
    Boolean(asset.forJob),
  );
  const removedAssets = assets.filter(
    (asset) =>
      asset.deletedAt !== null &&
      Date.parse(asset.deletedAt) > Date.now() - 7 * 24 * 60 * 60 * 1_000,
  );
  const controlsDisabled = pendingAction !== null || loadState === "loading";

  const renderAssetRow = (asset: CandidateAsset) =>
    renderProfileFileRow(asset, fileActions, controlsDisabled);
  return (
    <section className="grid grid-cols-[minmax(0,1fr)] content-start gap-(--gap-card)">
      <ProfileSectionHeader
        description="Extra files an application form may ask for: a portfolio, transcript, certificate, or work sample. When a form has a matching upload, Job Finder attaches the file for you. Your resume is handled above. Files are copied into Job Finder's own folder on this device."
        eyebrow="Files"
        title="Files for applications"
      />

      <div className="flex min-w-0 flex-wrap items-end gap-3">
        <div className="grid min-w-0 gap-1.5 text-sm text-foreground-soft">
          <label htmlFor="profile-file-kind">What is the file?</label>
          <FormSelect
            disabled={controlsDisabled}
            onValueChange={(value) => setKind(value as CandidateAssetKind)}
            options={kindOptions}
            triggerId="profile-file-kind"
            value={kind}
          />
        </div>
        <Button
          disabled={controlsDisabled}
          onClick={() => void addFile()}
          pending={pendingAction === "import"}
          // Beside the 40px select: the field tier, so both match (K2).
          size="field"
          type="button"
          variant="outline"
        >
          Add a file
        </Button>
        {loadState === "error" ? (
          <Button
            disabled={pendingAction !== null}
            onClick={() => void refreshAssets()}
            size="compact"
            type="button"
            variant="ghost"
          >
            Retry
          </Button>
        ) : null}
      </div>

      {status ? (
        <p
          aria-live="polite"
          className="min-w-0 break-words text-(length:--text-description) text-foreground-soft"
          role="status"
        >
          {status}
        </p>
      ) : null}

      {loadState === "ready" && activeAssets.length === 0 ? (
        <p className="rounded-(--radius-field) border border-dashed border-(--border-strong) px-4 py-3 text-sm leading-6 text-foreground-soft">
          No files yet. Add one only if the applications you go for ask for it;
          most forms need just the resume.
        </p>
      ) : null}

      {reusableAssets.length > 0 ? (
        <ul aria-label="Your files" className="grid gap-2">
          {reusableAssets.map(renderAssetRow)}
        </ul>
      ) : null}

      {jobSpecificAssets.length > 0 ? (
        <div className="grid min-w-0 gap-2 border-t border-(--surface-panel-border) pt-3">
          <Disclosure
            contentClassName="pt-2"
            defaultOpen={reusableAssets.length === 0}
            summary={`Per-job cover letters & drafts (${jobSpecificAssets.length})`}
          >
            <ul aria-label="Per-job files" className="grid gap-2">
              {jobSpecificAssets.map(renderAssetRow)}
            </ul>
          </Disclosure>
        </div>
      ) : null}

      {removedAssets.length > 0 ? (
        <ProfileRemovedFiles
          assets={removedAssets}
          fileActions={fileActions}
          controlsDisabled={controlsDisabled}
        />
      ) : null}
    </section>
  );
}
