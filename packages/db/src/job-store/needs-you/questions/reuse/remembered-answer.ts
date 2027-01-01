import type { createNeedsYouBulk } from "../../workbench/workbench";
import {
  RememberFormAnswerInputSchema,
  type RememberFormAnswerInput,
  type SavedFormAnswer,
} from "@nestor/contracts";
import type { JobStore } from "../../../shared/store";
import type { createAnswerRecords } from "../../answers/saved/answer-records";
import type { createExactQuestionReuse } from "./exact-question-reuse";
import type { createAnswerRecordReads } from "../../answers/saved/answer-record-reads";
import { ensureFactsSnapshot } from "../../answers/saved/answer-facts-snapshot";

export function createRememberedAnswer(context: {
  store: JobStore;
  writeAnswer: ReturnType<typeof createAnswerRecords>["writeAnswer"];
  resolveMatching: ReturnType<
    typeof createExactQuestionReuse
  >["resolveMatching"];
  bulk: ReturnType<typeof createNeedsYouBulk>;
  changed: () => void;
  savedAnswer: ReturnType<typeof createAnswerRecordReads>["savedAnswer"];
}) {
  const { store, writeAnswer, resolveMatching, bulk, changed, savedAnswer } =
    context;

  return {
    remember(input: RememberFormAnswerInput): SavedFormAnswer {
      return store.transaction(() => {
        const value = RememberFormAnswerInputSchema.parse(input);
        ensureFactsSnapshot(store);
        const id = writeAnswer(value);
        if (!value.needsConfirmation) {
          resolveMatching({
            key: value.key,
            prompt: value.prompt,
            country: value.scope.country,
            siteOrigin: value.scope.siteOrigin,
            answer: value.answer,
            answerId: id,
          });
          bulk.recheckLinked(null, {
            keys: [{ answer_key: value.key, country: value.scope.country }],
            siteOrigin: value.scope.siteOrigin,
          });
        }
        changed();
        return savedAnswer(id)!;
      });
    },
  };
}
