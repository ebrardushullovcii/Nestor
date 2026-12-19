import { useEffect, useId, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import {
  EMPTY_SPEED_CUSTOM_LIMITS,
  MEMORY_PER_PAGE_MB,
  SPEED_LEVELS,
  SPEED_LIMIT_BOUNDS,
  SPEED_MAX_ACTIVE_BROWSER_TABS,
  hasCustomSpeedLimits,
  resolveSpeedLimits,
  speedLevelOf,
  speedLevelPages,
  speedLevelValues,
  speedLimitsPages,
  type JobFinderSettings,
  type ResolvedSpeedLimits,
  type SpeedCustomLimits,
  type SpeedLevel,
  type UpdateWorkspaceBehaviorInput,
} from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";
import { SettingsRow } from "./settings-row";

/** Where the one-time tip and the assistant send the person. */
export const SETTINGS_SPEED_ANCHOR = "settings-speed";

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

function memoryText(megabytes: number): string {
  const abs = Math.abs(megabytes);
  return abs >= 1000
    ? `${(abs / 1024).toFixed(1)} GB`
    : `${Math.max(50, Math.round(abs / 50) * 50)} MB`;
}

function waitingPagesPhrase(waitingPages: number): string {
  if (waitingPages === 0) {
    return "with no waiting tabs: every form closes once saved and reopens from its saved state when you open it or answer its questions.";
  }
  // Only Ready forms and forms paused on a step in the browser hold a slot;
  // a form waiting only on Needs you answers closes once saved and refills
  // when answered.
  const kept =
    waitingPages === 1
      ? "the most recent form that is Ready or waiting on a browser step (like a CAPTCHA or sign-in)"
      : `the ${waitingPages} most recent forms that are Ready or waiting on a browser step (like a CAPTCHA or sign-in)`;
  return `keeping ${kept} open. Forms waiting only on your answers close once saved, then reopen and refill when you answer.`;
}

/** What a speed setting does, in the person's terms. */
export function describeSpeedLimits(
  limits: Pick<
    ResolvedSpeedLimits,
    "searchPages" | "applyAtOnce" | "waitingPages" | "fitRequests"
  >,
): string {
  return `Up to ${limits.searchPages} ${limits.searchPages === 1 ? "page" : "pages"} for searching, ${limits.applyAtOnce} ${limits.applyAtOnce === 1 ? "application" : "applications"} and ${limits.fitRequests} fit checks at once, ${waitingPagesPhrase(limits.waitingPages)}`;
}

/** What a preset level does, in the person's terms. */
export function describeSpeedLevel(level: SpeedLevel): string {
  return describeSpeedLimits(SPEED_LEVELS[level]);
}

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
    return `Uses up to about ${memoryText(deltaPages * MEMORY_PER_PAGE_MB)} more memory than Standard when it is busiest (~${totalMemory} across up to ${pages} browser pages).`;
  }
  if (deltaPages < 0) {
    return `Uses up to about ${memoryText(-deltaPages * MEMORY_PER_PAGE_MB)} less memory than Standard when it is busiest (~${totalMemory} across up to ${pages} browser pages).`;
  }
  return `Uses about the same memory as Standard (~${totalMemory} across up to ${pages} browser pages).`;
}

function parseCountField(
  key: CountFieldKey,
  raw: string,
): { ok: true; value: number } | { ok: false; error: string } {
  const trimmed = raw.trim();
  const bounds = SPEED_LIMIT_BOUNDS[key];
  if (!trimmed || !/^\d+$/u.test(trimmed)) {
    return {
      ok: false,
      error: `Enter a whole number from ${bounds.min} to ${bounds.max}.`,
    };
  }
  const value = Number.parseInt(trimmed, 10);
  if (value < bounds.min || value > bounds.max) {
    return {
      ok: false,
      error: `Choose a number from ${bounds.min} to ${bounds.max}.`,
    };
  }
  return { ok: true, value };
}

function toDraftStrings(
  limits: Pick<
    ResolvedSpeedLimits,
    "searchPages" | "applyAtOnce" | "waitingPages"
  >,
): Record<CountFieldKey, string> {
  return {
    searchPages: String(limits.searchPages),
    applyAtOnce: String(limits.applyAtOnce),
    waitingPages: String(limits.waitingPages),
  };
}

