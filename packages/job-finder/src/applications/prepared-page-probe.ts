import type { ApplicationContinuationPage } from "./application-continuation-page-state";
import type { applicationIdentity } from "./application-identity";
import {
  buildPreparedSnapshotSendInstruction,
  probePreparedTabLiveness,
  type PreparedTabLivenessProbe,
} from "../applying/prepared-application-snapshot";
import type { BrowserSessionRuntime } from "@nestor/browser-runtime";
import { waitFor, type ApplicationStepResult } from "./application-step-runner";
import type { verifyApplicationPreparedResume } from "./prepared-resume-verification";

type CheckPreparedApplicationPageInput = {
  personSend: boolean;
  preparedSnapshot: NonNullable<
    ApplicationStepResult<ReturnType<typeof verifyApplicationPreparedResume>>
  >["preparedSnapshot"];
  page: ApplicationContinuationPage;

  browser: BrowserSessionRuntime;
  identity: ReturnType<typeof applicationIdentity>;

  instructions: string[];
};

export function* checkPreparedApplicationPage(
  state: CheckPreparedApplicationPageInput,
) {
  const {
    personSend,
    preparedSnapshot,

    browser,
    identity,
    instructions,
  } = state;

  let preparedSnapshotProbe: PreparedTabLivenessProbe | null = null;
  if (personSend && preparedSnapshot) {
    preparedSnapshotProbe = probePreparedTabLiveness({
      hasBinding: state.page.keptPage,
      page: state.page.keptPage ? state.page.transferredPage : null,
    });
    if (preparedSnapshotProbe.status !== "live_unchanged") {
      if (state.page.keptPage) {
        yield* waitFor(
          browser
            .releaseApplicationPageBinding?.("target_site", identity.resultId)
            .catch(() => undefined),
        );
      }
      state.page.keptPage = false;
      state.page.startingUrl = preparedSnapshot.jobUrl;
      state.page.reopenFromAddress = true;
    }
    instructions.push(
      buildPreparedSnapshotSendInstruction(
        preparedSnapshot,
        preparedSnapshotProbe,
      ),
    );
  }
  return { preparedSnapshotProbe };
}
