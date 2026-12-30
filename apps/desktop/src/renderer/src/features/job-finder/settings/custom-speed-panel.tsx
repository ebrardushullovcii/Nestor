import {
  SPEED_LEVELS,
  SPEED_LIMIT_BOUNDS,
  SPEED_MAX_ACTIVE_BROWSER_TABS,
  type SpeedCustomLimits,
} from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";

/** Where the one-time tip and the assistant send the person. */

import type { useSpeedSetting } from "./use-speed-setting";
type CountFieldKey = keyof SpeedCustomLimits;

const COUNT_FIELDS: ReadonlyArray<{
  key: CountFieldKey;
  label: string;
  ariaLabel: string;
  hint: string;
}> = [
  {
    key: "searchPages",
    label: "Search pages",
    ariaLabel: "Search pages at once",
    hint: `${SPEED_LIMIT_BOUNDS.searchPages.min}–${SPEED_LIMIT_BOUNDS.searchPages.max}`,
  },
  {
    key: "applyAtOnce",
    label: "Applications",
    ariaLabel: "Applications at once",
    hint: `${SPEED_LIMIT_BOUNDS.applyAtOnce.min}–${SPEED_LIMIT_BOUNDS.applyAtOnce.max}`,
  },
  {
    key: "waitingPages",
    label: "Waiting tabs",
    ariaLabel: "Waiting tabs kept open",
    hint: `${SPEED_LIMIT_BOUNDS.waitingPages.min}–${SPEED_LIMIT_BOUNDS.waitingPages.max}`,
  },
];

export function CustomSpeedPanel({
  model,
  customPanelId,
}: {
  model: ReturnType<typeof useSpeedSetting>;
  customPanelId: string;
}) {
  const {
    previewLimits,
    parsedFields,
    savingCustom,
    setDraftText,
    allDraftsValid,
    draftDiffersFromCommitted,
    applyCustomCounts,
    draftText,
    resetToPreset,
    customActive,
    level,
  } = model;
  const exceedsSharedActiveCeiling =
    previewLimits.searchPages + previewLimits.applyAtOnce >
    SPEED_MAX_ACTIVE_BROWSER_TABS;
  return (
    <div
      className="grid gap-3 rounded-(--radius-field) border border-(--border-subtle) bg-(--surface-panel) p-3"
      data-testid="settings-speed-custom-panel"
      id={customPanelId}
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {COUNT_FIELDS.map((field) => {
          const parsed = parsedFields[field.key];
          const inputId = `${customPanelId}-${field.key}`;
          const errorId = `${inputId}-error`;
          return (
            <div className="grid content-start gap-1" key={field.key}>
              <label
                className="flex items-baseline justify-between gap-2 text-(length:--text-small) font-medium text-foreground"
                htmlFor={inputId}
              >
                <span>{field.label}</span>
                <span className="text-(length:--text-tiny) font-normal text-muted-foreground">
                  {field.hint}
                </span>
              </label>
              <Input
                aria-describedby={parsed.ok ? undefined : errorId}
                aria-invalid={!parsed.ok}
                aria-label={field.ariaLabel}
                className="h-9 tabular-nums"
                disabled={savingCustom}
                id={inputId}
                inputMode="numeric"
                onChange={(event) => {
                  setDraftText((current) => ({
                    ...current,
                    [field.key]: event.target.value,
                  }));
                }}
                onKeyDown={(event) => {
                  if (
                    event.key === "Enter" &&
                    allDraftsValid &&
                    draftDiffersFromCommitted
                  ) {
                    event.preventDefault();
                    applyCustomCounts();
                  }
                }}
                type="text"
                value={draftText[field.key]}
              />
              {!parsed.ok ? (
                <p
                  className="text-(length:--text-tiny) leading-4 text-destructive"
                  id={errorId}
                  role="alert"
                >
                  {parsed.error}
                </p>
              ) : null}
            </div>
          );
        })}
      </div>

      <div className="grid gap-1 text-(length:--text-small) leading-5 text-foreground-soft">
        <p>
          Changes apply right away: raising a limit starts queued work
          immediately, lowering lets active pages and applications finish first,
          and lowering waiting tabs closes the oldest saved forms. A form
          waiting on a step in the browser (like a CAPTCHA or sign-in) stays
          open in its tab until you finish it. A form waiting only on your Needs
          you answers doesn&apos;t keep a tab: it closes once saved, then
          reopens and refills from its saved state when you answer, or when you
          open it.
        </p>
        {exceedsSharedActiveCeiling ? (
          <p>
            Search and applying share the browser&apos;s{" "}
            {SPEED_MAX_ACTIVE_BROWSER_TABS} active tab limit when both run
            together. Applications on the same site still run one at a time.
          </p>
        ) : (
          <p>
            Applications on the same site still run one at a time, and closed
            waiting forms reopen from their saved state without extra AI calls.
          </p>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button
          disabled={
            savingCustom || !allDraftsValid || !draftDiffersFromCommitted
          }
          onClick={applyCustomCounts}
          size="sm"
          type="button"
        >
          Apply counts
        </Button>
        {customActive || draftDiffersFromCommitted ? (
          <Button
            disabled={savingCustom}
            onClick={resetToPreset}
            size="sm"
            type="button"
            variant="outline"
          >
            Reset to {SPEED_LEVELS[level].label}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
