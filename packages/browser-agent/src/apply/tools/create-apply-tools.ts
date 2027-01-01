import { answerSourceTool } from "./answer-source-tool";
import { siteProfileReportTool } from "../../site-profile/site-profile-report";
import { isVerificationMailboxUrl } from "@nestor/core/run-trace";
import { createTabTools } from "../../page-tools/tab-tools";
import {
  createAccountCredentialTools,
  createSavedLoginTools,
  createVaultPageReader,
} from "../../page-tools/saved-login-tools";
import type { ApplyPageHands } from "../types";
import type { ApplyRun } from "../run/apply-run";
import { fieldKeyFor } from "../form-state/field-keys";
import { auxiliaryTab, isTrackedFormPage } from "../tabs/helper-tabs";
import { observe, readPage } from "../page/observe";
import { describeView } from "../page/describe-view";
import { saveProgress } from "../page/save-progress";
import { createPageActionTools } from "./page-action-tools";
import {
  createListDocumentsTool,
  createWriteDocumentTool,
} from "./document-tools";
import { createSendInvestigationTool } from "./send-investigation-tool";
import { createSendOutcomeTool } from "./send-outcome-tool";
import { createFillFieldsTool } from "../fill-fields/fill-fields";
import { isKnownEmployerUrl } from "../tabs/employer-tabs";

/** Every tool the model has while it applies, in the order it sees them. */
export function createApplyTools(
  run: ApplyRun,
  modelCallIds: Map<string, string[]>,
  vaultHands: ApplyPageHands,
) {
  const domainTools = createPageActionTools(run, modelCallIds);
  domainTools.push(
    ...createTabTools(
      run.config.hands,
      (observation) => {
        observe(run, observation);
        saveProgress(run, observation);
      },
      (...args) => describeView(run, ...args),
      run.privateAuxiliaryTabs,
      (openedUrl, tabId) => {
        if (!tabId) return;
        run.knownAuxTabIds.add(tabId);
        if (
          !isVerificationMailboxUrl(openedUrl) &&
          isKnownEmployerUrl(run.observedEmployerUrls, openedUrl)
        ) {
          run.employerBoundAuxiliaryTabs.add(tabId);
        }
      },
    ),
  );
  const refreshVaultPage = createVaultPageReader(
    (...args) => readPage(run, ...args),
    (...args) => describeView(run, ...args),
  );
  if (run.input.siteProfile)
    domainTools.push(
      siteProfileReportTool(
        {
          currentUrl: () => run.page?.url,
          visitedUrls: () => run.visitedProfilePages,
        },
        run.input.siteProfile.save,
      ),
    );
  domainTools.push(
    answerSourceTool(run.config, (ref) => {
      if (!isTrackedFormPage(run, run.page)) return null;
      const control = run.page.controls.find((field) => field.ref === ref);
      if (!control) return null;
      const tab = auxiliaryTab(run, run.page);
      const form = tab
        ? run.auxiliaryTabForms.get(tab.id)
        : { reviewFilled: run.reviewFilled, filled: run.filled };
      if (!form) return null;
      return {
        key: fieldKeyFor(run, run.page, control),
        review: form.reviewFilled,
        writes: form.filled,
      };
    }),
    run.verificationLookup.tool,
    ...createAccountCredentialTools(vaultHands, refreshVaultPage),
  );
  domainTools.push(
    createFillFieldsTool(run, modelCallIds),
    createListDocumentsTool(run),
    createWriteDocumentTool(run),
    createSendInvestigationTool(run),
    createSendOutcomeTool(run),
    ...createSavedLoginTools(vaultHands, refreshVaultPage),
  );

  return domainTools;
}
