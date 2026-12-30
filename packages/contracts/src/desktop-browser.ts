import { z } from "zod";
import {
  BrowserPasswordPromptSchema,
  type BrowserPasswordsBridge,
} from "./browser-passwords";
import type { SiteIconsBridge } from "./site-icons";

const BrowserTabIdSchema = z.string().min(1).max(100);
// Measured on a 16 GiB PC: replica forms used ~29 MiB private memory;
// real boards varied from ~70 to ~200 MiB. Leave room for working tabs,
// retained forms and popups; memory pressure reclaims idle prepared forms.
export const EMBEDDED_BROWSER_MAX_WORKING_TABS = 16;
export const EMBEDDED_BROWSER_MAX_TOTAL_TABS = 64;
export const DesktopBrowserPresentationSchema = z.enum([
  "minimized",
  "peek",
  "expanded",
]);

export const DesktopBrowserTabSchema = z.object({
  id: BrowserTabIdSchema,
  /** The waiting step still held on this tab, even when another tab is active. */
  handoffTaskId: z.number().int().positive().optional(),
  /** Label for a separate page verifying access alongside the person's original tab. */
  checkingSite: z.string().optional(),
  title: z.string().max(300),
  url: z.string().max(4096),
  loading: z.boolean(),
  canGoBack: z.boolean(),
  canGoForward: z.boolean(),
});

export const DesktopBrowserAttentionSchema = z.object({
  /** A task bound to this tab, including across sign-in redirects. */
  handoff: z
    .object({
      id: z.number().int().positive(),
      source: z.boolean(),
      /** Present on the original tab while this site is being re-read. */
      checkingSourceId: z.number().int().positive().optional(),
      /** A shared task can open a different form on each tab. */
      applicationId: z.number().int().positive().optional(),
    })
    .optional(),
  kind: z.enum(["sign_in", "challenge", "permission", "error", "user_action"]),
  /** The native view has no usable page to display. */
  pageUnavailable: z.literal(true).optional(),
  title: z.string(),
  detail: z.string(),
});

/** Only display state crosses preload. Cookies, page content and CDP stay in main. */
export const DesktopBrowserStateSchema = z.object({
  revision: z.number().int().nonnegative(),
  passwordPrompt: BrowserPasswordPromptSchema.nullable().optional(),
  /** Completed sign-in check, after the site and its listing reads succeeded. */
  sourceAccessNotice: z.object({ id: z.string().min(1), site: z.string() }).nullable().optional(),
  unboundSendNotice: z
    .object({ id: z.string().min(1).max(100), tabId: BrowserTabIdSchema })
    .nullable()
    .optional(),
  /** The person's own Send on a prepared form went through, and its tab closed. */
  sentNotice: z
    .object({
      id: z.string().min(1).max(100),
      applicationId: z.number().int().positive(),
      jobId: z.number().int().positive(),
      company: z.string().max(200),
      title: z.string().max(300),
    })
    .nullable()
    .optional(),
  phase: z.enum([
    "closed",
    "ready",
    "working",
    "pausing",
    "paused",
    "needs_you",
    "closing",
  ]),
  presentation: DesktopBrowserPresentationSchema,
  tabs: z.array(DesktopBrowserTabSchema).max(EMBEDDED_BROWSER_MAX_TOTAL_TABS),
  activeTabId: BrowserTabIdSchema.nullable(),
  activity: z.string().max(200).nullable(),
  attention: DesktopBrowserAttentionSchema.nullable(),
  automationPaused: z.boolean(),
});
export type DesktopBrowserState = z.infer<typeof DesktopBrowserStateSchema>;
export type DesktopBrowserTab = z.infer<typeof DesktopBrowserTabSchema>;
export type DesktopBrowserAttention = z.infer<
  typeof DesktopBrowserAttentionSchema
>;

