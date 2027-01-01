import type { Page, Frame, BrowserContext } from "playwright";

interface ServiceWorkerSafetyFinding {
  reason: string;
  channel: string;
  phase: string;
  workerUrls: string[];
  detail: string;
}

export interface ApplicationRunServiceWorkerSentinel {
  check(phase: string): Promise<ServiceWorkerSafetyFinding | null>;
  attachPage(page: Page): void;
  pendingWorkerEventCount(): number;
  detach(): void;
  armAccountWindow(token: string, expiresAtMs: number): Promise<Page | null>;
  onDetach?(listener: () => void): void;
  disarmAccountWindow(): void;
  isDetached(): boolean;
}

export function openPrepareOnlyProviderWriteWindow(
  page: Page,
  input: {
    origins: readonly string[];
    disclosableValues: readonly string[];
    active: () => boolean;
    login?: { frame: Frame; formAction: string; token: string };
  },
): Promise<(() => Promise<void>) & { writes(): number }> {
  void page;
  void input;
  return Promise.resolve(
    Object.assign(() => Promise.resolve(), { writes: () => 0 }),
  );
}

const activeAccountWindows = new WeakMap<Page, Page>();

const claimedAccountWindows = new WeakSet<Page>();

export const isClaimedAccountWindow = (page: Page): boolean =>
  claimedAccountWindows.has(page);

export const hasActiveAccountWindow = (page: Page): boolean => {
  const child = activeAccountWindows.get(page);
  return !!child && !child.isClosed();
};

export const ACCOUNT_WINDOW_OPEN_MESSAGE =
  "An account window is open for this application; finish or close it first.";

export function createApplicationRunServiceWorkerSentinel(input: {
  context: BrowserContext;
  targetUrl: string;
  now?: () => Date;
}): ApplicationRunServiceWorkerSentinel {
  let page: Page | null = null,
    detached = false;
  let resolveChild: ((page: Page | null) => void) | null = null;
  const listeners: (() => void)[] = [];
  const onPage = (child: Page) => {
    void child
      .opener()
      .then((opener) => {
        if (!detached && opener === page && resolveChild && page) {
          claimedAccountWindows.add(child);
          activeAccountWindows.set(page, child);
          resolveChild(child);
          resolveChild = null;
        }
      })
      .catch(() => undefined);
  };
  input.context.on?.("page", onPage);
  return {
    check: () => Promise.resolve(null),
    attachPage: (next) => {
      page = next;
    },
    pendingWorkerEventCount: () => 0,
    onDetach: (listener) => {
      listeners.push(listener);
    },
    armAccountWindow: () =>
      new Promise((resolve) => {
        resolveChild = resolve;
      }),
    disarmAccountWindow: () => {
      resolveChild?.(null);
      resolveChild = null;
    },
    isDetached: () => detached,
    detach: () => {
      detached = true;
      resolveChild?.(null);
      resolveChild = null;
      input.context.off?.("page", onPage);
      for (const listener of listeners) listener();
    },
  };
}
