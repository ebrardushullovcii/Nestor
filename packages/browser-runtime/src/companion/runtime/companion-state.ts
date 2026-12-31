import type { ApplyExecutionResult } from "@nestor/contracts";
import type { CompanionCdpPage } from "../companion-cdp-page";
import { createDiscoveryTabs } from "../discovery-tabs";
import type { CompanionTabPageStatus } from "../companion-transport";
import { reconnectPinned } from "./pinned-browser";
import type { CompanionBrowserRuntimeOptions } from "./companion-options";
import type { PersonSendWatch } from "./person-send-observer";

export interface Binding {
  key: string;
  page: CompanionCdpPage;
  browserId: string;
  controller: AbortController;
  unsubscribe: () => void;
  statusTab?: number;
  timeouts: ApplyExecutionResult["checkpoints"];
  waitingStatus?: CompanionTabPageStatus | null;
  reopened?: boolean;
  person: boolean;
  working: boolean;
  personSends?: PersonSendWatch;
}

/** What the runtime for the person's own browser keeps: the application pages open there and who works in them. */
export function createCompanionState({
  transport,
  onPageContinue,
}: CompanionBrowserRuntimeOptions) {
  const bindings = new Map<string, Binding>();
  const locks = new Map<string, Promise<void>>();
  const issuedByKey = new Map<string, Set<string>>();
  const discovery = createDiscoveryTabs(transport, (options) =>
    reconnectPinned(transport, options),
  );
  return { transport, onPageContinue, bindings, locks, issuedByKey, discovery };
}

export type CompanionState = ReturnType<typeof createCompanionState>;
