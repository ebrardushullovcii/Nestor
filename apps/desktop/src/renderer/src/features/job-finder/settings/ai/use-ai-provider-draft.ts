import {
  getAiProviderPreset,
  type AiPaidSwitchOption,
  type AiProviderControlState,
  type AiProviderPresetId,
  type TestAiConnectionResult,
} from "@nestor/contracts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { createReadCache } from "../settings-read-cache";

import type { AiProviderDraft } from "./ai-provider-draft";
import { seedDraftFromState, areDraftsEqual } from "./ai-provider-draft";

export type AiBridge = typeof window.nestor.ai;
const providerStateCache = createReadCache<AiProviderControlState>();

export function useAiProviderDraft(aiBridge: AiBridge | undefined) {
  const [state, setState] = useState<AiProviderControlState | null>(() =>
    providerStateCache.read(aiBridge),
  );
  const [draft, setDraft] = useState<AiProviderDraft | null>(() =>
    state ? seedDraftFromState(state) : null,
  );
  const [apiKeyInput, setApiKeyInput] = useState("");
  const { progress, updateProgress } = useAiProviderProgress();
  const { setStatusMessage, setErrorMessage, setTestResult } = updateProgress;

  // Revision counters keep edits typed while a save is in flight from being
  // overwritten when the earlier save response resolves.
  const draftRevisionRef = useRef(0);
  const keyRevisionRef = useRef(0);
  const stateRef = useRef(state);
  stateRef.current = state;
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const apiKeyInputRef = useRef(apiKeyInput);
  apiKeyInputRef.current = apiKeyInput;
  const loadState = useCallback(async () => {
    if (!aiBridge) return;
    try {
      const revision = draftRevisionRef.current;
      const next = await aiBridge.getState();
      setState(next);
      // The form may already be open on the last read: keep what was typed.
      if (draftRevisionRef.current === revision)
        setDraft(seedDraftFromState(next));
      setErrorMessage(null);
    } catch (reason) {
      setErrorMessage(
        reason instanceof Error
          ? reason.message
          : "Could not load AI provider settings.",
      );
    }
  }, [aiBridge]);

  useEffect(() => {
    if (!aiBridge) return;
    void loadState();
  }, [aiBridge, loadState]);

  useEffect(() => {
    if (aiBridge && state) providerStateCache.write(aiBridge, state);
  }, [aiBridge, state]);

  const seededDraft = useMemo(
    () => (state ? seedDraftFromState(state) : null),
    [state],
  );
  const hasDraftChanges = Boolean(
    draft && seededDraft && !areDraftsEqual(draft, seededDraft),
  );
  const hasPendingApiKey = Boolean(apiKeyInput.trim());
  const hasUnsavedChanges = hasDraftChanges || hasPendingApiKey;
  const updateDraft = (patch: Partial<AiProviderDraft>) => {
    draftRevisionRef.current += 1;
    setDraft((current) => (current ? { ...current, ...patch } : current));
    setStatusMessage(null);
    setErrorMessage(null);
    setTestResult(null);
  };

  const handleProviderChange = (providerId: AiProviderPresetId) => {
    const preset = getAiProviderPreset(providerId);
    updateDraft({
      providerId,
      baseUrl: preset.defaultBaseUrl,
      apiMode: preset.defaultApiMode,
      model: preset.defaultModel,
    });
    keyRevisionRef.current += 1;
    setApiKeyInput("");
  };

  const handleQuickSwitchPaid = (option: AiPaidSwitchOption) => {
    const providerChanged = draft?.providerId !== option.providerId;
    updateDraft({
      providerId: option.providerId,
      baseUrl: option.baseUrl,
      apiMode: option.apiMode,
      model: option.model,
    });
    if (providerChanged) {
      keyRevisionRef.current += 1;
      setApiKeyInput("");
    }
    const targetKey = state?.keys.find(
      (entry) => entry.providerId === option.providerId,
    );
    const needsKey = !targetKey || targetKey.source === "none";
    setStatusMessage(
      needsKey
        ? `Switched draft to ${option.label}. Paste your ${getAiProviderPreset(option.providerId).label} API key below, then click Save AI settings.`
        : `Switched draft to ${option.label} (existing key kept). Click Save AI settings to apply.`,
    );
  };

  const handleDiscardChanges = () => {
    if (!state) return;
    draftRevisionRef.current += 1;
    keyRevisionRef.current += 1;
    setDraft(seedDraftFromState(state));
    setApiKeyInput("");
    setStatusMessage(null);
    setErrorMessage(null);
    setTestResult(null);
  };

  function updateApiKeyInput(value: string) {
    keyRevisionRef.current += 1;
    setApiKeyInput(value);
    setStatusMessage(null);
    setErrorMessage(null);
    setTestResult(null);
  }
  return {
    values: {
      state,
      draft,
      apiKeyInput,
      hasDraftChanges,
      hasPendingApiKey,
      hasUnsavedChanges,
    },
    progress,
    latest: {
      stateRef,
      draftRef,
      apiKeyInputRef,
      draftRevisionRef,
      keyRevisionRef,
    },
    update: {
      setState,
      setDraft,
      setApiKeyInput,
      ...updateProgress,
    },
    edit: {
      updateDraft,
      handleProviderChange,
      handleQuickSwitchPaid,
      handleDiscardChanges,
      updateApiKeyInput,
    },
  };
}

function useAiProviderProgress() {
  const [saving, setSaving] = useState(false);
  const [savingKey, setSavingKey] = useState(false);
  const [testing, setTesting] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<TestAiConnectionResult | null>(
    null,
  );

  return {
    progress: {
      saving,
      savingKey,
      testing,
      statusMessage,
      errorMessage,
      testResult,
    },
    updateProgress: {
      setSaving,
      setSavingKey,
      setTesting,
      setStatusMessage,
      setErrorMessage,
      setTestResult,
    },
  };
}
