import { z } from "zod";
import {
  AiReasoningEffortSchema,
  type AiReasoningEffort,
} from "../ai-settings";

/**
 * Development builds only: a tool the developer is signed in to answers instead
 * of a provider with a key. A build for people never offers or uses these.
 */
export const LiveDeveloperToolSchema = z.enum(["claude", "codex", "proxy"]);
export type LiveDeveloperTool = z.infer<typeof LiveDeveloperToolSchema>;

export const LiveDeveloperRouteSchema = z.object({
  tool: LiveDeveloperToolSchema,
  model: z.string().trim().min(1).max(200),
  reasoningEffort: AiReasoningEffortSchema.default("low"),
});
export type LiveDeveloperRoute = z.infer<typeof LiveDeveloperRouteSchema>;

/**
 * "provider": the one chosen under AI model. Null: nothing chosen yet, so the
 * tool named by `NESTOR_LIVE_LOCAL_CLI` answers, or the provider without one.
 */
const route = z
  .union([z.literal("provider"), LiveDeveloperRouteSchema])
  .nullable()
  .default(null);
export const LiveDeveloperSettingsSchema = z.object({
  /** Answers during a call and the prep chat. */
  live: route,
  /** The summary, the review of the answers, practice and the follow-up email. */
  afterCall: route,
  /** Null inherits live for in-call tasks and afterCall for summary. */
  technical: route,
  vision: route,
  compaction: route,
  summary: route,
  /** Where the proxy listens on this computer. Its key is stored with the provider keys. */
  proxyUrl: z.string().trim().url().max(300).nullable().default(null),
});
export type LiveDeveloperSettings = z.infer<typeof LiveDeveloperSettingsSchema>;

export interface LiveDeveloperModel {
  readonly model: string;
  readonly label: string;
  /** The efforts it accepts, lowest first. */
  readonly efforts: readonly AiReasoningEffort[];
}

export interface LiveDeveloperConnection {
  readonly tool: LiveDeveloperTool;
  readonly ready: boolean;
  /** Its version or address when ready, else the one thing to do. */
  readonly detail: string;
  /** What to run in a terminal to do that thing. */
  readonly command?: string;
  readonly models: readonly LiveDeveloperModel[];
  /** Only the proxy has a key; never the key itself. */
  readonly hasKey?: boolean;
}

export const LiveProxyConnectionSchema = z.object({
  /** On this computer only. */
  url: z.string().trim().url().max(300),
  /** Left out to keep the saved one. */
  key: z.string().trim().min(1).max(4_096).optional(),
});
export type LiveProxyConnection = z.infer<typeof LiveProxyConnectionSchema>;

export interface LiveDeveloperBridge {
  /** Null where developer connections are not switched on. */
  developerConnections(): Promise<readonly LiveDeveloperConnection[] | null>;
  /** Asks it one short question. Rejects with why it could not answer. */
  testDeveloperRoute(input: LiveDeveloperRoute): Promise<void>;
  connectProxy(input: LiveProxyConnection): Promise<void>;
}
