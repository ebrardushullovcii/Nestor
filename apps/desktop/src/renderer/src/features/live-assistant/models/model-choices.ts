import {
  AI_PROVIDER_PRESETS,
  getAiProviderPreset,
  type AiReasoningEffort,
  type LiveDeveloperTool,
  type LiveModelChoice,
  type LiveModelSettings,
  type LiveDeveloperRoute,
} from "@nestor/contracts";
import { useEffect, useState } from "react";
import { useLiveValue } from "../state/live-store";
import { useAttempt } from "../shared/attempt";

const NEW_DAYS = 7;

export const EFFORT_LEVELS: readonly {
  value: AiReasoningEffort;
  label: string;
}[] = [
  { value: "none", label: "None" },
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
  { value: "xhigh", label: "Extra high" },
  { value: "max", label: "Maximum" },
];
/** Those a model accepts; all when that isn't known. */
export const effortLevels = (accepted: LiveModelChoice["efforts"]) =>
  accepted
    ? EFFORT_LEVELS.filter(({ value }) => accepted.includes(value))
    : EFFORT_LEVELS;

let cached: readonly LiveModelChoice[] | undefined;

/**
 * The models the saved keys reach; reloaded each time `fresh` turns on, so the
 * picker shows the latest catalog, and while it is on after each change to the
 * keys, and when `chosen` isn't one of them yet
 * because another window picked it. `tool` lists what a tool accepts that
 * answers instead of a provider in a development build.
 */
export function useModelChoices(
  fresh: boolean,
  chosen?: string,
  tool?: LiveDeveloperTool,
) {
  const [choices, setChoices] = useState(cached);
  const [failed, setFailed] = useState(false);
  /** Another one after each change to the keys or the settings. */
  const route = useLiveValue((view) => view.status.answer);
  useEffect(() => {
    const known =
      !chosen ||
      cached?.some((item) => item.model === chosen && item.tool === tool);
    if (cached && known && !fresh) return;
    let live = true;
    window.nestor.liveAssistant.listModels().then(
      (list) => {
        cached = list;
        if (!live) return;
        setChoices(list);
        setFailed(false);
      },
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [fresh, chosen, route, tool]);
  return { choices: choices?.filter((item) => item.tool === tool), failed };
}

export function tokenCount(tokens: number) {
  return tokens >= 1_000_000
    ? `${Number((tokens / 1_000_000).toFixed(1))}M`
    : `${Math.round(tokens / 1_000)}k`;
}

/** The catalog's name for a model, else the provider's, else its id. */
export function modelLabel(
  model: string,
  choices: readonly LiveModelChoice[] | undefined = cached,
) {
  const listed = choices?.find((item) => item.model === model)?.label;
  if (listed) return listed;
  for (const preset of AI_PROVIDER_PRESETS) {
    const named = preset.suggestedModels.find((item) => item.id === model);
    if (named) return named.label;
  }
  return model;
}

/** Released in the last week, as T3 Code marks new models. */
export function isNew(choice: LiveModelChoice, now = Date.now()) {
  const released = choice.released ? Date.parse(choice.released) : NaN;
  return now - released < NEW_DAYS * 86_400_000;
}

/** The one Nestor picks itself when that company's key is added. */
export const isRecommended = ({ providerId, model }: LiveModelChoice) =>
  getAiProviderPreset(providerId).defaultModel === model;

/** What to offer when the saved model is retired: the newest of its family, else of its maker, on the same provider. */
export function replacementFor(
  current: LiveModelChoice,
  choices: readonly LiveModelChoice[],
) {
  const live = choices.filter(
    (item) =>
      item.status !== "deprecated" && item.providerId === current.providerId,
  );
  return (
    live.find((item) => current.family && item.family === current.family) ??
    live.find((item) => item.maker === current.maker)
  );
}

/** One maker's models, or all; retired ones never; every search word must match. */
export function filterChoices(
  choices: readonly LiveModelChoice[],
  maker: string | null,
  query: string,
) {
  const words = query.trim().toLowerCase().split(/\s+/u).filter(Boolean);
  return choices.filter((item) => {
    if (item.status === "deprecated") return false;
    if (maker && item.maker !== maker) return false;
    const name = `${item.label} ${item.model} ${item.provider}`.toLowerCase();
    return words.every((word) => name.includes(word));
  });
}

/**
 * Changes the answer model. The catalog decides where and in which format it
 * is called. `local` is the tool that answers instead in a development build,
 * which has its own settings.
 */
export function useModelActions(
  local: LiveDeveloperRoute | undefined,
  task: "technical" | "vision" | undefined,
  answer: LiveModelSettings | undefined,
) {
  const { attempt, problem } = useAttempt();
  const live = window.nestor.liveAssistant;
  const save = (patch: Partial<LiveModelSettings>) =>
    attempt(async () => {
      if (local) {
        const next = {
          ...local,
          model: patch.model ?? local.model,
          reasoningEffort: patch.reasoningEffort ?? local.reasoningEffort,
        };
        if (task) return live.updateSettings({ developer: { [task]: next } });
        return live.chooseLocalModel(next);
      }
      return live.updateSettings({
        answer: task && answer ? { [task]: { ...answer, ...patch } } : patch,
      });
    });
  return {
    problem,
    choose: ({ providerId, model }: LiveModelChoice) =>
      save({ providerId, model, apiMode: null, baseUrl: null }),
    chooseEffort: (reasoningEffort: AiReasoningEffort) =>
      save({ reasoningEffort }),
  };
}
