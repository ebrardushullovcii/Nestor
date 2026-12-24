import type {
  AiReasoningEffort,
  LiveDeveloperRoute,
  LiveModelChoice,
} from "@nestor/contracts";
import { useAttempt } from "../shell/attempt";

/**
 * Changes the answer model. The catalog decides where and in which format it
 * is called. `local` is the tool that answers instead in a development build,
 * which has its own settings.
 */
export function useModelActions(local: LiveDeveloperRoute | undefined) {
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
