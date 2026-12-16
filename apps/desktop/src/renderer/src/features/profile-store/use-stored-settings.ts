import type {
  JobFinderSettings,
  PatchSettingsInput,
  SettingsFields,
  ResumeApproach,
  UpdateAiBehaviorInput,
  UpdateApplicationDefaultsInput,
  UpdateWorkspaceBehaviorInput,
} from "@nestor/contracts";
import {
  EMPTY_SPEED_CUSTOM_LIMITS,
  SettingsFieldsSchema,
  SettingsListsSchema,
} from "@nestor/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { useEffectWhileKeptRouteShown } from "@renderer/features/job-finder/lib/kept-route-visibility";

function leaf(value: unknown, path: string): unknown {
  for (const part of path.split("."))
    value =
      value && typeof value === "object" && !Array.isArray(value)
        ? (value as Record<string, unknown>)[part]
        : undefined;
  return value;
}
/** Only supplied setting leaves cross IPC; untouched siblings never become a save payload. */
export function settingPatch(
  input: unknown,
  previous?: JobFinderSettings | null,
): PatchSettingsInput {
  const changed = ([key, value]: readonly [string, unknown]) =>
    value !== undefined &&
    (!previous ||
      JSON.stringify(value) !== JSON.stringify(leaf(previous, key)));
  const fields = SettingsFieldsSchema.parse(
    Object.fromEntries(
      Object.keys(SettingsFieldsSchema.shape)
        .map((key) => [key, leaf(input, key)] as const)
        .filter(changed),
    ),
  );
  const lists = SettingsListsSchema.parse(
    Object.fromEntries(
      Object.keys(SettingsListsSchema.shape)
        .map((key) => [key, leaf(input, key)] as const)
        .filter(changed),
    ),
  );
  return {
    ...(Object.keys(fields).length ? { fields } : {}),
    ...(Object.keys(lists).length ? { lists } : {}),
  };
}
interface SettingsCacheEntry {
  value: JobFinderSettings;
  json: string;
}

// Scoped to the active `window.nestor.jobs` bridge so tests never share cache.
const settingsCacheByBridge = new WeakMap<object, SettingsCacheEntry>();

function readCachedSettings(): JobFinderSettings | null {
  const jobs = window.nestor?.jobs;
  return jobs ? (settingsCacheByBridge.get(jobs)?.value ?? null) : null;
}

export function useStoredSettings() {
  const [settings, setSettings] = useState<JobFinderSettings | null>(() =>
    readCachedSettings(),
  ),
    [error, setError] = useState<string | null>(null),
    // Only the last read's failure: a refused save says so in `error`.
    [readError, setReadError] = useState<string | null>(null);
  const current = useRef(settings);
  current.current = settings;
  const sequence = useRef(0),
    mounted = useRef(true),
    loaded = useRef(false),
    dirtyWhileHidden = useRef(false),
    onShownChange = useRef<(() => void) | null>(null);
  const refresh = useCallback(async () => {
    const seq = ++sequence.current;
    dirtyWhileHidden.current = false;
    const jobs = window.nestor.jobs;
    try {
      const next = await jobs.run("get_settings", {});
      const nextJson = JSON.stringify(next);
      const prevCached = settingsCacheByBridge.get(jobs);
      const stable =
        prevCached && prevCached.json === nextJson ? prevCached.value : next;
      settingsCacheByBridge.set(jobs, { value: stable, json: nextJson });
      if (mounted.current && sequence.current === seq) {
        loaded.current = true;
        setSettings((existing) => (existing === stable ? existing : stable));
        setError(null);
        setReadError(null);
      }
    } catch (reason: unknown) {
      if (mounted.current && sequence.current === seq) {
        const message =
          reason instanceof Error ? reason.message : "Could not load Settings.";
        setError(message);
        setReadError(message);
      }
    }
  }, []);
  useEffect(() => {
    mounted.current = true;
    const off = window.nestor.jobs.onChange((change) => {
      if (change.cause !== "settings") return;
      if (onShownChange.current) onShownChange.current();
      else dirtyWhileHidden.current = true;
    });
    return () => {
      mounted.current = false;
      sequence.current++;
      off();
    };
  }, []);
  useEffectWhileKeptRouteShown(() => {
    onShownChange.current = () => void refresh();
    if (!loaded.current || dirtyWhileHidden.current) void refresh();
    return () => {
      onShownChange.current = null;
    };
  }, [refresh]);
  const patch = useCallback(
    async (input: PatchSettingsInput): Promise<boolean> => {
      const expected: SettingsFields = SettingsFieldsSchema.parse(
        Object.fromEntries(
          Object.keys(input.fields ?? {}).map((key) => [
            key,
            leaf(current.current, key),
          ]),
        ),
      );
      try {
        await window.nestor.jobs.run("patch_settings", {
          ...input,
          expected,
        });
        await refresh();
        return true;
      } catch (reason: unknown) {
        if (mounted.current)
          setError(
            reason instanceof Error
              ? reason.message
              : "Could not save Settings.",
          );
        return false;
      }
    },
    [refresh],
  );
  const updateResumeApproach = useCallback(
    async (approach: ResumeApproach) => {
      try {
        await window.nestor.jobs.run("set_resume_approach", {
          approach,
        });
        await refresh();
        return true;
      } catch (reason: unknown) {
        if (mounted.current)
          setError(
            reason instanceof Error
              ? reason.message
              : "Could not save the resume level.",
          );
        return false;
      }
    },
    [refresh],
  );
  const updateAiBehavior = useCallback(
    async (input: UpdateAiBehaviorInput) => {
      if (input.resumeApproach) {
        if (!(await updateResumeApproach(input.resumeApproach))) return false;
      }
      return patch(settingPatch(input, current.current));
    },
    [patch, updateResumeApproach],
  );
  return {
    settings,
    error,
    readError,
    refresh,
    updateResumeApproach,
    updateAppearanceTheme: useCallback(
      (appearanceTheme: JobFinderSettings["appearanceTheme"]) =>
        patch({ fields: { appearanceTheme } }),
      [patch],
    ),
    updateApplicationDefaults: useCallback(
      (input: UpdateApplicationDefaultsInput) =>
        patch(settingPatch(input, current.current)),
      [patch],
    ),
    updateWorkspaceBehavior: useCallback(
      (input: UpdateWorkspaceBehaviorInput) => {
        const normalized =
          input.speedLimits === null
            ? { ...input, speedLimits: { ...EMPTY_SPEED_CUSTOM_LIMITS } }
            : input.speedLevel !== undefined && input.speedLimits === undefined
              ? { ...input, speedLimits: { ...EMPTY_SPEED_CUSTOM_LIMITS } }
              : input;
        return patch(settingPatch(normalized, current.current));
      },
      [patch],
    ),
    updateAiBehavior,
  };
}