const NavigationUrlSchema = z.string().trim().min(1).max(4096);
export const DesktopBrowserCommandSchema = z.discriminatedUnion("type", [
  z
    .object({ type: z.literal("open"), url: NavigationUrlSchema.optional() })
    .strict(),
  z.object({ type: z.literal("minimize") }).strict(),
  z.object({ type: z.literal("close") }).strict(),
  z.object({ type: z.literal("expand"), expanded: z.boolean() }).strict(),
  z.object({ type: z.literal("navigate"), url: NavigationUrlSchema }).strict(),
  z.object({ type: z.literal("back") }).strict(),
  z.object({ type: z.literal("forward") }).strict(),
  z.object({ type: z.literal("reload") }).strict(),
  z.object({ type: z.literal("retry_verification") }).strict(),
  z.object({ type: z.literal("open_in_browser") }).strict(),
  z.object({ type: z.literal("stop") }).strict(),
  z.object({ type: z.literal("take_control") }).strict(),
  z
    .object({
      type: z.literal("resume"),
      preserveHeldTabs: z.literal(true).optional(),
    })
    .strict(),
  z.object({ type: z.literal("new_tab") }).strict(),
  z.object({ type: z.literal("close_finished_tabs") }).strict(),
  z
    .object({ type: z.literal("select_tab"), tabId: BrowserTabIdSchema })
    .strict(),
  z
    .object({ type: z.literal("close_tab"), tabId: BrowserTabIdSchema })
    .strict(),
]);
export type DesktopBrowserCommand = z.infer<typeof DesktopBrowserCommandSchema>;

export const DesktopBrowserViewportSchema = z
  .object({
    x: z.number().finite().min(0).max(16000),
    y: z.number().finite().min(0).max(16000),
    width: z.number().finite().min(0).max(16000),
    height: z.number().finite().min(0).max(16000),
    visible: z.boolean(),
  })
  .strict();
export type DesktopBrowserViewport = z.infer<
  typeof DesktopBrowserViewportSchema
>;

const ImportCount = z.number().int().nonnegative();

/**
 * Every cookie the browser profile held, by what happened to it: the ones
 * not copied each count under their own reason, so an expired cookie (no
 * loss) is never lumped with one that may have been a live sign-in.
 */
export const DesktopBrowserImportCountsSchema = z
  .object({
    found: ImportCount,
    /** Past their expiry in the other browser: nothing is lost. */
    expired: ImportCount,
    /** Limited to a separate context, like an embedded site or Firefox container. */
    partitioned: ImportCount,
    /** A site address or path Nestor's browser cannot use. */
    invalid: ImportCount,
    /** Locked to the other browser by its app-bound encryption. */
    lockedToBrowser: ImportCount,
    unsupportedEncryption: ImportCount,
    couldNotDecrypt: ImportCount,
    /** Left in the source browser to avoid replacing Nestor's Google sign-in. */
    googleCookies: ImportCount,
    /** Left in the source browser because Nestor already has live cookies for that site. */
    existingSessions: ImportCount.default(0),
    /** Read correctly but refused when written to Nestor's browser. */
    refused: ImportCount,
  })
  .strict();
export type DesktopBrowserImportCounts = z.infer<
  typeof DesktopBrowserImportCountsSchema
>;

export const DesktopBrowserImportResultSchema = z.object({
  status: z.enum(["imported", "cancelled", "unsupported", "failed"]),
  cookieCount: z.number().int().nonnegative(),
  siteCount: z.number().int().nonnegative(),
  message: z.string(),
  googleSignInNotice: z.string().optional(),
  counts: DesktopBrowserImportCountsSchema.optional(),
});
export type DesktopBrowserImportResult = z.infer<
  typeof DesktopBrowserImportResultSchema
>;

export const DesktopBrowserImportBrowserSchema = z.enum([
  "chrome",
  "chromium",
  "brave",
  "edge",
  "arc",
  "firefox",
]);
export type DesktopBrowserImportBrowser = z.infer<
  typeof DesktopBrowserImportBrowserSchema
>;

