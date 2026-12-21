import { aiRoutingChanged } from "@nestor/ai-providers/access-state";
import {
  buildEnvForResolvedAiRoute,
  type ResolvedAiRouteConfig,
  type StageRoutedClientResolution,
} from "@nestor/ai-providers/route-env";
import {
  AI_PROVIDER_PRESETS,
  AiApiModeSchema,
  AiProviderControlStateSchema,
  AiReasoningEffortSchema,
  ClearAiProviderApiKeyInputSchema,
  SaveAiProviderApiKeyInputSchema,
  TestAiConnectionInputSchema,
  UpdateAiProviderSettingsInputSchema,
  getAiProviderPreset,
  inferAiProviderPresetFromBaseUrl,
  maskAiApiKey,
  type AiApiMode,
  type AiProviderControlState,
  type AiProviderKeyStatus,
  type AiProviderPresetId,
  type AiProviderSettings,
  type AiReasoningEffort,
  type AiRoutingStage,
  type AiStageRouteOverride,
  type ClearAiProviderApiKeyInput,
  type SaveAiProviderApiKeyInput,
  type TestAiConnectionInput,
  type TestAiConnectionResult,
  type UpdateAiProviderSettingsInput,
} from "@nestor/contracts";
import {
  createAiProviderSettingsStore,
  type JobStore,
} from "@nestor/db/job-store";
import { app, safeStorage } from "electron";
import { createHash } from "node:crypto";
import path from "node:path";
import { resolveDesktopUserDataDirectory } from "../setup/user-data-directory";
import {
  AiCredentialsVault,
  type AiKeyEncryption,
} from "./ai-credentials-vault";
import { getJobStore } from "./job-store";

const DEFAULT_BASE_URL = "https://opencode.ai/zen/go/v1";
const DEFAULT_MODEL = "muse-ember-1.1";
const DEFAULT_API_MODE: AiApiMode = "responses";
const DEFAULT_EFFORT: AiReasoningEffort = "high";

let cachedVault: AiCredentialsVault | null = null;
let cachedVaultPath: string | null = null;

function getDefaultVault(): AiCredentialsVault {
  const filePath = path.join(
    resolveDesktopUserDataDirectory(app),
    "ai-provider-keys.json",
  );
  if (!cachedVault || cachedVaultPath !== filePath) {
    cachedVault = new AiCredentialsVault(filePath, safeStorage);
    cachedVaultPath = filePath;
  }
  return cachedVault;
}

function parseEnvApiMode(value: string | undefined): AiApiMode | null {
  const parsed = AiApiModeSchema.safeParse(value?.trim().toLowerCase());
  return parsed.success ? parsed.data : null;
}

function parseEnvEffort(value: string | undefined): AiReasoningEffort | null {
  const parsed = AiReasoningEffortSchema.safeParse(value?.trim().toLowerCase());
  return parsed.success ? parsed.data : null;
}

function resolveEnvSummary(env: NodeJS.ProcessEnv) {
  const rawKey = env.NESTOR_AI_API_KEY?.trim() || null;
  const baseUrl = env.NESTOR_AI_BASE_URL?.trim() || null;
  const model = env.NESTOR_AI_MODEL?.trim() || null;
  const apiMode = parseEnvApiMode(env.NESTOR_AI_API_MODE);
  const reasoningEffort = parseEnvEffort(env.NESTOR_AI_REASONING_EFFORT);
  const inferredProviderId = inferAiProviderPresetFromBaseUrl(
    baseUrl ?? DEFAULT_BASE_URL,
  );
  return {
    rawKey,
    maskedKey: maskAiApiKey(rawKey),
    hasApiKey: Boolean(rawKey),
    baseUrl,
    model,
    apiMode,
    reasoningEffort,
    inferredProviderId,
  };
}

function originOf(url: string | null | undefined): string | null {
  const trimmed = url?.trim();
  if (!trimmed) return null;
  try {
    return new URL(trimmed).origin.toLowerCase();
  } catch {
    return null;
  }
}

function resolveProviderBaseUrl(
  providerId: AiProviderPresetId,
  explicitBaseUrl: string | null | undefined,
  envBaseUrl: string | null,
): string {
  const trimmed = explicitBaseUrl?.trim();
  if (trimmed) return trimmed;
  if (providerId === "custom") {
    return envBaseUrl || DEFAULT_BASE_URL;
  }
  return getAiProviderPreset(providerId).defaultBaseUrl || DEFAULT_BASE_URL;
}

