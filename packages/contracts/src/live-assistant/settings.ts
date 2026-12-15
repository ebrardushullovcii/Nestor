import { z } from "zod";
import { IsoDateTimeSchema } from "../base";
import {
  AiApiModeSchema,
  AiProviderPresetIdSchema,
  AiReasoningEffortSchema,
} from "../ai-settings";

/** What a hotkey (or a popup button) can do during a session. */
export const LiveHotkeyActionSchema = z.enum([
  "answer_now",
  "screenshot_and_answer",
  "toggle_pause",
  "toggle_popup",
  "toggle_layer",
  "send_suggestion",
  "dismiss_suggestion",
]);
export type LiveHotkeyAction = z.infer<typeof LiveHotkeyActionSchema>;

/** An Electron accelerator such as `Alt+Shift+A`, or null for no hotkey. */
const AcceleratorSchema = z.string().trim().min(1).max(64).nullable();

/** Any local CLI; `{audio}`, `{output}`, `{language}` and `{source}` are filled per chunk. */
const CommandEngineSchema = z.object({
  kind: z.literal("command"),
  command: z.string().trim().max(1_000).default(""),
  timeoutMs: z.number().int().min(1_000).max(120_000).default(15_000),
});

const BoundsSchema = z.object({
  x: z.number().int(),
  y: z.number().int(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
});

export const LiveAudioApplicationSchema = z.object({
  id: z
    .string()
    .min(1)
    .max(255)
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9.-]*$/),
  label: z.string().min(1).max(255),
});
export type LiveAudioApplication = z.infer<typeof LiveAudioApplicationSchema>;

const CaptureSettingsSchema = z.object({
  microphoneId: z.string().min(1).max(512).nullable().default(null),
  application: LiveAudioApplicationSchema.nullable().default(null),
  microphone: z.boolean().default(true),
  systemAudio: z.boolean().default(true),
  chunkSeconds: z.number().int().min(2).max(15).default(4),
  language: z.string().trim().min(2).max(16).default("en"),
});

const TranscriptionSettingsSchema = z.object({
  streaming: z.boolean().default(false),
  engine: z
    .discriminatedUnion("kind", [CommandEngineSchema])
    .default({ kind: "command" }),
});

export const LiveModelTaskSchema = z.enum([
  "chat",
  "technical",
  "vision",
  "summary",
]);
export type LiveModelTask = z.infer<typeof LiveModelTaskSchema>;

export const LiveModelSettingsSchema = z.object({
  providerId: AiProviderPresetIdSchema.default("opencode_go"),
  model: z.string().trim().min(1).max(200).default("muse-ember-1.1-free"),
  reasoningEffort: AiReasoningEffortSchema.default("low"),
  apiMode: AiApiModeSchema.nullable().default(null),
  baseUrl: z.string().trim().url().nullable().default(null),
});
export type LiveModelSettings = z.infer<typeof LiveModelSettingsSchema>;

const override = LiveModelSettingsSchema.nullable().default(null);
const AnswerSettingsSchema = LiveModelSettingsSchema.extend({
  technical: override,
  vision: override,
  summary: override,
  instructions: z.string().max(4_000).default(""),
});

/** The pause is measured in captured audio, independently of transcription speed. */
const QuestionSettingsSchema = z.object({
  /** suggest: offer it to send, edit or dismiss; automatic: answer at once; manual: neither. */
  mode: z.enum(["suggest", "automatic", "manual"]).default("suggest"),
  waitForPauseMs: z.number().int().min(200).max(30_000).default(850),
  maxSuggestions: z.number().int().min(1).max(10).default(3),
});

const HotkeySettingsSchema = z.object({
  answer_now: AcceleratorSchema.default("Alt+Shift+A"),
  screenshot_and_answer: AcceleratorSchema.default("Alt+Shift+S"),
  toggle_pause: AcceleratorSchema.default("Alt+Shift+P"),
  toggle_popup: AcceleratorSchema.default("Alt+Shift+H"),
  toggle_layer: AcceleratorSchema.default("Alt+Shift+V"),
  send_suggestion: AcceleratorSchema.default("Alt+Shift+Enter"),
  dismiss_suggestion: AcceleratorSchema.default("Alt+Shift+D"),
});

const PopupSettingsSchema = z.object({
  groupPins: z.boolean().default(true),
  keepPinsAfterCall: z.boolean().default(false),
  showOnStart: z.boolean().default(true),
  alwaysOnTop: z.boolean().default(true),
  /** Best effort only. Some screen recorders ignore content protection. */
  hideFromScreenShare: z.boolean().default(true),
  bounds: BoundsSchema.nullable().default(null),
});

export const LiveAssistantSettingsSchema = z.object({
  /** The one-time disclosure: audio transcribed here, text sent to the AI provider. */
  acknowledgedAt: IsoDateTimeSchema.nullable().default(null),
  autoSummary: z.boolean().default(false),
  capture: CaptureSettingsSchema.default({}),
  transcription: TranscriptionSettingsSchema.default({}),
  answer: AnswerSettingsSchema.default({}),
  questions: QuestionSettingsSchema.default({}),
  hotkeys: HotkeySettingsSchema.default({}),
  popup: PopupSettingsSchema.default({}),
});
export type LiveAssistantSettings = z.infer<typeof LiveAssistantSettingsSchema>;

/** A change to some sections; each given section is merged field by field. */
export const LiveAssistantSettingsPatchSchema = z
  .object({
    acknowledgedAt: IsoDateTimeSchema.nullable(),
    autoSummary: z.boolean(),
    capture: CaptureSettingsSchema.partial(),
    transcription: TranscriptionSettingsSchema.partial(),
    answer: AnswerSettingsSchema.partial(),
    questions: QuestionSettingsSchema.partial(),
    hotkeys: HotkeySettingsSchema.partial(),
    popup: PopupSettingsSchema.partial(),
  })
  .partial();
export type LiveAssistantSettingsPatch = z.input<
  typeof LiveAssistantSettingsPatchSchema
>;
