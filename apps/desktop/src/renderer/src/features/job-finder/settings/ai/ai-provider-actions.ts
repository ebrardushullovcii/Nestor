import { announceAiProviderStateChanged } from "../../shared/notices/ai-connection-status";

import { seedDraftFromState } from "./ai-provider-draft";
import type { AiBridge, useAiProviderDraft } from "./use-ai-provider-draft";

export function aiProviderActions(
  aiBridge: AiBridge,
  model: ReturnType<typeof useAiProviderDraft>,
) {
  const { draft, apiKeyInput } = model.values;
  const {
    setSaving,
    setErrorMessage,
    setStatusMessage,
    setState,
    setDraft,
    setApiKeyInput,
    setSavingKey,
    setTesting,
    setTestResult,
  } = model.update;
  const { draftRevisionRef, keyRevisionRef } = model.latest;
  const handleResetToEnv = async () => {
    setSaving(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const next = await aiBridge.updateSettings({
        configuredInApp: false,
        stageOverrides: {},
      });
      draftRevisionRef.current += 1;
      keyRevisionRef.current += 1;
      setState(next);
      announceAiProviderStateChanged();
      setDraft(seedDraftFromState(next));
      setApiKeyInput("");
      setStatusMessage("Reverted to default settings.");
    } catch (reason) {
      setErrorMessage(
        reason instanceof Error
          ? reason.message
          : "Could not reset AI settings.",
      );
    } finally {
      setSaving(false);
    }
  };

  const handleSaveKeyOnly = async () => {
    if (!draft || !apiKeyInput.trim()) return;
    const saveKeyRevision = keyRevisionRef.current;
    setSavingKey(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const next = await aiBridge.saveApiKey({
        providerId: draft.providerId,
        apiKey: apiKeyInput.trim(),
      });
      setState(next);
      announceAiProviderStateChanged();
      if (keyRevisionRef.current === saveKeyRevision) {
        setApiKeyInput("");
      }
      setStatusMessage("API key saved in your OS keychain.");
    } catch (reason) {
      setErrorMessage(
        reason instanceof Error ? reason.message : "Could not save API key.",
      );
    } finally {
      setSavingKey(false);
    }
  };

  const handleClearKey = async () => {
    if (!draft) return;
    setSavingKey(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const next = await aiBridge.clearApiKey({
        providerId: draft.providerId,
      });
      setState(next);
      announceAiProviderStateChanged();
      setStatusMessage("Saved API key removed from OS keychain.");
    } catch (reason) {
      setErrorMessage(
        reason instanceof Error ? reason.message : "Could not clear API key.",
      );
    } finally {
      setSavingKey(false);
    }
  };

  const handleTestConnection = async () => {
    if (!draft) return;
    setTesting(true);
    setErrorMessage(null);
    setTestResult(null);
    try {
      const result = await aiBridge.testConnection({
        providerId: draft.providerId,
        baseUrl: draft.baseUrl.trim() || null,
        apiMode: draft.apiMode,
        model: draft.model.trim() || undefined,
        ...(apiKeyInput.trim() ? { apiKey: apiKeyInput.trim() } : {}),
      });
      setTestResult(result);
    } catch (reason) {
      setErrorMessage(
        reason instanceof Error
          ? reason.message
          : "Connection check could not run.",
      );
    } finally {
      setTesting(false);
    }
  };

  return {
    handleResetToEnv,
    handleSaveKeyOnly,
    handleClearKey,
    handleTestConnection,
  };
}