function resolveProviderApiKey(
  providerId: AiProviderPresetId,
  vault: AiCredentialsVault,
  envSummary: ReturnType<typeof resolveEnvSummary>,
  targetBaseUrl?: string | null,
): {
  apiKey: string | null;
  keySource: "keychain" | "env" | "none";
  maskedKey: string | null;
} {
  const targetOrigin = originOf(targetBaseUrl);
  const presetOrigin = originOf(getAiProviderPreset(providerId).defaultBaseUrl);
  const keyMatchesPresetEndpoint =
    providerId === "custom" ||
    !targetOrigin ||
    !presetOrigin ||
    targetOrigin === presetOrigin;

  if (keyMatchesPresetEndpoint) {
    const saved = vault.readKey(providerId);
    if (saved) {
      return {
        apiKey: saved,
        keySource: "keychain",
        maskedKey:
          vault.getMetadata(providerId).maskedKey ?? maskAiApiKey(saved),
      };
    }
  }

  const envOrigin = originOf(envSummary.baseUrl ?? DEFAULT_BASE_URL);
  const envMatchesTarget =
    !targetOrigin || !envOrigin || targetOrigin === envOrigin;
  if (
    envSummary.rawKey &&
    envSummary.inferredProviderId === providerId &&
    envMatchesTarget
  ) {
    return {
      apiKey: envSummary.rawKey,
      keySource: "env",
      maskedKey: envSummary.maskedKey,
    };
  }
  return { apiKey: null, keySource: "none", maskedKey: null };
}

function hashFingerprint(parts: unknown): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

function keyDigest(apiKey: string | null): string | null {
  return apiKey
    ? createHash("sha256").update(apiKey, "utf8").digest("hex").slice(0, 16)
    : null;
}

export interface AiProviderControlDeps {
  store?: JobStore;
  vault?: AiCredentialsVault;
  env?: NodeJS.ProcessEnv;
  encryption?: AiKeyEncryption;
}

