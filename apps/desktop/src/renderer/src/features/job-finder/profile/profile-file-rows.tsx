import { formatDate } from "@renderer/lib/format-date";
import type { CandidateAsset, CandidateAssetKind } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { kindOptions, formatKind } from "./profile-file-kinds";
import type { ProfileFileActions } from "./profile-file-actions";

function formatByteSize(byteSize: number) {
  if (byteSize < 1024) return `${byteSize} B`;
  if (byteSize < 1024 * 1024) return `${Math.round(byteSize / 1024)} KB`;
  return `${(byteSize / (1024 * 1024)).toFixed(1)} MB`;
}

export function renderProfileFileRow(
  asset: CandidateAsset,
  { openFile, removeFile, changeFileKind, pendingAction }: ProfileFileActions,
  controlsDisabled: boolean,
) {
  const compatibleKinds = kindOptions.filter(
    (option) =>
      option.value === asset.kind || option.mimes.includes(asset.mime),
  );
  return (
    <li
      className="flex flex-wrap items-center justify-between gap-3 rounded-(--radius-field) border border-(--surface-panel-border) bg-background/45 px-3 py-3"
      key={asset.id}
    >
      <div className="min-w-0 flex-1">
        <p className="min-w-0 break-words text-sm font-semibold text-(--text-headline)">
          {asset.originalName}
        </p>
        <p className="text-(length:--text-description) text-foreground-soft">
          {formatKind(asset.kind)} · {formatByteSize(asset.byteSize)} · Added{" "}
          {formatDate(asset.createdAt)}
        </p>
        {asset.forJob ? (
          <p className="text-(length:--text-description) text-foreground-soft">
            Written for {asset.forJob.title} at {asset.forJob.company}; only
            attached to that application.
          </p>
        ) : null}
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
        {!asset.forJob && compatibleKinds.length > 1 ? (
          <select
            aria-label={`Category for ${asset.originalName}`}
            className="h-8 rounded-(--radius-field) border border-(--field-border) bg-card px-2 text-(length:--text-small) text-foreground outline-none focus-visible:border-(--field-focus-border) focus-visible:shadow-(--field-focus-shadow)"
            disabled={controlsDisabled}
            onChange={(event) =>
              void changeFileKind(
                asset,
                event.target.value as CandidateAssetKind,
              )
            }
            title="Change file category"
            value={asset.kind}
          >
            {compatibleKinds.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        ) : null}
        <Button
          aria-label={`Open ${asset.originalName}`}
          disabled={controlsDisabled}
          onClick={() => void openFile(asset)}
          size="toolbar"
          type="button"
          variant="ghost"
        >
          Open
        </Button>
        <Button
          aria-label={`Remove ${asset.originalName}`}
          // The same quiet Remove as every other Profile tab.
          className="text-foreground-soft hover:text-destructive"
          disabled={controlsDisabled}
          onClick={() => void removeFile(asset)}
          pending={pendingAction === asset.id}
          size="toolbar"
          type="button"
          variant="ghost"
        >
          Remove
        </Button>
      </div>
    </li>
  );
}

export function ProfileRemovedFiles({
  assets: removedAssets,
  fileActions,
  controlsDisabled,
}: {
  assets: readonly CandidateAsset[];
  fileActions: ProfileFileActions;
  controlsDisabled: boolean;
}) {
  const { pendingAction, restoreFile } = fileActions;
  return (
    <div className="grid min-w-0 gap-2 border-t border-(--surface-panel-border) pt-4">
      <h3 className="text-sm font-semibold text-(--text-headline)">Removed</h3>
      <p className="text-(length:--text-description) text-foreground-soft">
        Removed files are not attached to anything. Each one is deleted for good
        seven days after it was removed.
      </p>
      <ul aria-label="Removed files" className="grid gap-2">
        {removedAssets.map((asset) => (
          <li
            className="flex flex-wrap items-center justify-between gap-3 rounded-(--radius-field) border border-(--surface-panel-border) bg-background/45 px-3 py-3"
            key={asset.id}
          >
            <div className="min-w-0">
              <p className="min-w-0 break-words text-sm font-semibold text-(--text-headline)">
                {asset.originalName}
              </p>
              <p className="text-(length:--text-description) text-foreground-soft">
                {formatKind(asset.kind)}
                {asset.lifecycle?.purgeAt
                  ? ` · Deleted for good on ${formatDate(asset.lifecycle.purgeAt)}`
                  : ""}
              </p>
            </div>
            <Button
              aria-label={`Restore ${asset.originalName}`}
              disabled={controlsDisabled}
              onClick={() => void restoreFile(asset)}
              pending={pendingAction === `restore:${asset.id}`}
              size="compact"
              type="button"
              variant="secondary"
            >
              Restore
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}