export function SettingsSpeedControl({
  onUpdateWorkspaceBehavior,
  settings,
}: {
  onUpdateWorkspaceBehavior: (
    input: UpdateWorkspaceBehaviorInput,
  ) => Promise<boolean | void> | void;
  settings: JobFinderSettings;
}) {
  const headingId = useId();
  const customPanelId = useId();
  const savedLevel = speedLevelOf(settings);
  const savedCustom = hasCustomSpeedLimits(settings);
  const savedResolved = resolveSpeedLimits(settings);

  const [level, setLevel] = useState<SpeedLevel>(savedLevel);
  const [customActive, setCustomActive] = useState<boolean>(savedCustom);
  const [committedLimits, setCommittedLimits] =
    useState<ResolvedSpeedLimits>(savedResolved);
  const [customOpen, setCustomOpen] = useState<boolean>(savedCustom);
  const [draftText, setDraftText] = useState<Record<CountFieldKey, string>>(() =>
    toDraftStrings(savedResolved),
  );
  const [savingCustom, setSavingCustom] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setLevel(savedLevel);
    setCustomActive(savedCustom);
    setCommittedLimits(savedResolved);
    setDraftText(toDraftStrings(savedResolved));
    if (savedCustom) setCustomOpen(true);
  }, [
    savedCustom,
    savedLevel,
    savedResolved.searchPages,
    savedResolved.applyAtOnce,
    savedResolved.waitingPages,
  ]);

  const parsedFields = {
    searchPages: parseCountField("searchPages", draftText.searchPages),
    applyAtOnce: parseCountField("applyAtOnce", draftText.applyAtOnce),
    waitingPages: parseCountField("waitingPages", draftText.waitingPages),
  };
  const validDraftCounts =
    parsedFields.searchPages.ok &&
    parsedFields.applyAtOnce.ok &&
    parsedFields.waitingPages.ok
      ? {
          searchPages: parsedFields.searchPages.value,
          applyAtOnce: parsedFields.applyAtOnce.value,
          waitingPages: parsedFields.waitingPages.value,
        }
      : null;
  const allDraftsValid = validDraftCounts !== null;

  const previewLimits: ResolvedSpeedLimits =
    customOpen && validDraftCounts
      ? {
          ...committedLimits,
          ...validDraftCounts,
        }
      : committedLimits;

  const draftDiffersFromCommitted =
    validDraftCounts !== null &&
    (validDraftCounts.searchPages !== committedLimits.searchPages ||
      validDraftCounts.applyAtOnce !== committedLimits.applyAtOnce ||
      validDraftCounts.waitingPages !== committedLimits.waitingPages);

  // A preset acts when picked, like the switches: it saves at once and goes
  // back if the save fails.
  const choosePreset = (next: SpeedLevel) => {
    if (!customActive && next === level) return;
    const previousLevel = level;
    const previousCustom = customActive;
    const previousLimits = committedLimits;
    const nextResolved: ResolvedSpeedLimits = {
      ...SPEED_LEVELS[next],
      level: next,
      custom: false,
    };
    setLevel(next);
    setCustomActive(false);
    setCommittedLimits(nextResolved);
    setDraftText(toDraftStrings(nextResolved));
    setFailed(false);
    const revert = () => {
      setLevel(previousLevel);
      setCustomActive(previousCustom);
      setCommittedLimits(previousLimits);
      setDraftText(toDraftStrings(previousLimits));
      setFailed(true);
    };
    const payload: UpdateWorkspaceBehaviorInput = previousCustom
      ? { speedLevel: next, speedLimits: { ...EMPTY_SPEED_CUSTOM_LIMITS } }
      : { speedLevel: next };
    try {
      void Promise.resolve(onUpdateWorkspaceBehavior(payload)).then((ok) => {
        if (ok === false) revert();
      }, revert);
    } catch {
      revert();
    }
  };

  const applyCustomCounts = () => {
    if (
      !parsedFields.searchPages.ok ||
      !parsedFields.applyAtOnce.ok ||
      !parsedFields.waitingPages.ok
    ) {
      return;
    }
    const base = SPEED_LEVELS[level];
    const nextSearch = parsedFields.searchPages.value;
    const nextApply = parsedFields.applyAtOnce.value;
    const nextWaiting = parsedFields.waitingPages.value;
    const matchesBase =
      nextSearch === base.searchPages &&
      nextApply === base.applyAtOnce &&
      nextWaiting === base.waitingPages;
    const nextCustomLimits: SpeedCustomLimits = matchesBase
      ? { ...EMPTY_SPEED_CUSTOM_LIMITS }
      : {
          searchPages: nextSearch,
          applyAtOnce: nextApply,
          waitingPages: nextWaiting,
        };
    const previousCustom = customActive;
    const previousLimits = committedLimits;
    const nextResolved: ResolvedSpeedLimits = {
      level,
      custom: !matchesBase,
      label: matchesBase ? base.label : "Custom",
      searchPages: nextSearch,
      applyAtOnce: nextApply,
      waitingPages: nextWaiting,
      fitRequests: base.fitRequests,
    };
    setCustomActive(!matchesBase);
    setCommittedLimits(nextResolved);
    setDraftText(toDraftStrings(nextResolved));
    setSavingCustom(true);
    setFailed(false);
    const revert = () => {
      setCustomActive(previousCustom);
      setCommittedLimits(previousLimits);
      setDraftText(toDraftStrings(previousLimits));
      setFailed(true);
    };
    try {
      void Promise.resolve(
        onUpdateWorkspaceBehavior({ speedLimits: nextCustomLimits }),
      )
        .then((ok) => {
          if (ok === false) revert();
        }, revert)
        .finally(() => setSavingCustom(false));
    } catch {
      setSavingCustom(false);
      revert();
    }
  };

  const resetToPreset = () => {
    const base = SPEED_LEVELS[level];
    const nextResolved: ResolvedSpeedLimits = {
      ...base,
      level,
      custom: false,
    };
    if (!customActive) {
      setDraftText(toDraftStrings(nextResolved));
      return;
    }
    const previousCustom = customActive;
    const previousLimits = committedLimits;
    setCustomActive(false);
    setCommittedLimits(nextResolved);
    setDraftText(toDraftStrings(nextResolved));
    setSavingCustom(true);
    setFailed(false);
    const revert = () => {
      setCustomActive(previousCustom);
      setCommittedLimits(previousLimits);
      setDraftText(toDraftStrings(previousLimits));
      setFailed(true);
    };
    try {
      void Promise.resolve(
        onUpdateWorkspaceBehavior({
          speedLimits: { ...EMPTY_SPEED_CUSTOM_LIMITS },
        }),
      )
        .then((ok) => {
          if (ok === false) revert();
        }, revert)
        .finally(() => setSavingCustom(false));
    } catch {
      setSavingCustom(false);
      revert();
    }
  };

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
  const exceedsSharedActiveCeiling =
    previewLimits.searchPages + previewLimits.applyAtOnce >
    SPEED_MAX_ACTIVE_BROWSER_TABS;
  const effectiveLabel =
    customActive || draftDiffersFromCommitted
      ? "Custom speed"
      : SPEED_LEVELS[level].label;

  return (
    <SettingsRow
      className="scroll-mt-(--settings-subnav-offset) outline-none"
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
      footer={
        <div className="grid gap-2.5">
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
              <span>
                {customActive ? "Custom counts" : "Customize counts"}
              </span>
            </button>
          </div>

          {customOpen ? (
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
                  immediately, lowering lets active pages and applications
                  finish first, and lowering waiting tabs closes the oldest
                  saved forms. A form waiting on a step in the browser (like a
                  CAPTCHA or sign-in) stays open in its tab until you finish
                  it. A form waiting only on your Needs you answers
                  doesn&apos;t keep a tab: it closes once saved, then reopens
                  and refills from its saved state when you answer, or when
                  you open it.
                </p>
                {exceedsSharedActiveCeiling ? (
                  <p>
                    Search and applying share the browser&apos;s{" "}
                    {SPEED_MAX_ACTIVE_BROWSER_TABS} active tab limit when both
                    run together. Applications on the same site still run one at
                    a time.
                  </p>
                ) : (
                  <p>
                    Applications on the same site still run one at a time, and
                    closed waiting forms reopen from their saved state without
                    extra AI calls.
                  </p>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  disabled={
                    savingCustom ||
                    !allDraftsValid ||
                    !draftDiffersFromCommitted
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
          ) : null}

          {aboveStandard ? (
            <p
              className="rounded-(--radius-field) border border-(--surface-panel-border) bg-(--surface-well) px-3 py-2 text-(length:--text-small) leading-5 text-foreground-soft"
              role="note"
            >
              {effectiveLabel} uses more memory and spends your AI limits
              faster. Choose it on a computer with plenty of memory, and go back
              to Standard if things slow down.
            </p>
          ) : null}
          {failed ? (
            <p className="text-sm text-foreground-soft" role="status">
              That change was not saved. Pick the level or apply your counts
              again.
            </p>
          ) : null}
        </div>
      }
      id={SETTINGS_SPEED_ANCHOR}
      label="Speed"
      labelId={headingId}
      tabIndex={-1}
    />
  );
}