export function createAiProviderControlService(
  deps: AiProviderControlDeps = {},
) {
  const getStore = () => deps.store ?? getJobStore();
  const getVault = () => deps.vault ?? getDefaultVault();
  const getEnv = () => deps.env ?? process.env;

  const readPrimaryEffective = (
    settings: AiProviderSettings,
    vault: AiCredentialsVault,
    env: NodeJS.ProcessEnv,
  ) => {
    const envSummary = resolveEnvSummary(env);
    if (settings.configuredInApp) {
      const preset = getAiProviderPreset(settings.providerId);
      const baseUrl = resolveProviderBaseUrl(
        settings.providerId,
        settings.baseUrl,
        envSummary.baseUrl,
      );
      const model =
        settings.model.trim() ||
        preset.defaultModel ||
        envSummary.model ||
        DEFAULT_MODEL;
      const apiMode = settings.apiMode ?? preset.defaultApiMode;
      const reasoningEffort = settings.reasoningEffort ?? DEFAULT_EFFORT;
      const key = resolveProviderApiKey(
        settings.providerId,
        vault,
        envSummary,
        baseUrl,
      );
      return {
        providerId: settings.providerId,
        baseUrl,
        apiMode,
        model,
        reasoningEffort,
        source: "in_app" as const,
        hasApiKey: Boolean(key.apiKey),
        keySource: key.keySource,
        maskedKey: key.maskedKey,
        apiKey: key.apiKey,
      };
    }

    const providerId = envSummary.inferredProviderId;
    const baseUrl = envSummary.baseUrl ?? DEFAULT_BASE_URL;
    const model = envSummary.model ?? DEFAULT_MODEL;
    const apiMode = envSummary.apiMode ?? DEFAULT_API_MODE;
    const reasoningEffort = envSummary.reasoningEffort ?? DEFAULT_EFFORT;
    const key = resolveProviderApiKey(providerId, vault, envSummary, baseUrl);
    const source =
      envSummary.hasApiKey ||
      envSummary.baseUrl ||
      envSummary.model ||
      envSummary.apiMode ||
      envSummary.reasoningEffort
        ? ("env" as const)
        : ("default" as const);
    return {
      providerId,
      baseUrl,
      apiMode,
      model,
      reasoningEffort,
      source,
      hasApiKey: Boolean(key.apiKey),
      keySource: key.keySource,
      maskedKey: key.maskedKey,
      apiKey: key.apiKey,
    };
  };

  const resolveStageRoute = (
    override: AiStageRouteOverride | undefined,
    primary: ReturnType<typeof readPrimaryEffective>,
    vault: AiCredentialsVault,
    envSummary: ReturnType<typeof resolveEnvSummary>,
  ): ResolvedAiRouteConfig | null => {
    if (!override) return null;
    const hasOverride =
      Boolean(override.providerId) ||
      Boolean(override.baseUrl?.trim()) ||
      Boolean(override.apiMode) ||
      Boolean(override.model?.trim()) ||
      Boolean(override.reasoningEffort);
    if (!hasOverride) return null;

    const providerId = override.providerId ?? primary.providerId;
    const preset = getAiProviderPreset(providerId);
    const providerChanged = providerId !== primary.providerId;
    const baseUrl = override.baseUrl?.trim()
      ? override.baseUrl.trim()
      : providerChanged
        ? resolveProviderBaseUrl(providerId, null, envSummary.baseUrl)
        : primary.baseUrl;
    const model =
      override.model?.trim() ||
      (providerChanged ? preset.defaultModel : primary.model) ||
      primary.model;
    const apiMode =
      override.apiMode ??
      (providerChanged ? preset.defaultApiMode : primary.apiMode);
    const reasoningEffort = override.reasoningEffort ?? primary.reasoningEffort;
    const key = resolveProviderApiKey(providerId, vault, envSummary, baseUrl);
    const sameEndpointAsPrimary =
      !providerChanged && originOf(baseUrl) === originOf(primary.baseUrl);

    return {
      apiKey: key.apiKey ?? (sameEndpointAsPrimary ? primary.apiKey : null),
      baseUrl,
      apiMode,
      model,
      reasoningEffort,
      overrideTaskEfforts: Boolean(override.reasoningEffort),
    };
  };

  const getState = (
    envOverride?: NodeJS.ProcessEnv,
  ): AiProviderControlState => {
    const env = envOverride ?? getEnv();
    const vault = getVault();
    const settings = createAiProviderSettingsStore(getStore()).read();
    const envSummary = resolveEnvSummary(env);
    const primary = readPrimaryEffective(settings, vault, env);

    const writing = resolveStageRoute(
      settings.stageOverrides.writing,
      primary,
      vault,
      envSummary,
    );
    const keys: AiProviderKeyStatus[] = AI_PROVIDER_PRESETS.map((preset) => {
      const meta = vault.getMetadata(preset.id);
      const hasEnvKey =
        envSummary.hasApiKey && envSummary.inferredProviderId === preset.id;
      const source = meta.hasSavedKey
        ? ("keychain" as const)
        : hasEnvKey
          ? ("env" as const)
          : ("none" as const);
      return {
        providerId: preset.id,
        source,
        maskedKey: meta.hasSavedKey
          ? meta.maskedKey
          : hasEnvKey
            ? envSummary.maskedKey
            : null,
        hasSavedKey: meta.hasSavedKey,
        hasEnvKey,
        updatedAt: meta.updatedAt,
      };
    });

    return AiProviderControlStateSchema.parse({
      settings,
      writing: writing
        ? {
            providerId:
              settings.stageOverrides.writing?.providerId ?? primary.providerId,
            model: writing.model,
            hasApiKey: Boolean(writing.apiKey),
          }
        : undefined,
      effective: {
        providerId: primary.providerId,
        baseUrl: primary.baseUrl,
        apiMode: primary.apiMode,
        model: primary.model,
        reasoningEffort: primary.reasoningEffort,
        source: primary.source,
        hasApiKey: primary.hasApiKey,
        keySource: primary.keySource,
        maskedKey: primary.maskedKey,
      },
      encryptionAvailable: vault.available(),
      keys,
      envSummary: {
        hasApiKey: envSummary.hasApiKey,
        baseUrl: envSummary.baseUrl,
        model: envSummary.model,
        apiMode: envSummary.apiMode,
        reasoningEffort: envSummary.reasoningEffort,
      },
    });
  };

  const resolveRouting = (
    envOverride?: NodeJS.ProcessEnv,
  ): StageRoutedClientResolution => {
    const env = envOverride ?? getEnv();
    const envSummary = resolveEnvSummary(env);
    let settings: AiProviderSettings | null = null;
    let vault: AiCredentialsVault | null = null;
    try {
      settings = createAiProviderSettingsStore(getStore()).read();
      vault = getVault();
    } catch {
      // Unit tests without initialized desktop userData fall back cleanly to env.
      const fallbackPrimary: ResolvedAiRouteConfig = {
        apiKey: envSummary.rawKey,
        baseUrl: envSummary.baseUrl ?? DEFAULT_BASE_URL,
        apiMode: envSummary.apiMode ?? DEFAULT_API_MODE,
        model: envSummary.model ?? DEFAULT_MODEL,
        reasoningEffort: envSummary.reasoningEffort ?? DEFAULT_EFFORT,
      };
      return {
        fingerprint: hashFingerprint({
          legacy: true,
          baseUrl: fallbackPrimary.baseUrl,
          apiMode: fallbackPrimary.apiMode,
          model: fallbackPrimary.model,
          effort: fallbackPrimary.reasoningEffort,
          key: keyDigest(fallbackPrimary.apiKey),
        }),
        useLegacyEnvClient: true,
        baseEnv: env,
        primary: fallbackPrimary,
        stages: {},
      };
    }

    const primary = readPrimaryEffective(settings, vault, env);
    const stages: Partial<Record<AiRoutingStage, ResolvedAiRouteConfig>> = {};
    for (const stage of [
      "discovery",
      "fit",
      "writing",
      "apply",
      "assistant",
    ] as const) {
      const resolved = resolveStageRoute(
        settings.stageOverrides[stage],
        primary,
        vault,
        envSummary,
      );
      if (resolved) stages[stage] = resolved;
    }

    const usesKeychainForPrimary = primary.keySource === "keychain";
    const useLegacyEnvClient =
      !settings.configuredInApp && !usesKeychainForPrimary;

    const primaryRoute: ResolvedAiRouteConfig = {
      apiKey: primary.apiKey,
      baseUrl: primary.baseUrl,
      apiMode: primary.apiMode,
      model: primary.model,
      reasoningEffort: primary.reasoningEffort,
    };

    const fingerprint = hashFingerprint({
      useLegacyEnvClient,
      primary: {
        ...primaryRoute,
        apiKey: keyDigest(primaryRoute.apiKey),
      },
      stages: Object.fromEntries(
        Object.entries(stages).map(([stage, route]) => [
          stage,
          { ...route, apiKey: keyDigest(route.apiKey) },
        ]),
      ),
    });

    return {
      fingerprint,
      useLegacyEnvClient,
      baseEnv: env,
      primary: primaryRoute,
      stages,
    };
  };

  const resolveAssistantEnv = (
    envOverride?: NodeJS.ProcessEnv,
  ): NodeJS.ProcessEnv => {
    const routing = resolveRouting(envOverride);
    if (!routing.stages.assistant && routing.useLegacyEnvClient) {
      return routing.baseEnv as NodeJS.ProcessEnv;
    }
    const route = routing.stages.assistant ?? routing.primary;
    return buildEnvForResolvedAiRoute(
      routing.baseEnv,
      route,
      routing.stages.assistant ? "assistant" : undefined,
    ) as NodeJS.ProcessEnv;
  };

  const changeRouting = (
    change: () => void,
    envOverride?: NodeJS.ProcessEnv,
  ): AiProviderControlState => {
    const before = resolveRouting(envOverride);
    change();
    aiRoutingChanged(before, resolveRouting(envOverride));
    return getState(envOverride);
  };

  const updateSettings = (
    input: UpdateAiProviderSettingsInput,
    envOverride?: NodeJS.ProcessEnv,
  ): AiProviderControlState => {
    const parsed = UpdateAiProviderSettingsInputSchema.parse(input);
    return changeRouting(
      () => createAiProviderSettingsStore(getStore()).update(parsed),
      envOverride,
    );
  };

  const saveApiKey = (
    input: SaveAiProviderApiKeyInput,
    envOverride?: NodeJS.ProcessEnv,
  ): AiProviderControlState => {
    const parsed = SaveAiProviderApiKeyInputSchema.parse(input);
    return changeRouting(
      () => getVault().saveKey(parsed.providerId, parsed.apiKey),
      envOverride,
    );
  };

  const clearApiKey = (
    input: ClearAiProviderApiKeyInput,
    envOverride?: NodeJS.ProcessEnv,
  ): AiProviderControlState => {
    const parsed = ClearAiProviderApiKeyInputSchema.parse(input);
    return changeRouting(
      () => getVault().clearKey(parsed.providerId),
      envOverride,
    );
  };

  const testConnection = async (
    input: TestAiConnectionInput = {},
    options: { env?: NodeJS.ProcessEnv; fetchImpl?: typeof fetch } = {},
  ): Promise<TestAiConnectionResult> => {
    const parsed = TestAiConnectionInputSchema.parse(input);
    const env = options.env ?? getEnv();
    const envSummary = resolveEnvSummary(env);
    const vault = getVault();
    const settings = createAiProviderSettingsStore(getStore()).read();
    const primary = readPrimaryEffective(settings, vault, env);

    const providerId = parsed.providerId ?? primary.providerId;
    const preset = getAiProviderPreset(providerId);
    const providerChanged = providerId !== primary.providerId;
    const baseUrl = parsed.baseUrl?.trim()
      ? parsed.baseUrl.trim()
      : providerChanged
        ? resolveProviderBaseUrl(providerId, null, envSummary.baseUrl)
        : primary.baseUrl;
    const model =
      parsed.model?.trim() ||
      (providerChanged ? preset.defaultModel : primary.model);
    const apiMode =
      parsed.apiMode ??
      (providerChanged ? preset.defaultApiMode : primary.apiMode);
    const explicitKey = parsed.apiKey?.trim() || null;
    const resolvedKey =
      explicitKey ??
      resolveProviderApiKey(providerId, vault, envSummary, baseUrl).apiKey;

    const { testAiProviderConnection } = await import("@nestor/ai-providers");
    return testAiProviderConnection({
      apiKey: resolvedKey,
      baseUrl,
      apiMode,
      model,
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    });
  };

  return {
    getState,
    resolveRouting,
    resolveAssistantEnv,
    updateSettings,
    saveApiKey,
    clearApiKey,
    testConnection,
  };
}

