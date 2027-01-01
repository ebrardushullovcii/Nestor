import type { ApplicationContinuationPage } from "./application-continuation-page-state";
import type { applicationIdentity } from "../application-identity";
import {
  buildPreparedSnapshotSendInstruction,
  probePreparedTabLiveness,
  type PreparedTabLivenessProbe,
} from "../../applying/preparation/prepared-application-snapshot";
import type { BrowserSessionRuntime } from "@nestor/browser-runtime";
import type { verifyApplicationPreparedResume } from "../preparation/prepared-resume-verification";

type CheckPreparedApplicationPageInput = {
  personSend: boolean;
  preparedSnapshot: NonNullable<
    Awaited<ReturnType<typeof verifyApplicationPreparedResume>>
  >["preparedSnapshot"];
  page: ApplicationContinuationPage;

  browser: BrowserSessionRuntime;
  identity: ReturnType<typeof applicationIdentity>;

  instructions: string[];
};

export async function checkPreparedApplicationPage(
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
        await browser
          .releaseApplicationPageBinding?.("target_site", identity.resultId)
          .catch(() => undefined);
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
