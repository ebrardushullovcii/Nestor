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

/** Development only: the model and effort the local proxy override runs. */
export const LiveLocalModelSchema = LiveModelSettingsSchema.pick({
  model: true,
  reasoningEffort: true,
}).required();
export type LiveLocalModel = z.infer<typeof LiveLocalModelSchema>;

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

const QuestionSettingsSchema = z.object({
  /** One choice for spoken and on-screen questions. suggest: offer it to send, edit or dismiss; automatic: answer at once; manual: only when asked. */
  mode: z.enum(["suggest", "automatic", "manual"]).default("suggest"),
  /** A picture of the connected meeting goes with questions about the screen. */
  screenQuestions: z.boolean().default(true),
  /**
   * Sends speech that may or may not be a question to the Background model,
   * which decides. offer: off since before the update, and asked about once.
   */
  checkUnclear: z.enum(["on", "off", "offer"]).default("on"),
  meetingChat: z.boolean().default(false),
  cropPresentation: z.boolean().default(false),
  speakerNames: z.boolean().default(false),
});

/**
 * Settings saved when on-screen questions had a mode of their own. Nobody
 * starts sending more than they chose: speech is checked only where it was
 * already, and pictures go only where they were as automatic as the one mode
 * would now make them.
 */
function oneAnswerMode(saved: unknown): unknown {
  if (!saved || typeof saved !== "object" || "screenQuestions" in saved)
    return saved;
  if (!("visuals" in saved)) return saved;
  const spoken = "mode" in saved ? saved.mode : "suggest";
  return {
    ...saved,
    checkUnclear: "smart" in saved && saved.smart ? "on" : "offer",
    screenQuestions:
      saved.visuals === "automatic" ||
      (saved.visuals === "suggest" && spoken !== "automatic"),
  };
}

const HotkeySettingsSchema = z.object({
  answer_now: AcceleratorSchema.default("Alt+Shift+A"),
  screenshot_and_answer: AcceleratorSchema.default("Alt+Shift+S"),
  toggle_pause: AcceleratorSchema.default("Alt+Shift+P"),
  toggle_popup: AcceleratorSchema.default("Alt+Shift+H"),
  toggle_layer: AcceleratorSchema.default("Alt+Shift+V"),
  send_suggestion: AcceleratorSchema.default("Alt+Shift+Enter"),
  dismiss_suggestion: AcceleratorSchema.default("Alt+Shift+D"),
});

/** The person decides how much they see. This only keeps the popup findable. */
export const LIVE_MIN_OPACITY = 10;
const PopupSettingsSchema = z.object({
  /** Always applies, also to the window in use. */
  opacity: z.number().int().min(LIVE_MIN_OPACITY).max(100).default(85),
  dimOpacity: z.number().int().min(20).max(100).default(42),
  autoDim: z.boolean().default(false),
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
  /** System notifications an hour and 15 minutes before a scheduled round. */
  reminders: z.boolean().default(true),
});

export const LiveAssistantSettingsSchema = z.object({
  /** The one-time disclosure: audio transcribed here, text sent to the AI provider. */
  acknowledgedAt: IsoDateTimeSchema.nullable().default(null),
  /** When this computer was first asked for the call's sound or a picture of it. A Mac doesn't tell "refused" from "never asked". */
  soundAskedAt: IsoDateTimeSchema.nullable().default(null),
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
  questions: z.preprocess(oneAnswerMode, QuestionSettingsSchema).default({}),
  hotkeys: HotkeySettingsSchema.default({}),
  popup: PopupSettingsSchema.default({}),
});
export type LiveAssistantSettings = z.infer<typeof LiveAssistantSettingsSchema>;

/** Whether answers in this call also get what the person says. A linked job makes it an interview. */
export const LiveSendsOwnSpeech = (
  { speechContext }: Pick<LiveAssistantSettings, "speechContext">,
  call: { linked: boolean; interview: string | undefined },
) =>
  call.linked || call.interview !== "general"
    ? speechContext.interviews
    : speechContext.general;

/** A change to some sections; each given section is merged field by field. */
export const LiveAssistantSettingsPatchSchema = z
  .object({
    acknowledgedAt: IsoDateTimeSchema.nullable(),
    soundAskedAt: IsoDateTimeSchema.nullable(),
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
