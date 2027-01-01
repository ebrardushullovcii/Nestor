import type { BrowserSessionRuntime } from "@nestor/browser-runtime";

export type ApplicationContinuationPage = {
  startingUrl: string | undefined;
  reopenFromAddress: boolean;
  keptPage: boolean;
  reopenedAccessPage: boolean;
  transferredPage: Awaited<
    ReturnType<NonNullable<BrowserSessionRuntime["readApplicationPageBinding"]>>
  > | null;
};
