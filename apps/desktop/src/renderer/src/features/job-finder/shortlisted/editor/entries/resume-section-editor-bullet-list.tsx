import { ResumeBulletActions } from "./resume-bullet-actions";
import { Plus } from "lucide-react";
import { useRef, useState } from "react";
import type { ResumeDraftBullet, ResumeDraftSection } from "@nestor/contracts";
import {
  getResumeEntryBulletTargetId,
  getResumeSectionBulletTargetId,
} from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { Textarea } from "@renderer/components/ui/textarea";
import { cn } from "@renderer/lib/cn";
import { EmptyState } from "../../../shared/notices/empty-state";
import type { createResumeDraftPatch } from "./resume-section-editor-helpers";
import {
  updateBulletText,
  updateSectionEntry,
} from "./resume-section-editor-helpers";

interface ResumeBulletListEditorProps {
  bulletRows: readonly ResumeDraftBullet[];
  controlIdPrefix: string;
  /**
   * Skills and keywords are one short token per row. Rendering them with the
   * prose row height (a 3.9rem textarea stacked under its own 32px action
   * row) cost ~90px per word and was most of why the tools pane ran to
   * thousands of pixels. Compact puts the single-line field and its actions
   * on one row.
   */
  density?: "comfortable" | "compact";
  disabled: boolean;
  emptyState?: { description: string; title: string };
  entryId?: string | null;
  section: ResumeDraftSection;
  showGeneratedMarkers: boolean;
  onChange: (nextSection: ResumeDraftSection) => void;
  onPatch: (
    patch: ReturnType<typeof createResumeDraftPatch>,
    revisionReason?: string | null,
  ) => void;
}

const bulletTextareaClassName = "min-h-[3.9rem] [field-sizing:content]";
// A skill is one short token, so its field is one line beside its actions.
const compactBulletTextareaClassName =
  "min-h-8 w-full min-w-0 flex-1 resize-none py-1 leading-6 [field-sizing:content]";
// One 32px icon row per bullet keeps the editor dense; every control keeps
// its exact accessible name through aria-label and shows it as a tooltip.