const defaultService = createAiProviderControlService();

export const getAiProviderControlState = (env?: NodeJS.ProcessEnv) =>
  defaultService.getState(env);
export const resolveDesktopAiRouting = (env?: NodeJS.ProcessEnv) =>
  defaultService.resolveRouting(env);
export const resolveDesktopAssistantEnv = (env?: NodeJS.ProcessEnv) =>
  defaultService.resolveAssistantEnv(env);
export const updateAiProviderSettings = (
  input: UpdateAiProviderSettingsInput,
) => defaultService.updateSettings(input);
const keyListeners = new Set<() => void>();

/** Runs after any saved key is added or removed, from any screen. */
export function onAiProviderKeysChange(listener: () => void): () => void {
  keyListeners.add(listener);
  return () => keyListeners.delete(listener);
}

function keysChanged<T>(state: T): T {
  for (const listener of [...keyListeners]) {
    try {
      listener();
    } catch {
      /* A listener cannot undo a saved key. */
    }
  }
  return state;
}

export const saveAiProviderApiKey = (input: SaveAiProviderApiKeyInput) =>
  keysChanged(defaultService.saveApiKey(input));
export const clearAiProviderApiKey = (input: ClearAiProviderApiKeyInput) =>
  keysChanged(defaultService.clearApiKey(input));
export const testDesktopAiConnection = (input?: TestAiConnectionInput) =>
  defaultService.testConnection(input);

/**
 * The endpoint and key for one provider, for a module with its own model
 * route (Live Assistant). Only the credential is shared with Job Finder.
 */
export function resolveAiProviderCredential(
  providerId: AiProviderPresetId,
  explicitBaseUrl: string | null,
  env: NodeJS.ProcessEnv = process.env,
): { baseUrl: string; apiKey: string | null } {
  const envSummary = resolveEnvSummary(env);
  const baseUrl = resolveProviderBaseUrl(
    providerId,
    explicitBaseUrl,
    envSummary.baseUrl,
  );
  const { apiKey } = resolveProviderApiKey(
    providerId,
    getDefaultVault(),
    envSummary,
    baseUrl,
  );
  return { baseUrl, apiKey };
}
