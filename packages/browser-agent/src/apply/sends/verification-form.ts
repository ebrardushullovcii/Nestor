import { createHash } from "node:crypto";
import { safePageUrl, isSameForm } from "./send-evidence";
import type { RecordedSendPress } from "../run/run-records";
import type { ApplyRun } from "../run/apply-run";
import { watchSend } from "./late-requests";
import type {
  ApplyFormControl,
  ApplyFormObservation,
} from "../../page/page-types";
import { auxiliaryTab } from "../../page/page-view";

export function verificationFormIdentity(url: string | null | undefined) {
  const parsed = URL.parse(url ?? "");
  return parsed && ["http:", "https:"].includes(parsed.protocol)
    ? {
        origin: parsed.origin,
        pathDigest: createHash("sha256").update(parsed.pathname).digest("hex"),
      }
    : undefined;
}

export function verificationControl(observation: ApplyFormObservation) {
  return observation.controls.find(
    (control) =>
      control.visible &&
      (control.credentialRole === "one_time_code" ||
        control.verificationCodeBox),
  );
}

export function observedVerificationForm(
  observation: ApplyFormObservation,
  press: RecordedSendPress,
) {
  const code = verificationControl(observation);
  return code &&
    press.verificationForm &&
    safePageUrl(observation.url) === safePageUrl(press.verificationForm.url) &&
    isSameForm(code, press.verificationForm.control)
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
    !auxiliaryTab(observation) &&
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
    run.primaryObservation && verificationControl(run.primaryObservation);
  if (run.primaryObservation && code) {
    const url = run.primaryObservation.url ?? null;
    if (press) press.verificationForm = { url, control: code };
    return verificationFormIdentity(url);
  }
  return verificationFormIdentity(press?.verificationForm?.url);
}
