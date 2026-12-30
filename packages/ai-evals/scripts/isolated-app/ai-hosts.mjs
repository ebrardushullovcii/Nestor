import { URL } from "node:url";

const PROVIDER_DEFAULT_HOSTS = Object.freeze({
  openai: "api.openai.com",
  anthropic: "api.anthropic.com",
  gemini: "generativelanguage.googleapis.com",
  google: "generativelanguage.googleapis.com",
  opencode: "opencode.ai",
  opencode_go: "opencode.ai",
  opencode_zen: "opencode.ai",
  meta_ai: "api.meta.ai",
  openrouter: "openrouter.ai",
  deepseek: "api.deepseek.com",
});

const AI_BASE_URL_ENV_KEYS = [
  "NESTOR_AI_BASE_URL",
  "NESTOR_AI_ASSISTANT_BASE_URL",
  "NESTOR_AI_VISION_BASE_URL",
  "NESTOR_RESUME_VISION_BASE_URL",
  "NESTOR_BROWSER_VISION_BASE_URL",
  "OPENAI_BASE_URL",
  "ANTHROPIC_BASE_URL",
  "GEMINI_BASE_URL",
  "OPENROUTER_BASE_URL",
  "DEEPSEEK_BASE_URL",
];

/**
 * Extracts explicit remote AI API hostnames from `aiEnv` for `--live-ai` runs.
 * Standard provider hostnames are added ONLY for the configured provider when
 * no custom base URL is set.
 */
export function extractAllowedAiHosts(aiEnv = {}) {
  const hosts = new Set();
  const addUrlHost = (raw) => {
    const trimmed = typeof raw === "string" ? raw.trim() : "";
    if (!trimmed) return false;
    try {
      const parsed = new URL(trimmed);
      if (parsed.hostname) {
        hosts.add(parsed.hostname.toLowerCase());
        return true;
      }
    } catch {
      /* ignore invalid URL */
    }
    return false;
  };

  let hasCustomBaseUrl = false;
  for (const key of AI_BASE_URL_ENV_KEYS) {
    if (addUrlHost(aiEnv[key])) {
      hasCustomBaseUrl = true;
    }
  }
  for (const [key, value] of Object.entries(aiEnv ?? {})) {
    if (
      /^(?:NESTOR_.*|OPENAI|ANTHROPIC|GEMINI|GOOGLE|OPENROUTER|DEEPSEEK|OPENCODE|META_AI)_BASE_URL$/i.test(
        key,
      )
    ) {
      if (addUrlHost(value)) {
        hasCustomBaseUrl = true;
      }
    }
  }

  if (!hasCustomBaseUrl) {
    const providerHint = String(
      aiEnv.NESTOR_AI_PROVIDER ?? aiEnv.AI_PROVIDER ?? "",
    )
      .trim()
      .toLowerCase();
    if (providerHint && PROVIDER_DEFAULT_HOSTS[providerHint]) {
      hosts.add(PROVIDER_DEFAULT_HOSTS[providerHint]);
    } else {
      if (aiEnv.OPENAI_API_KEY?.trim())
        hosts.add(PROVIDER_DEFAULT_HOSTS.openai);
      if (aiEnv.ANTHROPIC_API_KEY?.trim())
        hosts.add(PROVIDER_DEFAULT_HOSTS.anthropic);
      if (aiEnv.GEMINI_API_KEY?.trim() || aiEnv.GOOGLE_API_KEY?.trim())
        hosts.add(PROVIDER_DEFAULT_HOSTS.gemini);
      if (aiEnv.OPENROUTER_API_KEY?.trim())
        hosts.add(PROVIDER_DEFAULT_HOSTS.openrouter);
      if (aiEnv.DEEPSEEK_API_KEY?.trim())
        hosts.add(PROVIDER_DEFAULT_HOSTS.deepseek);
      if (aiEnv.NESTOR_AI_API_KEY?.trim())
        hosts.add(PROVIDER_DEFAULT_HOSTS.opencode_go);
    }
  }

  return [...hosts];
}
