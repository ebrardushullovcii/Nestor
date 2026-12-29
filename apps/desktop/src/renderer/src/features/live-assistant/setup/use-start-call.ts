import {
  LIVE_NO_JOB,
  type LiveAssistantSettingsPatch,
  type LiveInterviewBrief,
  type LiveStartSessionInput,
  type LiveQuestionInput,
} from "@nestor/contracts";
import { useEffect, useRef, useState } from "react";
import type { SaveSettings } from "../shared/setting-fields";
import type { CallWorkspace } from "../workspace/use-call-workspace";
import type { SetupProps } from "./audio-and-answers";
import { failureText } from "../shared/attempt";

export type FormProps = SetupProps & {
  workspace: CallWorkspace;
  visible?: boolean;
  brief?: LiveInterviewBrief | null | undefined;
};

/** Opens this round's own prep, and forgets the one shown before. */
export function usePrep({ workspace, visible, brief }: FormProps) {
  const [failed, setFailed] = useState(false);
  const [attempt, retry] = useState(0);
  const { interview, job, posting } = workspace.draft;
  const browse = workspace.nav.active;
  const jobId = job?.id ?? LIVE_NO_JOB;
  useEffect(() => {
    if (visible === false || (browse && !jobId)) return;
    let current = true;
    setFailed(false);
    void window.nestor.liveAssistant
      .prepare({
        action: "select",
        jobId,
        interview,
        posting,
        ...(browse ? { browse: true } : {}),
      })
      .catch(() => {
        if (current) setFailed(true);
      });
    return () => {
      current = false;
    };
  }, [jobId, interview, posting, browse, visible, attempt]);
  const own =
    brief?.facts.job.id === jobId &&
    brief.interview === interview &&
    !brief.sessionId;
  return {
    failed,
    retry: () => retry((v) => v + 1),
    brief: own ? brief : null,
  };
}

export function useStart(props: FormProps) {
  const [pending, setPending] = useState(false);
  const [asking, ask] = useState(false);
  const [error, setError] = useState("");
  const bridge = window.nestor.liveAssistant;
  /** `agreed`: what they just answered, saved before anything can be sent. */
  const [confirm, setConfirm] = useState<{
    agreed: LiveAssistantSettingsPatch | undefined;
  }>();
  const run = async (
    agreed?: LiveAssistantSettingsPatch,
    questionInput?: LiveQuestionInput,
  ) => {
    ask(false);
    if (!questionInput && props.settings.questions.input !== "transcript") {
      setConfirm({ agreed });
      return;
    }
    setConfirm(undefined);
    setError("");
    setPending(true);
    try {
      if (agreed) await bridge.updateSettings(agreed);
      await bridge.startSession({
        ...callInput(props.workspace),
        questionInput: questionInput ?? "transcript",
      });
    } catch (reason) {
      setPending(false);
      setError(failureText(reason));
    }
  };
  const save: SaveSettings = async (patch) => {
    setError("");
    try {
      await bridge.updateSettings(patch);
    } catch {
      setError("Couldn’t save this. Try again.");
    }
  };
  const { acknowledgedAt, ownSpeech } = props.settings;
  const settled = !!acknowledgedAt && typeof ownSpeech !== "object";
  const start = () => (settled ? void run() : ask(true));
  useBegin(props, start);
  return {
    save,
    pending,
    asking,
    askingVoice: !!confirm,
    confirmVoice: (input: LiveQuestionInput) =>
      void run(confirm?.agreed, input),
    cancelVoice: () => setConfirm(undefined),
    ask,
    error,
    run: (agreed?: LiveAssistantSettingsPatch) => void run(agreed),
    start,
  };
}

/** "Start" on the overview opens this screen and presses its button. */
function useBegin({ workspace, visible }: FormProps, start: () => void) {
  const { starting, setStarting, nav } = workspace;
  const press = useRef(start);
  press.current = start;
  const now = starting && visible !== false && !nav.active;
  useEffect(() => {
    if (!now) return;
    setStarting(false);
    press.current();
  }, [now, setStarting]);
}

function callInput({ draft, key }: CallWorkspace): LiveStartSessionInput {
  return {
    title: draft.title,
    context: draft.context,
    jobId: draft.job?.id,
    interview: draft.interview,
    includeResume: draft.resume,
    includePosting: draft.posting,
    includeProjects: draft.projects,
    includePrep: draft.prep,
    includeSummaries: draft.summaries,
    includeExamples: draft.examples,
    ...(key ? { roundKey: key } : {}),
  };
}
