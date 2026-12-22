import type {
  AiReasoningEffort,
  LiveLocalModel,
  LiveModelChoice,
} from "@nestor/contracts";
import { useAttempt } from "../shell/attempt";

/**
 * Changes the answer model. The catalog decides where and in which format it
 * is called. `local` is the development proxy's current model, which saved
 * settings never hold.
 */
export function useModelActions(local: LiveLocalModel | undefined) {
  const { attempt, problem } = useAttempt();
  const live = window.nestor.liveAssistant;
  return {
    problem,
    choose: ({ providerId, model }: LiveModelChoice) =>
      attempt(() =>
        local
          ? live.chooseLocalModel({ ...local, model })
          : live.updateSettings({
              answer: { providerId, model, apiMode: null, baseUrl: null },
            }),
      ),
    chooseEffort: (reasoningEffort: AiReasoningEffort) =>
      attempt(() =>
        local
          ? live.chooseLocalModel({ ...local, reasoningEffort })
          : live.updateSettings({ answer: { reasoningEffort } }),
      ),
  };
}
