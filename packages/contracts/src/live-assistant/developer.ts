import { z } from "zod";
import { AiReasoningEffortSchema } from "../ai-settings";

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

const route = LiveDeveloperRouteSchema.nullable().default(null);
/** Null: the provider chosen under AI model. */
export const LiveDeveloperSettingsSchema = z.object({
  /** Answers during a call and the prep chat. */
  live: route,
  /** The summary, the review of the answers, practice and the follow-up email. */
  afterCall: route,
});

export interface LiveDeveloperConnection {
  readonly tool: LiveDeveloperTool;
  readonly ready: boolean;
  /** Its version or address when ready, else the one thing to do. */
  readonly detail: string;
  readonly models: readonly {
    readonly model: string;
    readonly label: string;
  }[];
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
