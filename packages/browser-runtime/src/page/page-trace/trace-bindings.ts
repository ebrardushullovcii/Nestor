import type { Page } from "playwright";
import { runTraceEnabled } from "@nestor/core/run-trace";
import { attachCurrentMailboxRedactor } from "./trace-privacy";

export const bindings = new WeakMap<Page, string>();

export interface TraceCaptureInput {
  masks: { x: number; y: number; width: number; height: number }[];
  viewport: { width: number; height: number };
  clip?: { x: number; y: number; width: number; height: number };
}

export type TracePageCapture = (
  page: Page,
  input: TraceCaptureInput,
) => Promise<Uint8Array>;

export const captures = new WeakMap<
  ReturnType<Page["context"]>,
  TracePageCapture
>();

export function configureTraceCapture(
  context: ReturnType<Page["context"]>,
  capture?: TracePageCapture,
): void {
  if (capture) captures.set(context, capture);
}

export function bindTracePage(
  page: Page,
  key: string,
  capture?: TracePageCapture,
): void {
  if (capture) captures.set(page.context(), capture);
  if (runTraceEnabled()) {
    bindings.set(page, key);
    attachCurrentMailboxRedactor(page);
  }
}
