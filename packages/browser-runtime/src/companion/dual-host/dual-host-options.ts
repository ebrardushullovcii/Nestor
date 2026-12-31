import type {
  ApplyExecutionResult,
  ExternalBrowserPreference,
} from "@nestor/contracts";
import type { BrowserSessionRuntime } from "../../shared/runtime-types";
import type { CompanionBrowserRuntime } from "../runtime/companion-options";

export type Host = "built_in" | "companion";

export interface AutoSwitchEvent {
  applicationPageBindingKey: string | undefined;
  reason: NonNullable<ApplyExecutionResult["blocker"]>["code"];
  browserId: string;
  browserName: string | null;
  profileLabel: string | null;
}

export interface DualHostBrowserRuntimeOptions {
  builtIn: BrowserSessionRuntime & { close?: () => Promise<void> };
  companion: BrowserSessionRuntime &
    Pick<
      CompanionBrowserRuntime,
      "getPinnedState" | "ensurePinnedConnected"
    > & {
      close?: () => Promise<void>;
    };
  getPreference: () => ExternalBrowserPreference;
  onAutoSwitch?: (event: AutoSwitchEvent) => void | Promise<void>;
}

export interface DualHostBrowserRuntime extends BrowserSessionRuntime {
  close(): Promise<void>;
}
