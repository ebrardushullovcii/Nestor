import {
  LiveAssistantSettingsSchema,
  type LiveDeveloperSettings,
} from "@nestor/contracts";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { buildAnswerRoute } from "./answer-route";
import { developerRoutes } from "./developer-routes";

vi.mock("electron", () => ({
  app: { getPath: () => "/nowhere" },
  safeStorage: { isEncryptionAvailable: () => false },
}));
vi.mock("../../services/ai-provider-control", () => ({
  getAiProviderControlState: () => ({ settings: {}, keys: [] }),
  resolveAiProviderCredential: () => ({
    baseUrl: "https://example.com/v1",
    apiKey: "provider-key",
  }),
}));
vi.mock("../../services/model-catalog", () => ({
  modelCatalog: () => ({ providers: {}, byId: {} }),
}));

beforeEach(() => {
  vi.stubEnv("NESTOR_DEV_CONNECTIONS", "1");
  vi.stubEnv("NESTOR_LIVE_LOCAL_CLI", "");
  vi.stubEnv("NESTOR_LIVE_CLIPROXY_KEY", "proxy-key");
});
afterEach(() => vi.unstubAllEnvs());

const PROXY = {
  tool: "proxy",
  model: "made-up",
  reasoningEffort: "low",
} as const;
const route = (developer: Partial<LiveDeveloperSettings>) => {
  const settings = LiveAssistantSettingsSchema.parse({ developer });
  return buildAnswerRoute({
    model: settings.answer,
    stage: "live",
    developer: settings.developer,
  });
};

test("a tool answers where it is chosen, and the environment's until then", () => {
  expect(route({ live: PROXY }).local).toEqual(PROXY);
  expect(route({ afterCall: PROXY }).local).toBeUndefined();
  vi.stubEnv("NESTOR_LIVE_LOCAL_CLI", "cliproxy");
  vi.stubEnv("NESTOR_LIVE_CLIPROXY_MODEL", "other(high)");
  expect(route({}).local).toEqual({
    tool: "proxy",
    model: "other",
    reasoningEffort: "high",
  });
  expect(route({ live: "provider" }).local).toBeUndefined();
});

test("without the switch, or in a build for people, the setting does nothing", () => {
  vi.stubEnv("NESTOR_DEV_CONNECTIONS", "");
  expect(route({ live: PROXY }).local).toBeUndefined();
  vi.stubEnv("NESTOR_DEV_CONNECTIONS", "1");
  vi.stubEnv("NESTOR_LIVE_LOCAL_CLI", "cliproxy");
  vi.stubEnv("DEV", false);
  const built = route({ live: PROXY });
  expect(built).toMatchObject({ ok: true });
  expect(built.local).toBeUndefined();
});

test("a build for people has none of the handlers", async () => {
  vi.stubEnv("DEV", false);
  vi.resetModules();
  const built = (await import("./developer-routes")).developerRoutes;
  const host = {} as Parameters<typeof built.connectProxy>[0];
  expect(built.developerConnections(host, undefined)).toBeNull();
  for (const name of [
    "testDeveloperRoute",
    "connectProxy",
    "chooseLocalModel",
  ] as const)
    expect(() => built[name](host, PROXY)).toThrow("available");
  expect(developerRoutes.connectProxy).not.toBe(built.connectProxy);
});