export function ResumeBulletListEditor(props: ResumeBulletListEditorProps) {
  const {
    bulletRows,
    controlIdPrefix,
    density = "comfortable",
    disabled,
    emptyState,
    entryId = null,
    section,
    showGeneratedMarkers,
    onChange,
    onPatch,
  } = props;
  const sectionLocked = section.locked;
  const isCompact = density === "compact";
  const original = useRef<ResumeDraftBullet | null>(null);
  const [cleared, setCleared] = useState<ResumeDraftBullet | null>(null);
  // Empty bullets are not valid draft data. Keep the new row local until
  // the first keystroke, then reuse its DOM node throughout autosave.
  const [pending, setPending] = useState<ResumeDraftBullet | null>(null);
  const rows = pending ? [...bulletRows, pending] : bulletRows;
  const replaceRows = (bullets: ResumeDraftBullet[]) =>
    onChange(
      entryId
        ? updateSectionEntry(section, entryId, (entry) => ({
            ...entry,
            bullets,
          }))
        : { ...section, bullets },
    );
  const addLabel = entryId ? "Add entry bullet" : "Add section bullet";

  return (
    <>
      {bulletRows.length === 0 && emptyState && !pending ? (
        <EmptyState
          description={emptyState.description}
          title={emptyState.title}
        />
      ) : null}
      {rows.map((bullet, bulletIndex) => {
        const isNew = pending === bullet;
        const isEntryBullet = entryId !== null;
        const bulletNumber = bulletIndex + 1;
        const bulletId = isEntryBullet
          ? `${controlIdPrefix}_entry_bullet_${bullet.id}`
          : `${controlIdPrefix}_bullet_${bullet.id}`;
        const targetId = isEntryBullet
          ? getResumeEntryBulletTargetId(section.id, entryId, bullet.id)
          : getResumeSectionBulletTargetId(section.id, bullet.id);
        const rowLocked = disabled || sectionLocked || isNew;
        const moveUpDisabled = rowLocked || bulletIndex <= 0;
        const moveDownDisabled =
          rowLocked || bulletIndex >= bulletRows.length - 1;
        const textDisabled = disabled || sectionLocked || bullet.locked;
        const bulletScope = isEntryBullet ? "entry " : "";
        const includeLabel = `${bullet.included ? "Hide" : "Show"} ${bulletScope}bullet ${bulletNumber}`;
        const deleteLabel = `Delete ${bulletScope}bullet ${bulletNumber}`;
        const lockLabel = bullet.locked ? "Unlock" : "Lock";
        const moveUpLabel = `Move ${bulletScope}bullet ${bulletNumber} up`;
        const moveDownLabel = `Move ${bulletScope}bullet ${bulletNumber} down`;

        return (
          <div
            className={cn(
              "min-w-0 gap-1",
              isCompact ? "flex items-center" : "grid",
            )}
            data-resume-bullet-row-density={density}
            key={bullet.id}
          >
            <ResumeBulletActions
              includeLabel={includeLabel}
              rowLocked={rowLocked}
              onPatch={onPatch}
              bullet={bullet}
              entryId={entryId}
              isEntryBullet={isEntryBullet}
              section={section}
              lockLabel={lockLabel}
              bulletScope={bulletScope}
              bulletNumber={bulletNumber}
              moveUpLabel={moveUpLabel}
              moveUpDisabled={moveUpDisabled}
              bulletIndex={bulletIndex}
              bulletRows={bulletRows}
              moveDownLabel={moveDownLabel}
              moveDownDisabled={moveDownDisabled}
              deleteLabel={deleteLabel}
              replaceRows={replaceRows}
              showGeneratedMarkers={showGeneratedMarkers}
            />
            <Textarea
              className={cn(
                isCompact
                  ? compactBulletTextareaClassName
                  : bulletTextareaClassName,
              )}
              aria-label={`${isEntryBullet ? "Entry" : "Section"} bullet ${bulletNumber}${bullet.included ? "" : " (hidden)"}`}
              data-resume-editor-target={targetId}
              id={bulletId}
              disabled={textDisabled}
              rows={isCompact ? 1 : 2}
              autoFocus={isNew}
              value={cleared === bullet ? "" : bullet.text}
              onFocus={() => {
                original.current = bullet;
              }}
              onBlur={() => {
                original.current = null;
                setCleared(null);
                if (isNew) setPending(null);
              }}
              onChange={(event) => {
                const text = event.currentTarget.value;
                if (isNew) {
                  if (!text.trim()) return;
                  const added = { ...bullet, text };
                  original.current = added;
                  setPending(null);
                  replaceRows([...bulletRows, added]);
                  return;
                }
                const initial =
                  original.current?.id === bullet.id
                    ? original.current
                    : bullet;
                const next = updateBulletText(section, entryId, initial, text);
                const updated = entryId
                  ? next.entries.find((entry) => entry.id === entryId)?.bullets
                  : next.bullets;
                setCleared(
                  text.trim() ? null : (updated?.[bulletIndex] ?? null),
                );
                onChange(next);
              }}
            />
          </div>
        );
      })}
      <AddResumeBulletButton
        addLabel={addLabel}
        disabled={disabled}
        sectionLocked={sectionLocked}
        pending={pending}
        setPending={setPending}
        entryId={entryId}
      />
    </>
  );
}

interface AddResumeBulletButtonProps {
  addLabel: "Add entry bullet" | "Add section bullet";
  disabled: boolean;
  sectionLocked: boolean;
  pending: ResumeDraftBullet | null;
  setPending: (bullet: ResumeDraftBullet | null) => void;
  entryId: string | null;
}

function AddResumeBulletButton({
  addLabel,
  disabled,
  sectionLocked,
  pending,
  setPending,
  entryId,
}: AddResumeBulletButtonProps) {
  return (
    <Button
      aria-label={addLabel}
      className="justify-self-start"
      disabled={disabled || sectionLocked || Boolean(pending)}
      onClick={() =>
        setPending({
          id: crypto.randomUUID(),
          text: "",
          origin: "user_edited",
          included: true,
          locked: false,
          lastGeneratedContentHash: null,
          sourceRefs: [],
          updatedAt: new Date().toISOString(),
        })
      }
      size="xs"
      title={addLabel}
      type="button"
      variant="soft"
    >
      <Plus aria-hidden />
      {entryId ? "Add bullet" : addLabel}
    </Button>
  );
}