/** One browser profile found on this device. Paths and cookies stay in main. */
export const DesktopBrowserImportSourceSchema = z.object({
  id: z.string().min(1).max(200),
  browser: DesktopBrowserImportBrowserSchema,
  browserLabel: z.string().max(60),
  profileLabel: z.string().max(120),
  supported: z.boolean(),
  note: z.string().max(300).nullable(),
  /** Password capability is separate from sign-ins (which use cookies). */
  passwordImport: z.object({
    supported: z.boolean(),
    note: z.string().max(300).nullable(),
  }),
});
export type DesktopBrowserImportSource = z.infer<
  typeof DesktopBrowserImportSourceSchema
>;

export const DesktopBrowserImportSourcesSchema = z.object({
  sources: z.array(DesktopBrowserImportSourceSchema).max(60),
  note: z.string().max(300).nullable(),
});
export type DesktopBrowserImportSources = z.infer<
  typeof DesktopBrowserImportSourcesSchema
>;

export const DesktopBrowserImportInputSchema = z
  .object({ sourceId: z.string().min(1).max(200) })
  .strict();
export type DesktopBrowserImportInput = z.infer<
  typeof DesktopBrowserImportInputSchema
>;

/**
 * The browser profiles the Assistant may name. A source id encodes a local
 * path, so the Assistant chooses by browser and profile name instead.
 */
export const BrowserSignInSourcesSchema = z.object({
  sources: z
    .array(
      DesktopBrowserImportSourceSchema.omit({ id: true, passwordImport: true }),
    )
    .max(60),
  note: z.string().max(300).nullable(),
});
export type BrowserSignInSources = z.infer<typeof BrowserSignInSourcesSchema>;

export const ImportBrowserSignInsInputSchema = z
  .object({
    browser: DesktopBrowserImportBrowserSchema,
    /** Needed only when that browser has more than one profile. */
    profileLabel: z.string().trim().min(1).max(120).optional(),
  })
  .strict();
export type ImportBrowserSignInsInput = z.infer<
  typeof ImportBrowserSignInsInputSchema
>;

/**
 * A still of the active page, used while app chrome (a menu, a picker) has to
 * sit above the native page view, which always paints over the app's own
 * document. Null when there is no page to show.
 */
export const DesktopBrowserSnapshotSchema = z
  .object({ dataUrl: z.string().startsWith("data:image/").nullable() })
  .strict();
export type DesktopBrowserSnapshot = z.infer<
  typeof DesktopBrowserSnapshotSchema
>;

export const AddBrowserJobInputSchema = z
  .object({ tabId: BrowserTabIdSchema })
  .strict();
export type AddBrowserJobInput = z.infer<typeof AddBrowserJobInputSchema>;
export const AddBrowserJobResultSchema = z
  .object({
    jobId: z.string().min(1),
    title: z.string(),
    company: z.string(),
    planName: z.string().nullable(),
    warning: z.string().min(1).optional(),
  })
  .strict();
export type AddBrowserJobResult = z.infer<typeof AddBrowserJobResultSchema>;

import type { BrowserCompanionBridge } from "./external-browser";

export interface DesktopBrowserBridge {
  passwords: BrowserPasswordsBridge;
  /** Job sites' own icons, from the local cache the browser fills. */
  siteIcons: SiteIconsBridge;
  /** Optional external browser companion extension bridge (Nestor Companion). */
  companion?: BrowserCompanionBridge;
  addCurrentJob(input: AddBrowserJobInput): Promise<AddBrowserJobResult>;
  getState(): Promise<DesktopBrowserState>;
  command(command: DesktopBrowserCommand): Promise<DesktopBrowserState>;
  setViewport(viewport: DesktopBrowserViewport): Promise<void>;
  captureActivePage(): Promise<DesktopBrowserSnapshot>;
  listImportSources(): Promise<DesktopBrowserImportSources>;
  importFromBrowser(
    input: DesktopBrowserImportInput,
  ): Promise<DesktopBrowserImportResult>;
  onStateChanged(listener: (state: DesktopBrowserState) => void): () => void;
  onFocusAddress(listener: () => void): () => void;
}

export {
  resolveBrowserAddress,
  type DesktopBrowserAddressResolution,
} from "./plain-values";
