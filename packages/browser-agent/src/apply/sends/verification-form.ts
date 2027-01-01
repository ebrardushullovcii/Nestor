import { createHash } from "node:crypto";
import { safePageUrl } from "../send-page-evidence";
import type { ApplyFormControl, ApplyFormObservation } from "../types";
import type { PressControl, RecordedSendPress } from "../run/run-records";
import type { ApplyRun } from "../run/apply-run";
import { auxiliaryTab } from "../tabs/helper-tabs";
import { watchSend } from "./late-requests";

export function verificationFormIdentity(
  run: ApplyRun,
  url: string | null | undefined,
) {
  const parsed = URL.parse(url ?? "");
  return parsed && ["http:", "https:"].includes(parsed.protocol)
    ? {
        origin: parsed.origin,
        pathDigest: createHash("sha256").update(parsed.pathname).digest("hex"),
      }
    : undefined;
}

export function pressControls(
  run: ApplyRun,
  observation: ApplyFormObservation,
): PressControl[] {
  return [
    ...observation.actions,
    ...observation.clickables,
    ...observation.links,
    ...observation.controls,
  ];
}

export function isSameForm(
  run: ApplyRun,
  control: PressControl,
  original: PressControl,
) {
  // The page read gives fields a scope key. Buttons carry their form index.
  return (
    (!control.scopeKey ||
      !original.scopeKey ||
      control.scopeKey === original.scopeKey) &&
    control.formIndex === original.formIndex &&
    JSON.stringify(control.frame) === JSON.stringify(original.frame)
  );
}

export function isSendControl(
  run: ApplyRun,
  control: PressControl,
  original: PressControl,
) {
  return (
    isSameForm(run, control, original) &&
    (control.ref === original.ref ||
      (original.label !== "" && control.label === original.label))
  );
}

export function verificationControl(
  run: ApplyRun,
  observation: ApplyFormObservation,
) {
  return observation.controls.find(
    (control) =>
      control.visible &&
      (control.credentialRole === "one_time_code" ||
        control.verificationCodeBox),
  );
}

export function observedVerificationForm(
  run: ApplyRun,
  observation: ApplyFormObservation,
  press: RecordedSendPress,
) {
  const code = verificationControl(run, observation);
  return code &&
    press.verificationForm &&
    safePageUrl(observation.url) === safePageUrl(press.verificationForm.url) &&
    isSameForm(run, code, press.verificationForm.control)
    ? press.verificationForm
    : undefined;
}

export function bindVerificationForm(
  run: ApplyRun,
  id: string,
  observation: ApplyFormObservation,
  code: ApplyFormControl | undefined,
) {
  const press = run.pressedSends.get(id);
  if (
    press &&
    !press.tabId &&
    code &&
    !auxiliaryTab(run, observation) &&
    (code.frame?.origin ?? observation.origin) ===
      (press.control.frame?.origin ?? URL.parse(press.url ?? "")?.origin)
  )
    press.verificationForm = { url: observation.url ?? null, control: code };
}

export function restoreVerificationPress(
  run: ApplyRun,
  id: string,
  at: string,
  observation: ApplyFormObservation,
  code: ApplyFormControl,
) {
  if (run.receiptOnly) return;
  const url = observation.url ?? null;
  run.pressedSends.set(id, {
    at,
    url,
    control: { ...code, ref: "", label: "" },
    verificationForm: { url, control: code },
  });
  if (observation.origin)
    watchSend(run, id, code.frame?.origin ?? observation.origin);
}

export function verificationFormForReport(run: ApplyRun, id: string) {
  const press = run.pressedSends.get(id);
  if (press?.tabId) return undefined;
  // An explicit waiting report can bind the observed primary form after a redirect.
  const code =
    run.primaryObservation && verificationControl(run, run.primaryObservation);
  if (run.primaryObservation && code) {
    const url = run.primaryObservation.url ?? null;
    if (press) press.verificationForm = { url, control: code };
    return verificationFormIdentity(run, url);
  }
  return verificationFormIdentity(run, press?.verificationForm?.url);
}
