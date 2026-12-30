import { useId } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import {
  MEMORY_PER_PAGE_MB,
  SPEED_LEVELS,
  speedLevelPages,
  speedLevelValues,
  speedLimitsPages,
  type ResolvedSpeedLimits,
  type SpeedLevel,
} from "@nestor/contracts";

import { SegmentedControl } from "@renderer/components/ui/segmented-control";
import { SettingsRow } from "@renderer/components/settings-row";

/** Where the one-time tip and the assistant send the person. */

import { useSpeedSetting, type SpeedSettingsProps } from "./use-speed-setting";
import { CustomSpeedPanel } from "./custom-speed-panel";
export const SETTINGS_SPEED_ANCHOR = "settings-speed";

function memoryText(megabytes: number): string {
  const abs = Math.abs(megabytes);
  // Rounded first, so a figure just under 1 GB never reads "1000 MB".
  const rounded = Math.max(50, Math.round(abs / 50) * 50);
  return rounded >= 1000 ? `${(abs / 1024).toFixed(1)} GB` : `${rounded} MB`;
}

function waitingPagesPhrase(waitingPages: number): string {
  if (waitingPages === 0) {
    return "no waiting browser tabs kept open";
  }
  return waitingPages === 1
    ? "keeps 1 active browser form open"
    : `keeps up to ${waitingPages} active browser forms open`;
}

/** What a speed setting does, in the person's terms. */
function describeSpeedLimits(
  limits: Pick<
    ResolvedSpeedLimits,
    "searchPages" | "applyAtOnce" | "waitingPages" | "fitRequests"
  >,
): string {
  return `Up to ${limits.searchPages} ${limits.searchPages === 1 ? "search page" : "search pages"}, ${limits.applyAtOnce} ${limits.applyAtOnce === 1 ? "application" : "applications"}, and ${limits.fitRequests} fit checks at once (${waitingPagesPhrase(limits.waitingPages)}).`;
}

/** What a preset level does, in the person's terms. */
function memoryComparisonSentence(
  limits: Pick<
    ResolvedSpeedLimits,
    "searchPages" | "applyAtOnce" | "waitingPages"
  >,
  isExactStandard: boolean,
): string {
  if (isExactStandard) return "Works well on most computers.";
  const pages = speedLimitsPages(limits);
  const deltaPages = pages - speedLevelPages("standard");
  const totalMemory = memoryText(pages * MEMORY_PER_PAGE_MB);
  if (deltaPages > 0) {
    return `Peak ~${totalMemory} across up to ${pages} browser pages (+${memoryText(deltaPages * MEMORY_PER_PAGE_MB)} vs. Standard).`;
  }
  if (deltaPages < 0) {
    return `Peak ~${totalMemory} across up to ${pages} browser pages (−${memoryText(-deltaPages * MEMORY_PER_PAGE_MB)} vs. Standard).`;
  }
  return `Peak ~${totalMemory} across up to ${pages} browser pages.`;
}

export function SettingsSpeedControl(props: SpeedSettingsProps) {
  const headingId = useId();
  const customPanelId = useId();
  const model = useSpeedSetting(props);
  const {
    level,
    customActive,
    customOpen,
    setCustomOpen,
    previewLimits,
    choosePreset,
    failed,
    draftDiffersFromCommitted,
  } = model;
  const standard = SPEED_LEVELS.standard;
  const isExactStandard =
    !customActive &&
    level === "standard" &&
    previewLimits.searchPages === standard.searchPages &&
    previewLimits.applyAtOnce === standard.applyAtOnce &&
    previewLimits.waitingPages === standard.waitingPages;
  const aboveStandard =
    speedLimitsPages(previewLimits) > speedLevelPages("standard") ||
    previewLimits.searchPages > standard.searchPages ||
    previewLimits.applyAtOnce > standard.applyAtOnce;
  const effectiveLabel =
    customActive || draftDiffersFromCommitted
      ? "Custom speed"
      : SPEED_LEVELS[level].label;

  return (
    <div
      className="grid min-w-0 gap-2.5 border-t border-(--border) pt-3 pb-6 outline-none"
      id={SETTINGS_SPEED_ANCHOR}
      tabIndex={-1}
    >
      <SettingsRow
        className="py-0"
        control={
          <SegmentedControl<SpeedLevel>
            aria-labelledby={headingId}
            label="Speed"
            onValueChange={choosePreset}
            options={speedLevelValues.map((value) => ({
              value,
              label: SPEED_LEVELS[value].label,
            }))}
            size="field"
            value={customActive ? ("" as SpeedLevel) : level}
          />
        }
        description="How much Job Finder does at once while it searches and applies."
        label="Speed"
        labelId={headingId}
      />
      {/* The disclosure sits under the paragraph it expands, aligned to
          its text, instead of floating mid-height beside four lines. */}
      <div className="grid justify-items-start gap-1">
        <p className="min-w-0 text-(length:--text-small) leading-5 text-foreground-soft">
          {describeSpeedLimits(previewLimits)}{" "}
          {memoryComparisonSentence(previewLimits, isExactStandard)}
        </p>
        <button
          aria-controls={customPanelId}
          aria-expanded={customOpen}
          className="-ml-1.5 inline-flex shrink-0 items-center gap-1 rounded-(--radius-small) px-1.5 py-0.5 text-(length:--text-small) font-medium text-primary outline-none hover:bg-accent focus-ring"
          onClick={() => setCustomOpen((open) => !open)}
          type="button"
        >
          {customOpen ? (
            <ChevronDown aria-hidden="true" className="size-3.5" />
          ) : (
            <ChevronRight aria-hidden="true" className="size-3.5" />
          )}
          <span>{customActive ? "Custom counts" : "Customize counts"}</span>
        </button>
      </div>

      {customOpen ? (
        <CustomSpeedPanel model={model} customPanelId={customPanelId} />
      ) : null}

      {aboveStandard ? (
        <p
          className="rounded-(--radius-field) border border-(--surface-panel-border) bg-(--surface-well) px-3 py-2 text-(length:--text-small) leading-5 text-foreground-soft"
          role="note"
        >
          {effectiveLabel} uses more memory and spends your AI limits faster.
          Choose it on a computer with plenty of memory, and go back to Standard
          if things slow down.
        </p>
      ) : null}
      {failed ? (
        <p className="text-sm text-foreground-soft" role="status">
          That change was not saved. Pick the level or apply your counts again.
        </p>
      ) : null}
    </div>
  );
}
