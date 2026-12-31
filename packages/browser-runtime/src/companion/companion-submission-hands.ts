import { createHash } from "node:crypto";
import {
  SubmissionFinalControlIdentitySchema,
  SubmissionObservationIdentitySchema,
  type ApplyFinalActionTarget,
  type RawApplyPage,
} from "@nestor/contracts";

import type { CompanionCdpPage } from "./companion-cdp-page";
import type { CompanionTab } from "./companion-tab";
import { captureTab } from "./companion-snapshot";

import { dispatchPointer } from "./companion-input";
import { clickFacts, safePage } from "./network/click-facts";
import type {
  ApplicationFinalActionBlockReason,
  ApplicationFinalActionResult,
  ApplicationFinalControl,
  ApplicationFormObservation,
  ExecuteExactlyOneFinalActionInput,
  ObserveApplicationFormOptions,
} from "../submission-hands/submission-types";
import type { NativeControl } from "./page/capture-document";

const targets = new WeakMap<CompanionTab, readonly ApplyFinalActionTarget[]>();
const locks = new WeakMap<CompanionCdpPage, Promise<void>>();
function digest(value: unknown) {
  return createHash("sha256")
    .update(JSON.stringify(value), "utf8")
    .digest("hex");
}

// Field order and schema parsing match application-submission-browser-hands.
function identify(raw: NativeControl, ref: string): ApplicationFinalControl {
  const { formIndex, kind, label, ordinal } = raw;
  const action = safePage(raw.actionUrl);
  const signature = digest({
    action,
    formIndex,
    kind,
    label,
    ordinal,
    ref,
    actionBinding: {
      url: raw.actionUrl,
      method: raw.actionMethod,
      target: raw.actionTarget,
    },
  });
  return {
    identity: SubmissionFinalControlIdentitySchema.parse({ ref, signature }),
    ordinal,
    kind,
    label,
    formIndex,
    action,
  };
}

function selected(
  page: RawApplyPage,
  requested: readonly ApplyFinalActionTarget[],
) {
  const entries = [
    ...page.actions,
    ...page.links,
    ...page.clickables,
    ...page.controls,
  ];
  const controls: NativeControl[] = [];
  for (const { ref, label } of requested) {
    const entry = entries.find((entry) => entry.ref === ref);
    if (!entry) continue;
    const declared = "formAction" in entry && entry.formAction;
    const destination = new URL(declared || page.url!);
    const actionUrl =
      !declared && ["http:", "https:"].includes(destination.protocol)
        ? destination.origin + destination.pathname + destination.search
        : destination.href;
    controls.push({
      binding: ref,
      ordinal: controls.length,
      kind: "button",
      label: entry.label || label || ref,
      formIndex: "formIndex" in entry ? (entry.formIndex ?? -1) : -1,
      actionUrl,
      actionMethod: "formMethod" in entry ? (entry.formMethod ?? "GET") : "GET",
      actionTarget: "_self",
    });
  }
  return controls;
}

async function read(tab: CompanionTab) {
  const { page: raw, native } = await captureTab(tab);
  const requested = targets.get(tab);
  const entries = requested?.length ? selected(raw, requested) : native;
  const page = safePage(raw.url ?? "");
  const complete = !requested?.length || entries.length === requested.length;
  const controls = entries.map((entry) =>
    identify(
      entry,
      requested?.length ? entry.binding : "final-control-" + entry.ordinal,
    ),
  );
  const hash = digest({
    controls: controls.map(
      ({ action, formIndex, identity, kind, label, ordinal }) => ({
        action,
        formIndex,
        identity,
        kind,
        label,
        ordinal,
      }),
    ),
    complete,
    page,
  });
  const identity = SubmissionObservationIdentitySchema.parse({
    digest: hash,
    id: "application-observation-" + hash,
    revision: 1,
  });
  return { observation: { identity, page, complete, controls }, entries, raw };
}

export async function observeCompanionApplicationForm(
  page: CompanionCdpPage,
  options?: ObserveApplicationFormOptions,
): Promise<ApplicationFormObservation> {
  const tab = page.active;
  if (options?.finalActionTargets)
    targets.set(
      tab,
      options.finalActionTargets.map((entry) => ({ ...entry })),
    );
  return (await read(tab)).observation;
}

export async function executeCompanionExactlyOneFinalAction(
  page: CompanionCdpPage,
  input: ExecuteExactlyOneFinalActionInput,
): Promise<ApplicationFinalActionResult> {
  const previous = locks.get(page);
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  locks.set(page, current);
  try {
    await previous;
    return await execute(page, input);
  } finally {
    release();
    if (locks.get(page) === current) locks.delete(page);
  }
}

