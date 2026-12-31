import type { createNeedsYouBulk } from "./needs-you-bulk";
import {
  RememberFormAnswerInputSchema,
  type RememberFormAnswerInput,
  type SavedFormAnswer,
} from "@nestor/contracts";

import type { JobStore } from "../shared/store";
import type { createAnswerRecords } from "./needs-you-answer-records";
import type { createExactQuestionReuse } from "./needs-you-exact-question-reuse";
import type { createAnswerRecordReads } from "./needs-you-answer-record-reads";
import { ensureFactsSnapshot } from "./answer-facts-snapshot";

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
          resolveMatching(
            value.key,
            value.prompt,
            value.scope.country,
            value.scope.siteOrigin,
            value.answer,
            id,
          );
          bulk.recheckLinked(
            null,
            [{ answer_key: value.key, country: value.scope.country }],
            [],
            value.scope.siteOrigin,
          );
        }
        changed();
        return savedAnswer(id)!;
      });
    },
  };
}
