import { dayNameInSentence } from "@renderer/lib/day-names";
import { ProfileRemoveMenu } from "../background/records/profile-remove-menu";
import type { CandidateAsset, CandidateAssetKind } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { kindOptions, formatKind } from "./profile-file-kinds";
import type { ProfileFileActions } from "./profile-file-actions";

function formatByteSize(byteSize: number) {
  if (byteSize < 1024) return `${byteSize} B`;
  if (byteSize < 1024 * 1024) return `${Math.round(byteSize / 1024)} KB`;
  return `${(byteSize / (1024 * 1024)).toFixed(1)} MB`;
}

function fileDayLabel(value: string, absolutePrefix = ""): string {
  const day = dayNameInSentence(new Date(value), new Date());
  if (!day || day === "today" || day === "tomorrow" || day === "yesterday")
    return day;
  return absolutePrefix + day;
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
      className="flex flex-wrap items-center justify-between gap-3 border-b border-(--border-subtle) px-2 py-3 last:border-b-0"
      key={asset.id}
    >
      <div className="min-w-0 flex-1">
        <p className="min-w-0 break-words text-sm font-semibold text-(--text-headline)">
          {asset.originalName}
        </p>
        <p className="text-(length:--text-description) text-foreground-soft">
          {formatKind(asset.kind)} · {formatByteSize(asset.byteSize)} · Added{" "}
          {fileDayLabel(asset.createdAt)}
        </p>
        {asset.forJob ? (
          <p className="text-(length:--text-description) text-foreground-soft">
            Written for {asset.forJob.title} at {asset.forJob.company}; only
            attached to that application.
          </p>
        ) : null}
      </div>
      <div className="flex min-w-0 max-w-full shrink-0 flex-wrap items-center gap-2">
        {!asset.forJob && compatibleKinds.length > 1 ? (
          <select
            aria-label={`Category for ${asset.originalName}`}
            className="h-8 max-w-full rounded-(--radius-field) border border-(--field-border) bg-card px-2 text-(length:--text-small) text-foreground outline-none focus-visible:border-(--field-focus-border) focus-visible:shadow-(--field-focus-shadow)"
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
        <ProfileRemoveMenu
          label={`Actions for ${asset.originalName}`}
          removeLabel={`Remove ${asset.originalName}`}
          disabled={controlsDisabled}
          pending={pendingAction === asset.id}
          onRemove={() => void removeFile(asset)}
        />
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
    <div className="grid min-w-0 gap-2 border-t border-(--border-subtle) pt-4">
      <h3 className="text-sm font-semibold text-(--text-headline)">Removed</h3>
      <p className="text-(length:--text-description) text-foreground-soft">
        Removed files are not attached to anything. Each one is deleted for good
        seven days after it was removed.
      </p>
      <ul aria-label="Removed files" className="grid gap-2">
        {removedAssets.map((asset) => (
          <li
            className="flex flex-wrap items-center justify-between gap-3 border-b border-(--border-subtle) px-2 py-3 last:border-b-0"
            key={asset.id}
          >
            <div className="min-w-0">
              <p className="min-w-0 break-words text-sm font-semibold text-(--text-headline)">
                {asset.originalName}
              </p>
              <p className="text-(length:--text-description) text-foreground-soft">
                {formatKind(asset.kind)}
                {asset.lifecycle?.purgeAt
                  ? ` · Deleted for good ${fileDayLabel(asset.lifecycle.purgeAt, "on ")}`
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
              variant="ghost"
            >
              Restore
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}
