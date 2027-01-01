import { UpdateAiProviderSettingsInputSchema } from "@nestor/contracts";
import { useCallback } from "react";

import { announceAiProviderStateChanged } from "../../shared/notices/ai-connection-status";

import {
  seedDraftFromState,
  areDraftsEqual,
  normalizeStageOverrides,
} from "./ai-provider-draft";
import type { AiBridge, useAiProviderDraft } from "./use-ai-provider-draft";

function validateSettingsPayload(payload: unknown): string | null {
  const parsed = UpdateAiProviderSettingsInputSchema.safeParse(payload);
  return parsed.success
    ? null
    : (parsed.error.issues[0]?.message ??
        "Check your AI provider settings before saving.");
}

export function useAiProviderSave(
  aiBridge: AiBridge | undefined,
  model: ReturnType<typeof useAiProviderDraft>,
) {
  const {
    stateRef,
    draftRef,
    apiKeyInputRef,
    draftRevisionRef,
    keyRevisionRef,
  } = model.latest;
  const {
    setSaving,
    setErrorMessage,
    setStatusMessage,
    setState,
    setDraft,
    setApiKeyInput,
  } = model.update;
  const handleSaveSettings = useCallback(async (): Promise<boolean> => {
    const currentDraft = draftRef.current;
    const currentState = stateRef.current;
    if (!aiBridge || !currentDraft || !currentState) return false;

    const currentSeeded = seedDraftFromState(currentState);
    const draftChanged = !areDraftsEqual(currentDraft, currentSeeded);
    const trimmedKey = apiKeyInputRef.current.trim();
    if (!draftChanged && !trimmedKey) return true;

    if (trimmedKey && !currentState.encryptionAvailable) {
      setErrorMessage(
        "OS keychain encryption is unavailable here, so API keys cannot be saved in-app. Set NESTOR_AI_API_KEY in your environment instead.",
      );
      return false;
    }

    const settingsPayload = {
      configuredInApp: true,
      providerId: currentDraft.providerId,
      baseUrl: currentDraft.baseUrl.trim() || null,
      apiMode: currentDraft.apiMode,
      model: currentDraft.model.trim(),
      reasoningEffort: currentDraft.reasoningEffort,
      stageOverrides: normalizeStageOverrides(currentDraft.stageOverrides),
    };

    // Validate before touching the keychain so a bad base URL never half-commits a key.
    if (draftChanged) {
      const error = validateSettingsPayload(settingsPayload);
      if (error !== null) {
        setErrorMessage(error);
        return false;
      }
    }
    const saveDraftRevision = draftRevisionRef.current;
    const saveKeyRevision = keyRevisionRef.current;
    setSaving(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      if (trimmedKey) {
        const afterKey = await aiBridge.saveApiKey({
          providerId: currentDraft.providerId,
          apiKey: trimmedKey,
        });
        setState(afterKey);
        announceAiProviderStateChanged();
        if (keyRevisionRef.current === saveKeyRevision) {
          setApiKeyInput("");
        }
        // Only a key was entered while using bundled/.env.local defaults: save
        // the key without switching away from bundled/.env.local routing.
        if (!draftChanged && !currentState.settings.configuredInApp) {
          setStatusMessage("API key saved in your OS keychain.");
          return true;
        }
      }

      if (draftChanged || currentState.settings.configuredInApp) {
        const next = await aiBridge.updateSettings(settingsPayload);
        setState(next);
        announceAiProviderStateChanged();
        if (draftRevisionRef.current === saveDraftRevision) {
          setDraft(seedDraftFromState(next));
        }
        setStatusMessage(
          "AI provider and routing saved. Applies on the next call.",
        );
      }
      return true;
    } catch (reason) {
      setErrorMessage(
        reason instanceof Error
          ? reason.message
          : "Could not save AI provider settings.",
      );
      return false;
    } finally {
      setSaving(false);
    }
  }, [aiBridge]);

  return handleSaveSettings;
}
