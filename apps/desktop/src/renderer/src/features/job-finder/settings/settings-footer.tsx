import { Check } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import type { SettingsDirtySection } from "./settings-dirty-sections";

// The same words as the route skeleton.
export const SETTINGS_PAGE_DESCRIPTION =
  "Most settings save as you go. AI provider and key changes apply when you save them.";

/**
 * How the last setting that saves by itself went. A toast waits while a
 * dialog is open, so in the popup the footer carries it, Undo included.
 */
export type SettingsSaveNote =
  | { status: "saving" }
  | { status: "saved"; undo?: (() => void) | undefined }
  | null;

/**
 * The popup's footer. At rest it says how saving works; with unsaved changes
 * it names them. Each save still belongs to its own section: with several
 * waiting, it only leads to them. Its buttons are the xs tier, so the footer
 * keeps its height when they come and go.
 */
export function SettingsFooter(props: {
  dirtySections: readonly SettingsDirtySection[];
  saveNote?: SettingsSaveNote;
  onReview?: (anchorId: string) => void;
}) {
  const { dirtySections, saveNote } = props;
  const [first] = dirtySections;
  if (!first)
    return (
      <>
        {SETTINGS_PAGE_DESCRIPTION}
        <span
          className="flex min-h-6 shrink-0 items-center gap-2 text-foreground-soft"
          data-settings-save-note={saveNote?.status}
          role="status"
        >
          {saveNote?.status === "saving" ? "Saving…" : null}
          {saveNote?.status === "saved" ? (
            <>
              <span className="flex items-center gap-1">
                <Check aria-hidden="true" className="size-4 text-primary" />
                Saved
              </span>
              {saveNote.undo ? (
                <Button
                  onClick={saveNote.undo}
                  size="xs"
                  type="button"
                  variant="outline"
                >
                  Undo
                </Button>
              ) : null}
            </>
          ) : null}
        </span>
      </>
    );
  const sole = dirtySections.length === 1 ? first : undefined;
  return (
    <div
      aria-live="polite"
      className="flex min-w-0 flex-1 animate-in flex-wrap items-center justify-between gap-x-4 gap-y-2 duration-(--duration-fast) fade-in-0"
      data-settings-save-state="dirty"
      data-settings-unsaved-bar
      data-settings-unsaved-count={dirtySections.length}
      role="status"
    >
      <p className="flex min-w-0 flex-1 items-center gap-2 font-medium text-foreground">
        <span
          aria-hidden="true"
          className="size-1.5 shrink-0 rounded-full bg-(--warning-text)"
        />
        {sole
          ? `Unsaved changes in ${sole.label}.`
          : `Unsaved changes in ${dirtySections.length} sections: ${dirtySections.map((section) => section.label).join(", ")}.`}
      </p>
      <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
        {dirtySections.map((section) => (
          <Button
            key={section.anchorId}
            onClick={() => props.onReview?.(section.anchorId)}
            size="xs"
            type="button"
            variant="secondary"
          >
            {sole ? "Review" : `Go to ${section.label}`}
          </Button>
        ))}
        {sole ? (
          <Button
            disabled={sole.isSaving || sole.isSaveDisabled}
            onClick={() => void sole.save()}
            pending={sole.isSaving}
            size="xs"
            type="button"
            variant="primary"
          >
            {sole.isSaving ? `Saving ${sole.label}` : sole.saveLabel}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
