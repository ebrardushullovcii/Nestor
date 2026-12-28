import { z } from "zod";
import type { LiveImageInput } from "./attachments";
import type { LiveDeveloperRoute } from "./developer";
import { LiveSpeakerSchema } from "./session";
import type {
  LiveAudioApplication,
  LiveConnectProvider,
  LiveHotkeyAction,
  LiveModelChoice,
  LiveModelTask,
  LiveProviderStatus,
} from "./settings";

export const LiveAudioTestSchema = z.object({
  speaker: LiveSpeakerSchema,
  bytes: z
    .instanceof(Uint8Array)
    .refine(
      (bytes) =>
        bytes.length > 0 && bytes.length <= 160044 && bytes.length % 2 === 0,
    ),
});
export type LiveAudioTest = z.infer<typeof LiveAudioTestSchema>;

export const LiveApplicationCaptureSchema = z.object({
  token: z.string().uuid(),
  sessionId: z.string().min(1).nullable(),
  applicationId: z.string().min(1).max(255),
});
export type LiveApplicationCapture = z.infer<
  typeof LiveApplicationCaptureSchema
>;
export type LiveApplicationPacket = { token: string } & (
  | { samples: Float32Array }
  | { active: true }
  | { error: string; denied?: boolean }
);

export interface LiveHotkeyConflict {
  readonly action: LiveHotkeyAction;
  readonly accelerator: string;
  /**
   * `system`: macOS keeps this shortcut for itself. `in_use`: another app
   * takes it first. `shared`: another app uses it too, but in a call Nestor's
   * key helper takes it first, so it still works; only said, never blocks.
   */
  readonly reason: "duplicate" | "invalid" | "in_use" | "system" | "shared";
  /** A shortcut nothing here is known to use. */
  readonly alternative?: string;
}

/**
 * A Mac's apps that read keys before others and may share Nestor's
 * shortcuts (macOS never says which). `nestorFirst`: in a call the key
 * helper still takes Nestor's first.
 */
export interface LiveKeyboardApps {
  readonly names: readonly string[];
  readonly nestorFirst: boolean;
}

/** What the shortcuts' last check found. */
export interface LiveHotkeyReport {
  readonly hotkeyConflicts: readonly LiveHotkeyConflict[];
  readonly keyboardApps?: LiveKeyboardApps;
}

/** The speech model's download, the same in every window. */
export type LiveSpeechDownload =
  | { readonly state: "idle" }
  | { readonly state: "running"; readonly percent: number }
  | { readonly state: "failed"; readonly message: string };

export interface LiveDiagnosticBridge {
  /** Downloads and verifies the local English speech model once. `speechDownload` in the state says how far it is. */
  installSpeechModel(): Promise<void>;
  /** Local preview of the front window. Never attaches, saves or sends it. */
  testScreenshot(): Promise<LiveImageInput>;
  testModel(
    task: LiveModelTask,
  ): Promise<{ latencyMs: number; firstTextMs: number | null }>;
  /** Models from every provider with a saved key, suggested ones first. A tool that answers instead adds its own, marked with `tool`. */
  listModels(): Promise<readonly LiveModelChoice[]>;
  /** Development only: switches the model of the tool that answers live. */
  chooseLocalModel(input: LiveDeveloperRoute): Promise<void>;
  /** Waits up to ten seconds for a shortcut: the action it reached, or null. */
  testHotkeys(): Promise<LiveHotkeyAction | null>;
  /** Looks for shortcut clashes again; the result arrives in the status. */
  checkHotkeys(): Promise<void>;
  cancelHotkeyTest(): Promise<void>;
  /** Every provider the app can call, and whether a key is saved for it. */
  listProviders(): Promise<readonly LiveProviderStatus[]>;
  /** Checks the key with the provider, then saves it encrypted; rejects a key the provider refuses. */
  connectProvider(
    input: LiveConnectProvider,
  ): Promise<readonly LiveProviderStatus[]>;
  disconnectProvider(
    providerId: string,
  ): Promise<readonly LiveProviderStatus[]>;
  /** Opens the provider's own API key page in the browser. */
  openProviderKeyPage(providerId: string): Promise<void>;
  cancelAudioTest(): Promise<void>;
  testAudio(input: LiveAudioTest): Promise<{ latencyMs: number; text: string }>;
  listAudioApplications(): Promise<
    (LiveAudioApplication & { suggestedFor?: string })[] | null
  >;
  captureApplication(
    input: LiveApplicationCapture,
    listener: (packet: LiveApplicationPacket) => void,
  ): () => void;
}
