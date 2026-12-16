import {
  AiProviderSettingsSchema,
  AiStageOverridesSchema,
  UpdateAiProviderSettingsInputSchema,
  type AiProviderSettings,
  type AiStageOverrides,
  type UpdateAiProviderSettingsInput,
} from "@nestor/contracts";
import type { JobStore } from "./job-store";

export const AI_PROVIDER_SETTINGS_SCHEMA = `
CREATE TABLE IF NOT EXISTS ai_provider_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  configured_in_app INTEGER NOT NULL DEFAULT 0 CHECK (configured_in_app IN (0, 1)),
  provider_id TEXT NOT NULL DEFAULT 'opencode_go',
  base_url TEXT,
  api_mode TEXT NOT NULL DEFAULT 'responses',
  model TEXT NOT NULL DEFAULT 'muse-ember-1.1',
  reasoning_effort TEXT NOT NULL DEFAULT 'high',
  stage_overrides_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT
);
INSERT OR IGNORE INTO ai_provider_settings (id) VALUES (1);
`;

// Untouched rows on upgraded databases can still hold an earlier default
// route (DeepSeek V4.1 Flash before #700, or the retired muse-ember-1.1-free
// promo route). Align unconfigured rows holding those exact defaults with the
// current code defaults; rows the person configured in the app are never touched.
const LEGACY_DEFAULT_ROUTES = [
  {
    providerId: "opencode_go",
    model: "deepseek-v4.1-flash",
    apiMode: "chat_completions",
  },
  {
    providerId: "opencode_go",
    model: "muse-ember-1.1-free",
    apiMode: "responses",
  },
] as const;
const CURRENT_DEFAULTS = AiProviderSettingsSchema.parse({});

function holdsLegacyDefaultRoute(settings: {
  providerId: string;
  model: string;
  apiMode: string;
}): boolean {
  return LEGACY_DEFAULT_ROUTES.some(
    (legacy) =>
      settings.providerId === legacy.providerId &&
      settings.model === legacy.model &&
      settings.apiMode === legacy.apiMode,
  );
}

type AiProviderSettingsRow = {
  configured_in_app: number;
  provider_id: string;
  base_url: string | null;
  api_mode: string;
  model: string;
  reasoning_effort: string;
  stage_overrides_json: string;
  updated_at: string | null;
};

function parseStageOverrides(raw: string | null | undefined): AiStageOverrides {
  if (!raw) return {};
  try {
    return AiStageOverridesSchema.parse(JSON.parse(raw));
  } catch {
    return {};
  }
}

function rowToSettings(
  row: AiProviderSettingsRow | undefined,
): AiProviderSettings {
  if (!row) return AiProviderSettingsSchema.parse({});
  return AiProviderSettingsSchema.parse({
    configuredInApp: Boolean(row.configured_in_app),
    providerId: row.provider_id,
    baseUrl: row.base_url,
    apiMode: row.api_mode,
    model: row.model,
    reasoningEffort: row.reasoning_effort,
    stageOverrides: parseStageOverrides(row.stage_overrides_json),
    updatedAt: row.updated_at,
  });
}

export function createAiProviderSettingsStore(store: JobStore) {
  const { sql } = store;

  const ensureRow = () => {
    sql("INSERT OR IGNORE INTO ai_provider_settings (id) VALUES (1)").run();
    for (const legacy of LEGACY_DEFAULT_ROUTES) {
      sql(
        `UPDATE ai_provider_settings
         SET api_mode = ?, model = ?, reasoning_effort = ?
         WHERE id = 1
           AND configured_in_app = 0
           AND updated_at IS NULL
           AND provider_id = ?
           AND model = ?
           AND api_mode = ?`,
      ).run(
        CURRENT_DEFAULTS.apiMode,
        CURRENT_DEFAULTS.model,
        CURRENT_DEFAULTS.reasoningEffort,
        legacy.providerId,
        legacy.model,
        legacy.apiMode,
      );
    }
  };

  const read = (): AiProviderSettings => {
    ensureRow();
    const row = sql(
      `SELECT configured_in_app, provider_id, base_url, api_mode, model,
              reasoning_effort, stage_overrides_json, updated_at
       FROM ai_provider_settings WHERE id = 1`,
    ).get() as AiProviderSettingsRow | undefined;
    return rowToSettings(row);
  };

  return {
    read,
    update(input: UpdateAiProviderSettingsInput): AiProviderSettings {
      const patch = UpdateAiProviderSettingsInputSchema.parse(input);
      return store.transaction(() => {
        const stored = read();
        // A partial save that turns in-app settings on without naming a model
        // or API mode must not activate a leftover pre-#700 default route.
        const current =
          !stored.configuredInApp &&
          patch.configuredInApp === true &&
          patch.model === undefined &&
          patch.apiMode === undefined &&
          holdsLegacyDefaultRoute(stored)
            ? {
                ...stored,
                apiMode: CURRENT_DEFAULTS.apiMode,
                model: CURRENT_DEFAULTS.model,
                reasoningEffort: CURRENT_DEFAULTS.reasoningEffort,
              }
            : stored;
        const next = AiProviderSettingsSchema.parse({
          configuredInApp: patch.configuredInApp ?? current.configuredInApp,
          providerId: patch.providerId ?? current.providerId,
          baseUrl:
            patch.baseUrl !== undefined ? patch.baseUrl : current.baseUrl,
          apiMode: patch.apiMode ?? current.apiMode,
          model: patch.model !== undefined ? patch.model : current.model,
          reasoningEffort: patch.reasoningEffort ?? current.reasoningEffort,
          stageOverrides:
            patch.stageOverrides !== undefined
              ? patch.stageOverrides
              : current.stageOverrides,
          updatedAt: new Date().toISOString(),
        });
        sql(
          `UPDATE ai_provider_settings
           SET configured_in_app = ?,
               provider_id = ?,
               base_url = ?,
               api_mode = ?,
               model = ?,
               reasoning_effort = ?,
               stage_overrides_json = ?,
               updated_at = ?
           WHERE id = 1`,
        ).run(
          Number(next.configuredInApp),
          next.providerId,
          next.baseUrl,
          next.apiMode,
          next.model,
          next.reasoningEffort,
          JSON.stringify(next.stageOverrides),
          next.updatedAt,
        );
        return read();
      });
    },
  };
}
export type AiProviderSettingsStore = ReturnType<
  typeof createAiProviderSettingsStore
>;
