import {
  type AiPaidSwitchOption,
  type AiProviderControlState,
  type AiProviderPresetId,
  type TestAiConnectionResult,
} from "@nestor/contracts";

import type { AiProviderDraft } from "./ai-provider-draft";

export interface AiProviderFormValues {
  state: AiProviderControlState;
  draft: AiProviderDraft;
  apiKeyInput: string;
  dirty: boolean;
  saving: boolean;
  savingKey: boolean;
  testing: boolean;
  statusMessage: string | null;
  errorMessage: string | null;
  testResult: TestAiConnectionResult | null;
}

export interface AiProviderFormActions {
  onProviderChange: (providerId: AiProviderPresetId) => void;
  onQuickSwitchPaid?: (option: AiPaidSwitchOption) => void;
  onDraftChange: (patch: Partial<AiProviderDraft>) => void;
  onApiKeyInputChange: (value: string) => void;
  onSaveKeyOnly: () => void;
  onClearKey: () => void;
  onSaveSettings: () => void;
  onDiscardChanges?: () => void;
  onTestConnection: () => void;
  onResetToEnv: () => void;
}
