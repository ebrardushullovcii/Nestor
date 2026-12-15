/**
 * Published output limits for the product's configured routes, including
 * reasoning tokens. Keep these in one place rather than budgeting each task.
 * Source: https://models.opencode.ai/providers/opencode-go/ (2026-11-06).
 * Unknown routes omit the field and let the provider choose its allowance.
 */
const MODEL_OUTPUT_LIMITS: Readonly<Record<string, number>> = {
  "muse-ember-1.1-free": 270_000,
  "muse-ember-1.1:free": 270_000,
  "muse-ember-1.1": 270_000,
  "muse-ember-1.0": 270_000,
  "muse-ember": 270_000,
  "deepseek-v4.1-flash": 384_000,
  "deepseek-v4.1-flash-1214": 384_000,
  "deepseek-v4.1-flash-fast": 384_000,
  "deepseek-v4.1-flash-ultra-fast": 384_000,
  "deepseek-v4-flash": 384_000,
  "deepseek-v4-pro": 384_000,
  "muse-spark-1.3": 131_072,
  "muse-spark-1.3-contributor": 131_072,
  "muse-spark-1.2": 131_072,
  "muse-spark-1.2-contributor": 131_072,
  "gpt-5.6-luna": 128_000,
  "gpt-6-luna": 128_000,
};

export function modelOutputLimit(model: string): number | undefined {
  const direct = MODEL_OUTPUT_LIMITS[model];
  if (direct !== undefined) return direct;
  const normalized = model.trim().toLowerCase();
  const slashIndex = normalized.indexOf("/");
  const bare = slashIndex >= 0 ? normalized.slice(slashIndex + 1) : normalized;
  return MODEL_OUTPUT_LIMITS[bare];
}
