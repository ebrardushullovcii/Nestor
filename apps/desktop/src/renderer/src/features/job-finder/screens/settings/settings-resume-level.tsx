import { useEffect, useState } from "react";
import type {
  JobFinderSettings,
  ResumeApproach,
  TailoringMode,
} from "@nestor/contracts";

import {
  ChoiceCards,
  type ChoiceCardOption,
} from "../../components/choice-cards";
import {
  RESUME_APPROACH_OPTIONS,
  STRONG_REWRITE_WARNING,
} from "../../components/profile/profile-tailoring-copy";
import { createReadCache } from "./settings-read-cache";
import { resolveCurrentResumeApproach } from "./workflow-presets";

const resumeLevelOptions: readonly ChoiceCardOption<ResumeApproach>[] = [
  {
    id: "original_resume",
    label: "Original",
    detail: "Your file, unchanged.",
  },
  {
    id: "conservative",
    label: "Light",
    detail: "Small edits. Every fact kept.",
  },
  {
    id: "balanced",
    label: "Tailored",
    detail: "Fuller rewrite. Every fact kept.",
  },
  {
    id: "aggressive",
    label: "Aggressive",
    detail: "Bold job claims. Approval required.",
  },
];

function describeResumeLevel(approach: ResumeApproach): string {
  return (
    RESUME_APPROACH_OPTIONS.find((option) => option.value === approach)
      ?.description ?? ""
  );
}

function isTailoringMode(value: unknown): value is TailoringMode {
  return (
    value === "conservative" || value === "balanced" || value === "aggressive"
  );
}

const tailoringModeCache = createReadCache<TailoringMode>();

/**
 * The saved resume level: Original is the application default, the other
 * three are the tailoring strength saved with the search goals. Read again
 * whenever Settings or the Profile change, so a level set elsewhere (the
 * Assistant, guided setup) shows here at once.
 */
function useSavedResumeLevel(
  settings: JobFinderSettings,
): ResumeApproach | null {
  const [tailoringMode, setTailoringMode] = useState<TailoringMode | null>(
    () => tailoringModeCache.read(window.nestor?.jobs),
  );
  useEffect(() => {
    const jobs = window.nestor?.jobs;
    if (!jobs?.run) return undefined;
    let live = true;
    let revision = 0;
    const read = () => {
      const requested = ++revision;
      void Promise.resolve(jobs.run("get_profile_goals", {})).then(
        (goals) => {
          if (!live || requested !== revision) return;
          const mode =
            goals && typeof goals === "object" && "tailoringMode" in goals
              ? goals.tailoringMode
              : null;
          if (isTailoringMode(mode)) tailoringModeCache.write(jobs, mode);
          setTailoringMode(isTailoringMode(mode) ? mode : null);
        },
        () => undefined,
      );
    };
    read();
    const off = jobs.onChange?.((change) => {
      if (change.cause === "settings" || change.cause === "profile") read();
    });
    return () => {
      live = false;
      off?.();
    };
  }, []);
  return resolveCurrentResumeApproach(settings, tailoringMode);
}

/**
 * The resume level for newly shortlisted jobs: Original, Light, Tailored or
 * Aggressive. It lives with the rest of the resume choices in Settings ›
 * Resumes and saves the moment it is picked; a failed save puts the saved
 * level back and says so. Each job can still be given its own level on
 * Shortlisted.
 */
export function SettingsResumeLevel(props: {
  settings: JobFinderSettings;
  onUpdateResumeApproach: (
    approach: ResumeApproach,
  ) => Promise<boolean | void> | void;
}) {
  const saved = useSavedResumeLevel(props.settings);
  const [picked, setPicked] = useState<ResumeApproach | null>(null);
  const [saveFailed, setSaveFailed] = useState(false);
  // A save that lands, or a change made elsewhere, shows the saved level.
  useEffect(() => {
    setPicked(null);
  }, [saved]);
  const shown = picked ?? saved;

  const pick = (next: ResumeApproach) => {
    if (next === shown) return;
    setPicked(next);
    setSaveFailed(false);
    const revert = () => {
      setPicked(null);
      setSaveFailed(true);
    };
    try {
      void Promise.resolve(props.onUpdateResumeApproach(next)).then(
        (ok) => {
          if (ok === false) revert();
        },
        revert,
      );
    } catch {
      revert();
    }
  };

  return (
    <div
      className="grid min-w-0 gap-3"
      data-settings-resume-level
    >
      {shown ? (
        <ChoiceCards
          aria-label="Resume level"
          columns={4}
          onChange={pick}
          options={resumeLevelOptions}
          value={shown}
        />
      ) : (
        <p className="text-(length:--text-small) text-foreground-soft" role="status">
          Reading your resume level…
        </p>
      )}
      {shown === "aggressive" ? (
        // Same words, calm surface: neutral well, 2px warning accent and
        // body-contrast text instead of a block of amber prose (C2).
        <p
          className="rounded-(--radius-field) border-l-2 border-(--warning-text) bg-(--surface-well) px-3 py-2 text-(length:--text-small) leading-5 text-foreground"
          role="status"
        >
          {STRONG_REWRITE_WARNING}
        </p>
      ) : shown ? (
        <p className="text-(length:--text-small) leading-5 text-foreground-soft">
          {describeResumeLevel(shown)}
        </p>
      ) : null}
      {saveFailed ? (
        <p
          className="text-(length:--text-small) leading-5 text-foreground-soft"
          role="alert"
        >
          This was not saved. Pick the level again.
        </p>
      ) : null}
    </div>
  );
}
