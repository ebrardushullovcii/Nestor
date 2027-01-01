import type { BrowserSessionRuntime } from "../../shared/runtime-types";
import type {
  CompanionTransport,
  CompanionPinnedState,
} from "../companion-transport";

export interface CompanionBrowserRuntimeOptions {
  transport: CompanionTransport & {
    reportExtensionMethodUnsupported?(browserId: string, method: string): void;
  };
  onPageContinue?: (pageBindingKey: string) => void | Promise<void>;
}

export interface CompanionBrowserRuntime extends BrowserSessionRuntime {
  getPinnedState(): CompanionPinnedState;
  ensurePinnedConnected?(options?: {
    timeoutMs?: number | undefined;
    signal?: AbortSignal | undefined;
  }): Promise<CompanionPinnedState>;
  close(): Promise<void>;
}
