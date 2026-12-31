import type { WebContents } from "electron";

export type Params = Record<string, unknown>;

export interface Request {
  id: number;
  method: string;
  params?: Params;
  sessionId?: string;
}

export interface TargetInfo extends Params {
  targetId: string;
  type: string;
  title: string;
  url: string;
  attached: boolean;
  browserContextId: string;
}

export interface BrowserCdpPage {
  id: string;
  contents: WebContents;
  openerId?: string;
}

export interface BrowserCdpHost {
  pages(): readonly BrowserCdpPage[];
  createPage(url: string): Promise<BrowserCdpPage>;
  closePage(id: string): void;
  selectPage(id: string): void;
  onPageCreated(listener: (page: BrowserCdpPage) => void): () => void;
  userAgent(): string;
  emulateFocus?(pageId?: string): boolean;
  /**
   * Automation is about to send keyboard or pointer input to this page.
   * `pointerDown` is set for a pressed pointer button, which the page then
   * reports once as a mouse-down of its own. `keyDown` identifies the key
   * before the corresponding before-input-event arrives.
   */
  onAutomationInput?(
    pageId: string,
    input?: {
      pointerDown: boolean;
      keyDown?: { code: string; key: string } | null;
    },
  ): void;
  /** Keep hidden pages awake only while browser commands need them. */
  onAutomationCommand?(
    pageId: string,
    active: boolean,
    needsFocus?: boolean,
  ): void | Promise<void>;
}

export interface AttachedPage {
  page: BrowserCdpPage;
  info: TargetInfo;
  sessions: Set<string>;
  focusEmulated?: boolean;
  pointerFrame?: Promise<unknown>;
  paintSubscriptions?: number;
  inputPaintHeld?: boolean;
  inputPaintTimer?: ReturnType<typeof setTimeout>;
  inputPaintUntil?: number;
  dispose: () => void;
}

export interface SessionBinding {
  target: AttachedPage;
  nativeSessionId?: string;
  parentSessionId?: string;
  nativeTargetId?: string;
  borrowed?: boolean;
}

export function record(value: unknown): value is Params {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function string(value: unknown): string {
  return typeof value === "string" ? value : "";
}