async function execute(
  page: CompanionCdpPage,
  input: ExecuteExactlyOneFinalActionInput,
): Promise<ApplicationFinalActionResult> {
  const tab = page.active;
  let observation: ApplicationFormObservation | null = null;
  let control: ApplicationFinalControl | null = null;
  const blocked = (
    reason: ApplicationFinalActionBlockReason,
    detail?: readonly string[],
  ): ApplicationFinalActionResult => ({
    outcome: "not_submitted",
    reason,
    ...(detail?.length ? { validationErrors: detail } : {}),
    observation,
    control,
    facts: {
      ...clickFacts(tab.url, tab.url, []),
      requestsObservedDuringAction: 0,
      actionAttempted: false,
      actionIssued: false,
      actionCompleted: false,
    },
  });
  const expected = input.expectedObservation,
    target = input.expectedControl;
  const key =
    input.callId ??
    [
      expected.id,
      expected.revision,
      expected.digest,
      target.ref,
      target.signature,
    ].join(":");
  if (input.signal?.aborted) return blocked("aborted");
  if (page.issued.has(key)) return blocked("stale_control");
  const first = await read(tab).catch(() => null);
  if (!first) return blocked("observation_failed");
  observation = first.observation;
  const origin = observation.page.origin;
  if (
    !origin ||
    origin !== input.expectedPageOrigin ||
    !input.allowedOrigins.includes(origin)
  )
    return blocked("origin_drift");
  const index = observation.controls.findIndex(
    (entry) =>
      entry.identity.ref === target.ref &&
      entry.identity.signature === target.signature,
  );
  control = observation.controls[index] ?? null;
  if (!control) return blocked("stale_control");
  if (
    !observation.complete ||
    observation.identity.id !== expected.id ||
    observation.identity.revision !== expected.revision ||
    observation.identity.digest !== expected.digest
  )
    return blocked("stale_observation");
  if (input.signal?.aborted) return blocked("aborted");
  try {
    if (!(await input.veto({ observation, control }))) return blocked("vetoed");
  } catch {
    return blocked("vetoed");
  }
  if (input.signal?.aborted) return blocked("aborted");
  const binding = first.entries[index]!.binding;
  const before = tab.url;
  let pointError: string | undefined;
  const point = await tab.point(binding).catch((error: unknown) => {
    const raw =
      error instanceof Error
        ? error.message
        : typeof error === "string"
          ? error
          : "";
    const firstLine = raw
      .split(/\r?\n/u)[0]
      ?.replace(/^Error:\s*/u, "")
      .trim();
    if (firstLine) pointError = firstLine;
    return null;
  });
  if (tab !== page.active) return blocked("stale_control");
  if (!point)
    return blocked(
      input.signal?.aborted ? "aborted" : "control_unreachable",
      input.signal?.aborted || !pointError ? undefined : [pointError],
    );
  let attempted = false,
    completed = false;
  let watch: ReturnType<typeof tab.network.watch> | undefined;
  let clickStartedAt = Date.now();
  try {
    await dispatchPointer(tab, { action: "click", ...point }, async () => {
      // Hover, scrolling and an asynchronous veto can all change the target.
      const latest = await read(tab);
      const now = await tab.point(binding);
      if (
        latest.observation.identity.digest !== expected.digest ||
        latest.entries[index]?.binding !== binding ||
        now.x !== point.x ||
        now.y !== point.y ||
        page.active !== tab ||
        page.issued.has(key)
      )
        throw new Error("The observed control changed.");
      input.signal?.throwIfAborted();
      tab.check();
      page.issued.add(key);
      page.keepSendTab();
      watch = tab.network.watch({ origin, send: true });
      clickStartedAt = tab.markBeforeClick();
      attempted = true;
    });
    completed = true;
    await tab.waitForPostClickSettle(clickStartedAt, input.signal);
  } catch {
    if (!attempted)
      return blocked(input.signal?.aborted ? "aborted" : "stale_control");
  } finally {
    watch?.stop();
  }
  const after = await captureTab(tab)
    .then(({ page }) => page)
    .catch(() => null);
  const url = after?.url ?? (await tab.currentUrl().catch(() => before));
  const requests = (await watch?.flush()) ?? [];
  const privatePage =
    tab !== page.primary ||
    !!after?.controls.some(
      (control) =>
        control.visible && control.ref && tab.secretRefs.has(control.ref),
    );
  const facts = {
    ...clickFacts(before, url, privatePage ? [] : requests),
    actionAttempted: true,
    actionIssued: true,
    actionCompleted: completed,
    requestsObservedDuringAction: requests.length,
  };
  // Neither an HTTP success nor navigation establishes employer receipt.
  const summary =
    !privatePage &&
    after?.submissionConfirmationMessages?.find(
      (message) => !first.raw.submissionConfirmationMessages?.includes(message),
    );
  if (summary)
    return {
      outcome: "submitted",
      reason: "employer_confirmation",
      observation,
      control,
      facts,
      confirmation: {
        observedAt: new Date().toISOString(),
        destination: facts.pageAfter,
        summary,
      },
    };
  const siteMessage = privatePage
    ? ""
    : after?.pageMessages?.slice(first.raw.pageMessages?.length ?? 0).at(-1)
        ?.text || after?.bodyText;
  return {
    outcome: "outcome_uncertain",
    reason: completed ? "action_issued" : "action_error",
    observation,
    control,
    facts,
    ...(siteMessage ? { siteMessage } : {}),
  };
}
