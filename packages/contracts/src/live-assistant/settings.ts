import { z } from "zod";
import { IsoDateTimeSchema } from "../base";
import {
  AiApiModeSchema,
  AiProviderPresetIdSchema,
  AiReasoningEffortSchema,
  getAiProviderPreset,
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
});

export const LiveModelTaskSchema = z.enum([
  "chat",
  "technical",
  "vision",
  "compaction",
  "summary",
]);
export type LiveModelTask = z.infer<typeof LiveModelTaskSchema>;

export const LiveModelSettingsSchema = z.object({
  providerId: AiProviderPresetIdSchema.default("opencode_go"),
  model: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .default(getAiProviderPreset("opencode_go").defaultModel),
  reasoningEffort: AiReasoningEffortSchema.default("low"),
  apiMode: AiApiModeSchema.nullable().default(null),
  baseUrl: z.string().trim().url().nullable().default(null),
});
export type LiveModelSettings = z.infer<typeof LiveModelSettingsSchema>;

/** A model the person can switch answers to, from the models.dev catalog or their custom endpoint. */
export interface LiveModelChoice {
  readonly providerId: LiveModelSettings["providerId"];
  readonly provider: string;
  readonly model: string;
  readonly label: string;
  /** Who makes it (Claude, OpenAI, Gemini…), for grouping; "Other" when unknown. */
  readonly maker: string;
  readonly family: string | null;
  /** YYYY-MM-DD, when the catalog knows it. */
  readonly released: string | null;
  /** Deprecated: the provider no longer serves it; shown only when it is the saved choice. */
  readonly status: "beta" | "deprecated" | null;
  /** Input tokens it accepts. */
  readonly contextWindowTokens: number;
  /** Thinks before answering, so a reasoning effort applies. Unknown models count as yes. */
  readonly reasoning: boolean;
}

/** One AI provider in the Providers list: whether a key is saved for it. */
export interface LiveProviderStatus {
  readonly providerId: LiveModelSettings["providerId"];
  readonly label: string;
  /** A key is saved in the app or set in the environment. */
  readonly connected: boolean;
  /** The key's first and last characters, never the key. */
  readonly maskedKey: string | null;
  /** Set by an environment variable, so it cannot be removed here. */
  readonly fromEnvironment: boolean;
  /** Models the catalog lists for it. */
  readonly models: number;
}

export const LiveConnectProviderSchema = z.object({
  providerId: z.string().min(1).max(64),
  apiKey: z.string().trim().min(1).max(4096),
});
export type LiveConnectProvider = z.infer<typeof LiveConnectProviderSchema>;

const override = LiveModelSettingsSchema.nullable().default(null);
const AnswerSettingsSchema = LiveModelSettingsSchema.extend({
  technical: override,
  vision: override,
  compaction: override,
  summary: override,
  instructions: z.string().max(4_000).default(""),
});

export const LiveWindowChoiceSchema = z.object({
  id: z.string().min(1),
  include: z.boolean(),
});
export type LiveWindowChoice = z.infer<typeof LiveWindowChoiceSchema>;
export const LIVE_DEFAULT_PAUSE_MS = 500;
/** The pause is measured in captured audio, independently of transcription speed. */
const QuestionSettingsSchema = z.object({
  /** suggest: offer it to send, edit or dismiss; automatic: answer at once; manual: neither. */
  mode: z.enum(["suggest", "automatic", "manual"]).default("suggest"),
  joinFollowUps: z.boolean().default(true),
  smart: z.boolean().default(false),
  visuals: z.enum(["manual", "suggest", "automatic"]).default("manual"),
  followShare: z.boolean().default(false),
  checkViews: z.boolean().default(false),
  participants: z.boolean().default(false),
  meetingChat: z.boolean().default(false),
  cropPresentation: z.boolean().default(false),
  discoverMeetings: z.boolean().default(false),
  captionNames: z.boolean().default(false),
  visualSpeaker: z.boolean().default(false),
  speakerNames: z.boolean().default(false),
  recoverOverlap: z.boolean().default(false),
  waitForPauseMs: z
    .number()
    .int()
    .min(200)
    .max(30_000)
    .default(LIVE_DEFAULT_PAUSE_MS),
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
  dimOpacity: z.number().int().min(20).max(100).default(42),
  autoDim: z.boolean().default(false),
  groupPins: z.boolean().default(true),
  keepPinsAfterCall: z.boolean().default(false),
  showOnStart: z.boolean().default(true),
  alwaysOnTop: z.boolean().default(true),
  /** Best effort only. Some screen recorders ignore content protection. */
  hideFromScreenShare: z.boolean().default(true),
  bounds: BoundsSchema.nullable().default(null),
});

const SpeechContextSchema = z.object({
  interviews: z.boolean().default(false),
  general: z.boolean().default(true),
});

const InterviewToolsSchema = z.object({
  vocabulary: z
    .string()
    .max(4000)
    .refine((text) =>
      text
        .split(/\r?\n/)
        .every(
          (row) =>
            !row.trim() ||
            (row.split("=").length === 2 &&
              row.split("=").every((s) => !!s.trim() && s.length <= 100)),
        ),
    )
    .default(""),
  stories: z
    .array(
      z.object({
        id: z.string().uuid(),
        title: z.string().trim().min(1).max(80),
        body: z.string().trim().min(1).max(2000),
      }),
    )
    .max(50)
    .default([]),
  closingQuestions: z.boolean().default(true),
  trackParts: z.boolean().default(true),
  /** System notifications an hour and 15 minutes before a scheduled round. */
  reminders: z.boolean().default(true),
});

export const LiveAssistantSettingsSchema = z.object({
  /** The one-time disclosure: audio transcribed here, text sent to the AI provider. */
  acknowledgedAt: IsoDateTimeSchema.nullable().default(null),
  autoSummary: z.boolean().default(false),
  autoCompact: z.boolean().default(true),
  interviewTools: InterviewToolsSchema.default({}),
  speechContext: SpeechContextSchema.default({}),
  autoBrief: z.boolean().default(false),
  autoCompany: z.boolean().default(false),
  autoRoles: z.boolean().default(false),
  autoCompare: z.boolean().default(false),
  capture: CaptureSettingsSchema.default({}),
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
    autoCompact: z.boolean(),
    interviewTools: InterviewToolsSchema.partial(),
    speechContext: SpeechContextSchema.partial(),
    autoBrief: z.boolean(),
    autoCompany: z.boolean(),
    autoRoles: z.boolean(),
    autoCompare: z.boolean(),
    capture: CaptureSettingsSchema.partial(),
    answer: AnswerSettingsSchema.partial(),
    questions: QuestionSettingsSchema.partial(),
    hotkeys: HotkeySettingsSchema.partial(),
    popup: PopupSettingsSchema.partial(),
  })
  .partial();
export type LiveAssistantSettingsPatch = z.input<
  typeof LiveAssistantSettingsPatchSchema
>;
