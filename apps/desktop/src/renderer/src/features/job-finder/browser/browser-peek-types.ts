import { useRef } from "react";
import type { DesktopBrowserBridge } from "@nestor/contracts";

export type BrowserBridge = DesktopBrowserBridge;
export type BrowserPeekProps = {
  hasUnresolvedAttention?: boolean;
  onRecordSend?: () => void;
  /** Opens the selected job in Applications. */
  onOpenApplication?: (jobId: number) => void;
  onOpenNeed?: (taskId: number, applicationId: number) => void;
  /**
   * Width the expanded browser's toolbar keeps clear at its leading edge, for
   * the native macOS traffic lights that paint above every overlay. Undefined
   * on other platforms and in native fullscreen.
   */
  chromeInsetStart?: string | undefined;
  /** Current Job Finder route key; navigating yields an open peek sheet. */
  routeKey?: string | undefined;
};

export function useBrowserPeekRefs() {
  const viewportRef = useRef<HTMLDivElement>(null);
  const addressRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  return { viewportRef, addressRef, dialogRef, triggerRef, menuRef };
}

export type BrowserPeekRefs = ReturnType<typeof useBrowserPeekRefs>;
