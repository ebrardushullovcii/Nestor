import type { ResumeDraftSection } from "@nestor/contracts";
import type { ResumeDraftBullet } from "@nestor/contracts";
import {
  Eye,
  EyeOff,
  Lock,
  LockOpen,
  MoveDown,
  MoveUp,
  Trash2,
} from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { StatusBadge } from "../shared/status-badge";
import { createResumeDraftPatch } from "./resume-section-editor-helpers";
const GENERATED_ORIGINS = new Set<ResumeDraftBullet["origin"]>([
  "ai_generated",
  "assistant_edited",
  "deterministic_fallback",
]);

const bulletActionClassName = "text-foreground-soft";

interface ResumeBulletActionsProps {
  includeLabel: string;
  rowLocked: boolean;
  onPatch: (
    patch: ReturnType<typeof createResumeDraftPatch>,
    revisionReason?: string | null,
  ) => void;
  bullet: ResumeDraftBullet;
  entryId: string | null;
  isEntryBullet: boolean;
  section: ResumeDraftSection;
  lockLabel: "Unlock" | "Lock";
  bulletScope: "" | "entry ";
  bulletNumber: number;
  moveUpLabel: string;
  moveUpDisabled: boolean;
  bulletIndex: number;
  bulletRows: readonly ResumeDraftBullet[];
  moveDownLabel: string;
  moveDownDisabled: boolean;
  deleteLabel: string;
  replaceRows: (bullets: ResumeDraftBullet[]) => void;
  showGeneratedMarkers: boolean;
}

export function ResumeBulletActions({
  includeLabel,
  rowLocked,
  onPatch,
  bullet,
  entryId,
  isEntryBullet,
  section,
  lockLabel,
  bulletScope,
  bulletNumber,
  moveUpLabel,
  moveUpDisabled,
  bulletIndex,
  bulletRows,
  moveDownLabel,
  moveDownDisabled,
  deleteLabel,
  replaceRows,
  showGeneratedMarkers,
}: ResumeBulletActionsProps) {
  return (
    <div className="flex h-8 min-w-0 shrink-0 items-center gap-1">
      <Button
        aria-label={includeLabel}
        className={bulletActionClassName}
        disabled={rowLocked}
        onClick={() =>
          onPatch(
            createResumeDraftPatch({
              bulletId: bullet.id,
              entryId,
              idPrefix: isEntryBullet
                ? `resume_patch_entry_bullet_include_${bullet.id}`
                : `resume_patch_bullet_include_${bullet.id}`,
              newIncluded: !bullet.included,
              operation: "toggle_include",
              sectionId: section.id,
            }),
            `${bullet.included ? "Hidden" : "Shown"} bullet`,
          )
        }
        size="icon-sm"
        title={includeLabel}
        type="button"
        variant="ghost"
      >
        {bullet.included ? (
          <EyeOff className="size-4" />
        ) : (
          <Eye className="size-4" />
        )}
      </Button>
      <Button
        aria-label={lockLabel}
        className={bulletActionClassName}
        disabled={rowLocked}
        onClick={() =>
          onPatch(
            createResumeDraftPatch({
              bulletId: bullet.id,
              entryId,
              idPrefix: isEntryBullet
                ? `resume_patch_entry_bullet_lock_${bullet.id}`
                : `resume_patch_bullet_lock_${bullet.id}`,
              newLocked: !bullet.locked,
              operation: "set_lock",
              sectionId: section.id,
            }),
            `${bullet.locked ? "Unlocked" : "Locked"} bullet`,
          )
        }
        aria-pressed={bullet.locked}
        size="icon-sm"
        title={`${lockLabel} ${bulletScope}bullet ${bulletNumber}`}
        type="button"
        variant="ghost"
      >
        {bullet.locked ? (
          <LockOpen className="size-4" />
        ) : (
          <Lock className="size-4" />
        )}
      </Button>
      {
        <ResumeBulletOrderActions
          moveUpLabel={moveUpLabel}
          moveUpDisabled={moveUpDisabled}
          bulletIndex={bulletIndex}
          bulletRows={bulletRows}
          onPatch={onPatch}
          bullet={bullet}
          entryId={entryId}
          isEntryBullet={isEntryBullet}
          section={section}
          moveDownLabel={moveDownLabel}
          moveDownDisabled={moveDownDisabled}
        />
      }
      <Button
        aria-label={deleteLabel}
        className={bulletActionClassName}
        disabled={rowLocked || bullet.locked}
        onClick={() =>
          replaceRows(bulletRows.filter((item) => item.id !== bullet.id))
        }
        size="icon-sm"
        title={deleteLabel}
        type="button"
        variant="ghost"
      >
        <Trash2 className="size-4" />
      </Button>
      {showGeneratedMarkers && GENERATED_ORIGINS.has(bullet.origin) ? (
        <StatusBadge className="ml-1" tone="muted">
          AI-generated
        </StatusBadge>
      ) : null}
    </div>
  );
}

type ResumeBulletOrderActionsProps = Pick<
  ResumeBulletActionsProps,
  | "moveUpLabel"
  | "moveUpDisabled"
  | "bulletIndex"
  | "bulletRows"
  | "onPatch"
  | "bullet"
  | "entryId"
  | "isEntryBullet"
  | "section"
  | "moveDownLabel"
  | "moveDownDisabled"
>;

function ResumeBulletOrderActions({
  moveUpLabel,
  moveUpDisabled,
  bulletIndex,
  bulletRows,
  onPatch,
  bullet,
  entryId,
  isEntryBullet,
  section,
  moveDownLabel,
  moveDownDisabled,
}: ResumeBulletOrderActionsProps) {
  return (
    <>
      <Button
        aria-label={moveUpLabel}
        className={bulletActionClassName}
        disabled={moveUpDisabled}
        onClick={() => {
          const anchor = bulletIndex > 0 ? bulletRows[bulletIndex - 1] : null;
          if (!anchor) {
            return;
          }

          onPatch(
            createResumeDraftPatch({
              anchorBulletId: anchor.id,
              bulletId: bullet.id,
              entryId,
              idPrefix: isEntryBullet
                ? `resume_patch_entry_bullet_up_${bullet.id}`
                : `resume_patch_bullet_up_${bullet.id}`,
              operation: "move_bullet",
              position: "before",
              sectionId: section.id,
            }),
            "Moved bullet up",
          );
        }}
        size="icon-sm"
        title={moveUpLabel}
        type="button"
        variant="ghost"
      >
        <MoveUp className="size-4" />
      </Button>
      <Button
        aria-label={moveDownLabel}
        className={bulletActionClassName}
        disabled={moveDownDisabled}
        onClick={() => {
          const anchor = bulletRows[bulletIndex + 1] ?? null;
          if (!anchor) {
            return;
          }

          onPatch(
            createResumeDraftPatch({
              anchorBulletId: anchor.id,
              bulletId: bullet.id,
              entryId,
              idPrefix: isEntryBullet
                ? `resume_patch_entry_bullet_down_${bullet.id}`
                : `resume_patch_bullet_down_${bullet.id}`,
              operation: "move_bullet",
              position: "after",
              sectionId: section.id,
            }),
            "Moved bullet down",
          );
        }}
        size="icon-sm"
        title={moveDownLabel}
        type="button"
        variant="ghost"
      >
        <MoveDown className="size-4" />
      </Button>
    </>
  );
}
