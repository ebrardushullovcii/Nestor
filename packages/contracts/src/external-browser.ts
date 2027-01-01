import { z } from "zod";

export const NESTOR_COMPANION_DEFAULT_PORT = 19978;
export const NESTOR_COMPANION_PORT_RANGE = [
  19978, 19980, 19981, 19982, 19983, 19984, 19985, 19986, 19987,
] as const;
/**
 * For a Nestor with a data folder of its own, such as a test run. The browser
 * extension never looks here, so it can't meet a Nestor it isn't paired with.
 */
export const NESTOR_COMPANION_ISOLATED_PORT_RANGE = [
  29970, 29971, 29972, 29973, 29974, 29975, 29976, 29977,
] as const;
export const NESTOR_COMPANION_PAIRING_CONTEXT = "nestor-browser-pairing-v1";
export const NESTOR_COMPANION_PROTOCOL_VERSION = 1;
export const NESTOR_COMPANION_REQUIRED_CAPABILITIES = [
  "personSend.watch",
] as const;

export const CompanionBuildInfoSchema = z.object({
  buildId: z.string().min(1).max(64),
  extensionVersion: z.string().min(1).max(40),
  capabilities: z.array(z.string().min(1).max(80)),
});
export type CompanionBuildInfo = z.infer<typeof CompanionBuildInfoSchema>;

export const ExternalBrowserFamilySchema = z.enum([
  "chrome",
  "edge",
  "brave",
  "helium",
  "arc",
  "vivaldi",
  "chromium",
]);
export type ExternalBrowserFamily = z.infer<typeof ExternalBrowserFamilySchema>;

export const ExternalBrowserModeSchema = z.enum([
  "built_in_only",
  "auto_switch_on_issue",
  "always_external",
]);
export type ExternalBrowserMode = z.infer<typeof ExternalBrowserModeSchema>;

export const ExternalBrowserPreferenceSchema = z.object({
  mode: ExternalBrowserModeSchema.default("built_in_only"),
  pinnedBrowserId: z.string().min(1).max(200).nullable().default(null),
  preferredFamily: ExternalBrowserFamilySchema.nullable().default(null),
  preferredProfileDirectory: z.string().min(1).max(200).nullable().default(null),
  preferredProfileLabel: z.string().min(1).max(200).nullable().default(null),
});
export type ExternalBrowserPreference = z.infer<
  typeof ExternalBrowserPreferenceSchema
>;

export const ExternalBrowserPreferencePatchSchema = z
  .object({
    mode: ExternalBrowserModeSchema.optional(),
    pinnedBrowserId: z.string().min(1).max(200).nullable().optional(),
    preferredFamily: ExternalBrowserFamilySchema.nullable().optional(),
    preferredProfileDirectory: z
      .string()
      .min(1)
      .max(200)
      .nullable()
      .optional(),
    preferredProfileLabel: z.string().min(1).max(200).nullable().optional(),
  })
  .strict();
export type ExternalBrowserPreferencePatch = z.infer<
  typeof ExternalBrowserPreferencePatchSchema
>;

export const DEFAULT_EXTERNAL_BROWSER_PREFERENCE: ExternalBrowserPreference = {
  mode: "built_in_only",
  pinnedBrowserId: null,
  preferredFamily: null,
  preferredProfileDirectory: null,
  preferredProfileLabel: null,
};

export function externalBrowserPreferenceOf(
  settings?: {
    externalBrowser?: Partial<ExternalBrowserPreference> | null | undefined;
  } | null,
): ExternalBrowserPreference {
  const raw = settings?.externalBrowser;
  if (!raw) return { ...DEFAULT_EXTERNAL_BROWSER_PREFERENCE };
  const parsed = ExternalBrowserPreferenceSchema.safeParse(raw);
  return parsed.success
    ? parsed.data
    : { ...DEFAULT_EXTERNAL_BROWSER_PREFERENCE };
}

export const DetectedExternalBrowserProfileSchema = z.object({
  key: z.string().min(1).max(260),
  family: ExternalBrowserFamilySchema,
  browserLabel: z.string().min(1).max(80),
  profileDirectory: z.string().min(1).max(160),
  profileLabel: z.string().min(1).max(160),
  isDefaultSystemBrowser: z.boolean(),
  launchSupported: z.boolean(),
});
export type DetectedExternalBrowserProfile = z.infer<
  typeof DetectedExternalBrowserProfileSchema
>;

