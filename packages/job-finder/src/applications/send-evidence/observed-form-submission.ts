import {
  runApplicationSubmissionRuntime,
  type ApplicationSubmissionRuntimeInput,
} from "../../applying/sending/application-submission-runtime";
import { createFormSendReservations } from "../queue/site-queue-scheduling";

export function createObservedFormSubmission() {
  const reserveForm = createFormSendReservations();

  // Both send paths reserve the observed target before arming and release
  // it only after the submission runtime has written the ledger outcome.
  async function submitOnObservedForm(
    input: ApplicationSubmissionRuntimeInput,
  ) {
    const runtime = input.browserRuntime;
    let release: (() => void) | undefined;
    try {
      return await runApplicationSubmissionRuntime({
        ...input,
        browserRuntime: {
          ...runtime,
          observeApplicationForm: async (...args) => {
            const form = await runtime.observeApplicationForm(...args);
            release = await reserveForm(form, input.signal);
            return form;
          },
        },
      });
    } finally {
      release?.();
    }
  }
  return { submitOnObservedForm };
}
