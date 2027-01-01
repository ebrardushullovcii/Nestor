import type { RawApplyPageMessage } from "@nestor/contracts";
import type {
  CompanionTabDetachedEvent,
  CompanionTempUploadFile,
  CompanionTransport,
} from "../companion-transport";
import { CompanionNetwork } from "../companion-network";
import type { CompanionSelectedFile } from "../network/network-state";

export interface FrameWorld {
  id: string;
  parentId: string | undefined;
  sessionId: string | undefined;
  contextId: number;
  objectId: string;
  loaderId: string;
  url: string;
  name: string;
  prefix: string;
  closedRoots: number[];
}

export interface CompanionTabOptions {
  transport: CompanionTransport;
  browserId: string;
  tabId: number;
  prefix?: string;
  onDetach?: (event: CompanionTabDetachedEvent) => void;
  onCommandTimeout?: (detail: string) => void;
}

/** Everything CompanionTab remembers while the app runs. */
export class TabState {
  readonly network = new CompanionNetwork();
  readonly messages: RawApplyPageMessage[] = [];
  readonly uploads = new Set<CompanionTempUploadFile>();
  readonly selections = new Map<string, CompanionSelectedFile>();
  readonly worlds = new Map<string, FrameWorld>();
  readonly refs = new Map<string, FrameWorld>();
  readonly secretRefs = new Set<string>();
  readonly targets = new Map<
    string,
    { parent?: string; ready: Promise<void> }
  >();
  readonly unsubscribe: (() => void)[] = [];
  readonly detached = new AbortController();
  preserveUploadsOnDetach = false;
  tabClosed = false;
  deferredUploadCloseOff: (() => void) | undefined;
  nextWorld = 0;
  focusEmulated = false;
  mainFrameId: string | undefined;
  mainFrameLoading = false;
  lastActivityMs = 0;
  readonly activityWaiters = new Set<() => void>();
  readonly loadStopWaiters = new Set<() => void>();
  signal: AbortSignal | undefined;
  url = "";
  title = "";
  constructor(readonly options: CompanionTabOptions) {}

  get id() {
    return this.options.tabId;
  }
  get isDetached() {
    return this.detached.signal.aborted;
  }
  get detachSignal() {
    return this.detached.signal;
  }
}