export const CompanionPairedBrowserSchema = z.object({
  id: z.string().min(1).max(200),
  name: z.string().min(1).max(160),
  browserFamily: ExternalBrowserFamilySchema.nullable(),
  profileDirectory: z.string().min(1).max(160).nullable(),
  profileLabel: z.string().min(1).max(160).nullable(),
  connected: z.boolean(),
  extensionVersion: z.string().max(40).nullable(),
  extensionBuildId: z.string().max(64).nullable().optional(),
  capabilities: z.array(z.string().max(80)).optional(),
  protocolCompatible: z.boolean(),
  updateRequired: z.boolean().optional(),
  updateReason: z.string().max(300).nullable().optional(),
  pairedAt: z.string(),
  lastSeenAt: z.string().nullable(),
  activeTabCount: z.number().int().nonnegative(),
});
export type CompanionPairedBrowser = z.infer<
  typeof CompanionPairedBrowserSchema
>;

export const CompanionPairingSessionSchema = z.object({
  code: z.string().min(4).max(32),
  expiresAt: z.string(),
  targetProfileKey: z.string().min(1).max(260).nullable(),
  targetProfileLabel: z.string().min(1).max(200).nullable(),
});
export type CompanionPairingSession = z.infer<
  typeof CompanionPairingSessionSchema
>;

export const CompanionStatusSchema = z.object({
  relayRunning: z.boolean(),
  relayPort: z.number().int().positive().nullable(),
  extensionAvailable: z.boolean(),
  expectedExtensionBuildId: z.string().max(64).nullable().optional(),
  pairing: CompanionPairingSessionSchema.nullable(),
  pairedBrowsers: z.array(CompanionPairedBrowserSchema),
  detectedProfiles: z.array(DetectedExternalBrowserProfileSchema),
  pinnedBrowserId: z.string().min(1).max(200).nullable(),
  pinnedBrowserOnline: z.boolean(),
});
export type CompanionStatus = z.infer<typeof CompanionStatusSchema>;

export const CompanionStartPairInputSchema = z
  .object({
    profileKey: z.string().min(1).max(260).nullable().optional(),
  })
  .strict();
export type CompanionStartPairInput = z.infer<
  typeof CompanionStartPairInputSchema
>;

export const CompanionLaunchProfileInputSchema = z
  .object({
    profileKey: z.string().min(1).max(260).nullable().optional(),
    browserId: z.string().min(1).max(200).nullable().optional(),
    openExtensionsPage: z.boolean().optional(),
  })
  .strict();
export type CompanionLaunchProfileInput = z.infer<
  typeof CompanionLaunchProfileInputSchema
>;

export const CompanionPinBrowserInputSchema = z
  .object({
    browserId: z.string().min(1).max(200).nullable(),
  })
  .strict();
export type CompanionPinBrowserInput = z.infer<
  typeof CompanionPinBrowserInputSchema
>;

export const CompanionUnpairBrowserInputSchema = z
  .object({
    browserId: z.string().min(1).max(200),
  })
  .strict();
export type CompanionUnpairBrowserInput = z.infer<
  typeof CompanionUnpairBrowserInputSchema
>;

export const CompanionTestConnectionInputSchema = z
  .object({
    browserId: z.string().min(1).max(200).nullable().optional(),
  })
  .strict();
export type CompanionTestConnectionInput = z.infer<
  typeof CompanionTestConnectionInputSchema
>;

export const CompanionTestConnectionResultSchema = z.object({
  ok: z.boolean(),
  detail: z.string(),
  latencyMs: z.number().nonnegative().nullable(),
});
export type CompanionTestConnectionResult = z.infer<
  typeof CompanionTestConnectionResultSchema
>;

export const CompanionLaunchResultSchema = z.object({
  launched: z.boolean(),
  detail: z.string(),
  /** An address only the person can open there; it is on the clipboard. */
  copiedAddress: z.string().optional(),
});
export type CompanionLaunchResult = z.infer<typeof CompanionLaunchResultSchema>;

export interface BrowserCompanionBridge {
  getStatus(): Promise<CompanionStatus>;
  startPairing(input?: CompanionStartPairInput): Promise<CompanionStatus>;
  cancelPairing(): Promise<CompanionStatus>;
  launchProfile(
    input: CompanionLaunchProfileInput,
  ): Promise<CompanionLaunchResult>;
  pinBrowser(input: CompanionPinBrowserInput): Promise<CompanionStatus>;
  unpairBrowser(input: CompanionUnpairBrowserInput): Promise<CompanionStatus>;
  testConnection(
    input?: CompanionTestConnectionInput,
  ): Promise<CompanionTestConnectionResult>;
  revealExtensionFolder(): Promise<CompanionLaunchResult>;
  onStatusChanged(listener: (status: CompanionStatus) => void): () => void;
}
