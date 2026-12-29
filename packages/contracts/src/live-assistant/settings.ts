import { z } from "zod";
import { IsoDateTimeSchema } from "../base";
import {
  AiApiModeSchema,
  AiProviderPresetIdSchema,
  AiReasoningEffortSchema,
  getAiProviderPreset,
} from "../ai-settings";
import {
  LiveDeveloperSettingsSchema,
  type LiveDeveloperModel,
  type LiveDeveloperTool,
} from "./developer";
import { LiveHotkeySettingsSchema } from "./hotkeys";
import { LiveKeepPicturesSchema } from "./pictures";

export { LiveHotkeyActionSchema, type LiveHotkeyAction } from "./hotkeys";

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
  /** Development only: the tool it answers through instead of a provider. */
  readonly tool?: LiveDeveloperTool;
  /** Development only: the efforts that tool accepts. */
  readonly efforts?: LiveDeveloperModel["efforts"];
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
  /** The company refused this key when it was last asked with it. */
  readonly refused: boolean;
}

export const LiveConnectProviderSchema = z.object({
  providerId: z.string().min(1).max(64),
  /** Left out to use the key that is already saved. */
  apiKey: z.string().trim().min(1).max(4096).optional(),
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

export const LiveQuestionInputSchema = z.enum(["transcript", "audio", "both"]);
export type LiveQuestionInput = z.infer<typeof LiveQuestionInputSchema>;

const QuestionSettingsSchema = z.object({
  /** Preference only. Sending call sound requires a new choice for each call. */
  input: LiveQuestionInputSchema.default("transcript"),
  /** Allow attaching the last minute even when answers use only text. */
  keepRecentAudio: z.boolean().default(false),
  /** One choice for spoken and on-screen questions. suggest: offer it to send, edit or dismiss; automatic: answer at once; manual: only when asked. */
  mode: z.enum(["suggest", "automatic", "manual"]).default("suggest"),
  /** A picture of the connected meeting goes with questions about the screen. */
  screenQuestions: z.boolean().default(true),
  meetingChat: z.boolean().default(false),
  cropPresentation: z.boolean().default(false),
  speakerNames: z.boolean().default(false),
});

/**
 * Settings saved when on-screen questions had a mode of their own. Nobody
 * starts sending more than they chose: pictures go only where they were as
 * automatic as the one mode would now make them.
 */
function oneAnswerMode(saved: unknown): unknown {
  if (!saved || typeof saved !== "object" || "screenQuestions" in saved)
    return saved;
  if (!("visuals" in saved)) return saved;
  const spoken = "mode" in saved ? saved.mode : "suggest";
  return {
    ...saved,
    screenQuestions:
      saved.visuals === "automatic" ||
      (saved.visuals === "suggest" && spoken !== "automatic"),
  };
}

/** The person decides how much they see. This only keeps the popup findable. */
export const LIVE_MIN_OPACITY = 10;
/** Of the words people read in the popup, in percent. Its buttons keep their size. */
export const LIVE_TEXT_SIZE = { min: 80, max: 160, step: 10 } as const;
const PopupSettingsSchema = z.object({
  /** Always applies, also to the window in use. */
  opacity: z.number().int().min(LIVE_MIN_OPACITY).max(100).default(85),
  textSize: z
    .number()
    .int()
    .min(LIVE_TEXT_SIZE.min)
    .max(LIVE_TEXT_SIZE.max)
    .default(100),
  showOnStart: z.boolean().default(true),
  /** Best effort only. Some screen recorders ignore content protection. */
  hideFromScreenShare: z.boolean().default(true),
  /** Clicks, the mouse and focus go through every Nestor window. Kept for the next call. */
  stealth: z.boolean().default(false),
  bounds: BoundsSchema.nullable().default(null),
  /** The bar with the call's shortcuts is on screen. Kept for the next call. */
  shortcutBar: z.boolean().default(false),
  /** Where the person dragged it. Null: beside the popup. */
  shortcutBarBounds: BoundsSchema.nullable().default(null),
});

/**
 * What someone chose before one switch covered every call and unclear questions
 * were always checked. It holds until they answered the question about that.
 */
const EarlierSpeechSchema = z.object({
  interviews: z.boolean(),
  general: z.boolean(),
  checkUnclear: z.boolean(),
});
export type LiveEarlierSpeech = z.infer<typeof EarlierSpeechSchema>;

/** "My examples". */
export const LIVE_EXAMPLE_LIMITS = { title: 80, body: 2000, entries: 50 };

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
        title: z.string().trim().min(1).max(LIVE_EXAMPLE_LIMITS.title),
        body: z.string().trim().min(1).max(LIVE_EXAMPLE_LIMITS.body),
      }),
    )
    .max(LIVE_EXAMPLE_LIMITS.entries)
    .default([]),
  closingQuestions: z.boolean().default(true),
  /** System notifications an hour and 15 minutes before a scheduled round. */
  reminders: z.boolean().default(true),
});

/** Which calls get a summary, and interviews a review of the answers, by themselves. */
const LiveAfterCallSchema = z.enum(["interviews", "every", "off"]);

export const LiveAssistantSettingsSchema = z.object({
  /** The one-time disclosure: audio transcribed here, text sent to the AI provider. */
  acknowledgedAt: IsoDateTimeSchema.nullable().default(null),
  /** When this computer was first asked for the call's sound or a picture of it. A Mac doesn't tell "refused" from "never asked". */
  soundAskedAt: IsoDateTimeSchema.nullable().default(null),
  afterCall: LiveAfterCallSchema.default("interviews"),
  keepPictures: LiveKeepPicturesSchema.default("week"),
  developer: LiveDeveloperSettingsSchema.default({}),
  interviewTools: InterviewToolsSchema.default({}),
  /** Live answers can also use what the person says themselves. */
  ownSpeech: z.union([z.boolean(), EarlierSpeechSchema]).default(true),
  autoRoles: z.boolean().default(false),
  autoCompare: z.boolean().default(false),
  capture: CaptureSettingsSchema.default({}),
  answer: AnswerSettingsSchema.default({}),
  questions: z.preprocess(oneAnswerMode, QuestionSettingsSchema).default({}),
  hotkeys: LiveHotkeySettingsSchema.default({}),
  popup: PopupSettingsSchema.default({}),
});
export type LiveAssistantSettings = z.infer<typeof LiveAssistantSettingsSchema>;

/** A change to some sections; each given section is merged field by field. */
export const LiveAssistantSettingsPatchSchema = z
  .object({
    acknowledgedAt: IsoDateTimeSchema.nullable(),
    soundAskedAt: IsoDateTimeSchema.nullable(),
    afterCall: LiveAfterCallSchema,
    keepPictures: LiveKeepPicturesSchema,
    developer: LiveDeveloperSettingsSchema.partial(),
    interviewTools: InterviewToolsSchema.partial(),
    ownSpeech: z.boolean(),
    autoRoles: z.boolean(),
    autoCompare: z.boolean(),
    capture: CaptureSettingsSchema.partial(),
    answer: AnswerSettingsSchema.partial(),
    questions: QuestionSettingsSchema.partial(),
    hotkeys: LiveHotkeySettingsSchema.partial(),
    popup: PopupSettingsSchema.partial(),
  })
  .partial();
export type LiveAssistantSettingsPatch = z.input<
  typeof LiveAssistantSettingsPatchSchema
>;
