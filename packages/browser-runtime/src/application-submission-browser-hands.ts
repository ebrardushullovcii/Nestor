import { withNavigationLiveness } from "./browser-navigation";
import { withBrowserReadLiveness } from "./browser-read-liveness";
import { createHash } from "node:crypto";
import {
  describeBrowserError,
  SubmissionFinalControlIdentitySchema,
  SubmissionObservationIdentitySchema,
  type SubmissionFinalControlIdentity,
  type SubmissionObservationIdentity,
  type ApplyFinalActionTarget,
  type SubmissionActionRequest,
} from "@nestor/contracts";
import type { Page } from "playwright";
import { watchPagePress } from "./page-press-facts";
import {
  armPressReceipt,
  describePressReceipt,
  type PressReceipt,
} from "./press-receipt";
import { clickPresent } from "./present-control";
import { readVisibleText } from "./visible-page-text";
import { createPlaywrightApplyPageMechanics } from "./apply-page-mechanics";
import { watchPageSelfLimits } from "./self-limit-page";
import { activeTaskPage, rememberTaskSendPage } from "./task-page-tabs";
import { pageTraceIsPrivate } from "./trace-page";
import { readRawApplyPage } from "./page-mechanics/read-page";
import { actionLocator } from "./page-mechanics/locators";
import { evaluatePresent } from "./present-control/evaluate-present";

export const APPLICATION_FINAL_CONTROL_SELECTOR =
  "button, input[type='submit'], input[type='image']";

export const applicationFinalControlKindValues = [
  "button",
  "input_submit",
  "input_image",
] as const;
export type ApplicationFinalControlKind =
  (typeof applicationFinalControlKindValues)[number];

export interface ApplicationSafePageUrl {
  readonly origin: string | null;
  readonly safePath: string | null;
}

export interface ApplicationFinalControl {
  readonly identity: SubmissionFinalControlIdentity;
  /** DOM ordinal in the broad selector, never a retained DOM handle. */
  readonly ordinal: number;
  readonly kind: ApplicationFinalControlKind;
  readonly label: string;
  readonly formIndex: number;
  readonly action: ApplicationSafePageUrl;
}

export interface ApplicationFormObservation {
  readonly identity: SubmissionObservationIdentity;
  readonly page: ApplicationSafePageUrl;
  /** False when the bounded browser enumeration could not prove completeness. */
  readonly complete: boolean;
  readonly controls: readonly ApplicationFinalControl[];
}

export type ApplicationFinalActionBlockReason =
  | "aborted"
  | "action_error"
  | "account_window_open"
  | "ambiguous_final_controls"
  | "no_final_control"
  /**
   * The page could not be read just before the press, so nothing was
   * pressed. Distinct from a stale control: the target may still be there.
   */
  | "observation_failed"
  | "origin_drift"
  | "stale_control"
  /** The observed control matched, but the browser could not reach a press point. */
  | "control_unreachable"
  | "stale_observation"
  | "vetoed"
  /**
   * The click went out, but the site refused the connection (or could not be
   * found) and no response of any kind came back: nothing reached it.
   */
  | "site_unreachable"
  | "form_validation_failed";

export interface ApplicationExternalActionFacts {
  /** True once the one-shot action boundary was attempted, even if Playwright
   * failed before dispatching a click. This is separate from actionIssued so
   * uncertainty can suppress retries without claiming an external action. */
  readonly actionAttempted: boolean;
  readonly actionIssued: boolean;
  readonly actionCompleted: boolean;
  readonly pageBefore: ApplicationSafePageUrl;
  readonly pageAfter: ApplicationSafePageUrl;
  readonly urlChanged: boolean;
  /** Network observation is descriptive only and never proves submission. */
  readonly requestsObservedDuringAction: number;
  /**
   * Each request the page made from the click on, as it ended: the evidence
   * an uncertain outcome comes with. Never proof of submission either.
   */
  readonly requestsAfterClick: readonly ApplicationActionRequest[];
}

/** One request after the final click. No query string: it can carry answers. */
export type ApplicationActionRequest = Readonly<SubmissionActionRequest>;

export type ApplicationFinalActionResult =
  | {
      readonly outcome: "not_submitted";
      readonly reason: ApplicationFinalActionBlockReason;
      readonly validationErrors?: readonly string[];
      readonly observation: ApplicationFormObservation | null;
      readonly control: ApplicationFinalControl | null;
      readonly facts: ApplicationExternalActionFacts;
    }
  | {
      /**
       * A click was issued, but browser-local facts cannot establish the
       * employer-site outcome. The caller must persist this as uncertain and
       * obtain independent external evidence before any terminal resolution.
       */
      readonly outcome: "outcome_uncertain";
      readonly reason:
        | "action_issued"
        | "action_error"
        | "confirmation_timeout";
      readonly observation: ApplicationFormObservation;
      readonly control: ApplicationFinalControl;
      readonly facts: ApplicationExternalActionFacts;
      /** The last thing the page said through its own alert after the click. */
      readonly siteMessage?: string;
    }
  | {
      /** The employer page visibly confirmed receipt after the one action. */
      readonly outcome: "submitted";
      readonly reason: "employer_confirmation";
      readonly observation: ApplicationFormObservation;
      readonly control: ApplicationFinalControl;
      readonly confirmation: {
        readonly observedAt: string;
        readonly destination: ApplicationSafePageUrl;
        readonly summary: string;
      };
      readonly facts: ApplicationExternalActionFacts;
    };

export interface ObserveApplicationFormOptions {
  /** Policy-selected page actions, required for JavaScript forms without a form owner. */
  readonly finalActionTargets?: readonly ApplyFinalActionTarget[];
  /** Exact opaque preparation identity retained by the owning browser runtime. */
  readonly pageBindingKey?: string;
}

export interface ExecuteExactlyOneFinalActionInput {
  /** Exact opaque preparation identity retained by the owning browser runtime. */
  readonly pageBindingKey?: string;
  readonly expectedObservation: SubmissionObservationIdentity;
  readonly expectedControl: SubmissionFinalControlIdentity;
  /** Current page origin captured by the preflight; origin scope is separate. */
  readonly expectedPageOrigin: string;
  readonly allowedOrigins: readonly string[];
  /** Last-instant deterministic veto; omission is a fail-closed type error. */
  readonly veto: (input: {
    readonly observation: ApplicationFormObservation;
    readonly control: ApplicationFinalControl;
  }) => boolean | Promise<boolean>;
  readonly signal?: AbortSignal;
  readonly callId?: string;
  readonly clickTimeoutMs?: number;
}

interface RawApplicationControl {
  ref?: string;
  ordinal: number;
  kind: ApplicationFinalControlKind;
  label: string;
  formIndex: number;
  actionOrigin: string | null;
  actionPath: string | null;
  /** Transient only: participates in the digest, never in receipts or diagnostics. */
  actionUrl: string;
  actionMethod: string;
  actionTarget: string;
}

interface RawApplicationFormSnapshot {
  pageOrigin: string | null;
  pagePath: string | null;
  complete: boolean;
  controls: RawApplicationControl[];
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function readSafePageUrl(value: string): ApplicationSafePageUrl {
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return { origin: null, safePath: null };
    }
    return {
      origin: url.origin,
      safePath: url.pathname.startsWith("/") ? url.pathname : "/",
    };
  } catch {
    return { origin: null, safePath: null };
  }
}

function canonicalJson(value: unknown): string {
  return JSON.stringify(value);
}

function isApplicationFinalControlKind(
  value: unknown,
): value is ApplicationFinalControlKind {
  return (
    typeof value === "string" &&
    (applicationFinalControlKindValues as readonly string[]).includes(value)
  );
}

function isRawApplicationControl(
  value: unknown,
): value is RawApplicationControl {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    Number.isInteger(record.ordinal) &&
    (record.ordinal as number) >= 0 &&
    isApplicationFinalControlKind(record.kind) &&
    typeof record.label === "string" &&
    Number.isInteger(record.formIndex) &&
    (record.formIndex as number) >= -1 &&
    (typeof record.actionOrigin === "string" || record.actionOrigin === null) &&
    (typeof record.actionPath === "string" || record.actionPath === null) &&
    typeof record.actionUrl === "string" &&
    typeof record.actionMethod === "string" &&
    typeof record.actionTarget === "string"
  );
}

function isRawApplicationFormSnapshot(
  value: unknown,
): value is RawApplicationFormSnapshot {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    (typeof record.pageOrigin === "string" || record.pageOrigin === null) &&
    (typeof record.pagePath === "string" || record.pagePath === null) &&
    typeof record.complete === "boolean" &&
    Array.isArray(record.controls) &&
    record.controls.every(isRawApplicationControl)
  );
}

function assertRawApplicationFormSnapshot(
  value: unknown,
): asserts value is RawApplicationFormSnapshot {
  if (!isRawApplicationFormSnapshot(value)) {
    throw new Error(
      "Browser returned an invalid application form observation.",
    );
  }
}

function buildControl(raw: RawApplicationControl): ApplicationFinalControl {
  const action: ApplicationSafePageUrl = {
    origin: raw.actionOrigin,
    safePath: raw.actionPath,
  };
  const ref = raw.ref ?? `final-control-${raw.ordinal}`;
  const signature = sha256(
    canonicalJson({
      action,
      formIndex: raw.formIndex,
      kind: raw.kind,
      label: raw.label,
      ordinal: raw.ordinal,
      ref,
      actionBinding: {
        url: raw.actionUrl,
        method: raw.actionMethod,
        target: raw.actionTarget,
      },
    }),
  );
  return {
    identity: SubmissionFinalControlIdentitySchema.parse({
      ref,
      signature,
    }),
    ordinal: raw.ordinal,
    kind: raw.kind,
    label: raw.label,
    formIndex: raw.formIndex,
    action,
  };
}

function buildObservation(
  raw: RawApplicationFormSnapshot,
): ApplicationFormObservation {
  const page: ApplicationSafePageUrl = {
    origin: raw.pageOrigin,
    safePath: raw.pagePath,
  };
  const controls = raw.controls.map(buildControl);
  const digest = sha256(
    canonicalJson({
      controls: controls.map((control) => ({
        action: control.action,
        formIndex: control.formIndex,
        identity: control.identity,
        kind: control.kind,
        label: control.label,
        ordinal: control.ordinal,
      })),
      complete: raw.complete,
      page,
    }),
  );
  return {
    identity: SubmissionObservationIdentitySchema.parse({
      digest,
      id: `application-observation-${digest}`,
      revision: 1,
    }),
    page,
    complete: raw.complete,
    controls,
  };
}

async function readRawApplicationFormSnapshot(
  page: Page,
): Promise<RawApplicationFormSnapshot> {
  watchPageSelfLimits(page);
  const binding = finalActionTargets.get(page);
  if (binding?.targets.length) {
    const raw = await readRawApplyPage(page);
    const entries = [
      ...raw.actions,
      ...raw.links,
      ...raw.clickables,
      ...raw.controls,
    ];
    const controls: RawApplicationControl[] = [];
    for (const target of binding.targets) {
      const entry = entries.find((entry) => entry.ref === target.ref);
      if (!entry) continue;
      const hasFormAction = "formAction" in entry && Boolean(entry.formAction);
      const destination = new URL(
        hasFormAction ? (entry as { formAction: string }).formAction : raw.url!,
      );
      const actionUrl =
        !hasFormAction &&
        (destination.protocol === "http:" || destination.protocol === "https:")
          ? `${destination.origin}${destination.pathname}${destination.search}`
          : destination.href;
      controls.push({
        ref: target.ref,
        ordinal: controls.length,
        kind: "button",
        label: entry.label || target.label || target.ref,
        formIndex: "formIndex" in entry ? (entry.formIndex ?? -1) : -1,
        actionOrigin: destination.origin,
        actionPath: destination.pathname,
        actionUrl,
        actionMethod:
          "formMethod" in entry ? (entry.formMethod ?? "GET") : "GET",
        actionTarget: "_self",
      });
    }
    const destination = new URL(raw.url!);
    return {
      pageOrigin: destination.origin,
      pagePath: destination.pathname,
      complete: controls.length === binding.targets.length,
      controls,
    };
  }
  const targets: { ordinal: number; label: string }[] = [];
  let targetsComplete = !binding || binding.url === page.url();
  for (const target of binding?.targets ?? []) {
    if (!target.label.trim()) {
      targetsComplete = false;
      continue;
    }
    const locator = actionLocator(page, target.ref);
    const ordinal = locator
      ? await evaluatePresent(
          locator,
          (element, selector) => {
            if (window !== window.top) return -1;
            return Array.from(document.querySelectorAll(selector)).indexOf(
              element,
            );
          },
          APPLICATION_FINAL_CONTROL_SELECTOR,
        ).catch(() => -1)
      : undefined;
    if (
      ordinal === undefined ||
      ordinal < 0 ||
      targets.some((entry) => entry.ordinal === ordinal)
    ) {
      targetsComplete = false;
      continue;
    }
    targets.push({ ordinal, label: target.label });
  }
  const raw: unknown = await page.evaluate(
    ({ selector, targets, targetsComplete }) => {
      const normalize = (value: string): string =>
        value.replace(/\s+/gu, " ").trim();
      const isVisible = (element: Element): boolean => {
        if (!(element instanceof HTMLElement)) return false;
        const style = window.getComputedStyle(element);
        const rect = element.getBoundingClientRect();
        return (
          style.display !== "none" &&
          style.visibility !== "hidden" &&
          Number(style.opacity || "1") > 0 &&
          rect.width > 0 &&
          rect.height > 0
        );
      };
      const labelFor = (element: Element): string =>
        normalize(
          [
            element.getAttribute("aria-label"),
            element.getAttribute("title"),
            element.getAttribute("value"),
            element.textContent,
            element.getAttribute("name"),
          ]
            .filter((value): value is string => typeof value === "string")
            .join(" "),
        );
      const pageUrl = new URL(window.location.href);
      const controls: RawApplicationControl[] = [];
      let complete = targetsComplete;
      const matchedTargets = new Set<number>();
      const candidates = Array.from(
        document.querySelectorAll<HTMLElement>(selector),
      );
      candidates.forEach((element, ordinal) => {
        const form = (element as HTMLButtonElement | HTMLInputElement).form;
        const target = targets.find((entry) => entry.ordinal === ordinal);
        if (!isVisible(element) || element.matches(":disabled")) {
          return;
        }
        if (element.getAttribute("aria-disabled") === "true") {
          return;
        }
        const tagName = element.tagName.toLowerCase();
        const type = (element.getAttribute("type") ?? "").toLowerCase();
        const targetMatches =
          !!target &&
          [
            [
              element.getAttribute("aria-label"),
              element.getAttribute("title"),
              element.getAttribute("value"),
              element.textContent,
              element.getAttribute("name"),
            ]
              .filter((value) => typeof value === "string")
              .join(" "),
            element.getAttribute("aria-label") ?? "",
            element.textContent ?? "",
            element.getAttribute("value") ?? "",
          ].some(
            (label) =>
              label.replace(/\s+/gu, " ").trim() ===
              target.label.replace(/\s+/gu, " ").trim(),
          );
        if (targetMatches) matchedTargets.add(ordinal);
        if (!form && !targetMatches) return;
        const kind: ApplicationFinalControlKind | null =
          tagName === "button" &&
          (type === "" || type === "submit" || targetMatches)
            ? "button"
            : tagName === "input" && type === "submit"
              ? "input_submit"
              : tagName === "input" && type === "image"
                ? "input_image"
                : null;
        if (!kind) {
          return;
        }
        let actionUrl: URL;
        try {
          const declaredAction =
            element.getAttribute("formaction") || form?.getAttribute("action");
          const fallbackPageAction =
            pageUrl.protocol === "http:" || pageUrl.protocol === "https:"
              ? `${pageUrl.origin}${pageUrl.pathname}${pageUrl.search}`
              : pageUrl.href;
          actionUrl = new URL(
            declaredAction || fallbackPageAction,
            document.baseURI,
          );
        } catch {
          actionUrl = new URL("about:blank");
        }
        const isHttpAction =
          actionUrl.protocol === "http:" || actionUrl.protocol === "https:";
        controls.push({
          ordinal,
          kind,
          label: labelFor(element),
          formIndex: form ? Array.from(document.forms).indexOf(form) : -1,
          actionOrigin: isHttpAction ? actionUrl.origin : null,
          actionPath: isHttpAction ? actionUrl.pathname : null,
          actionUrl: actionUrl.href,
          actionMethod: (
            element.getAttribute("formmethod") ??
            form?.getAttribute("method") ??
            "GET"
          ).toUpperCase(),
          actionTarget:
            element.getAttribute("formtarget") ??
            form?.getAttribute("target") ??
            "_self",
        });
      });
      if (matchedTargets.size !== targets.length) complete = false;
      return {
        pageOrigin:
          pageUrl.protocol === "http:" || pageUrl.protocol === "https:"
            ? pageUrl.origin
            : null,
        pagePath:
          pageUrl.protocol === "http:" || pageUrl.protocol === "https:"
            ? pageUrl.pathname
            : null,
        complete,
        controls,
      } satisfies RawApplicationFormSnapshot;
    },
    {
      selector: APPLICATION_FINAL_CONTROL_SELECTOR,
      targets,
      targetsComplete,
    },
  );
  assertRawApplicationFormSnapshot(raw);
  return raw;
}

// The host supplies policy; these page-local refs grant no authority themselves.
const finalActionTargets = new WeakMap<
  Page,
  { url: string; targets: readonly ApplyFinalActionTarget[] }
>();

const nativeActionBindings = new WeakMap<
  Page,
  Map<string, { query: string; method: string }>
>();

function emptyFacts(
  page: ApplicationSafePageUrl,
): ApplicationExternalActionFacts {
  return {
    actionAttempted: false,
    actionIssued: false,
    actionCompleted: false,
    pageBefore: page,
    pageAfter: page,
    urlChanged: false,
    requestsObservedDuringAction: 0,
    requestsAfterClick: [],
  };
}

function sameControlIdentity(
  left: SubmissionFinalControlIdentity,
  right: SubmissionFinalControlIdentity,
): boolean {
  return left.ref === right.ref && left.signature === right.signature;
}

/**
 * Network errors raised before a connection to the site existed. A request
 * that failed this way never delivered a byte, so the site cannot have
 * received the application. A reset, a timeout or an empty response are not
 * here: the site may have read the form before they happened.
 */
const SITE_UNREACHABLE_ERROR =
  /ERR_(?:CONNECTION_REFUSED|NAME_NOT_RESOLVED|NAME_RESOLUTION_FAILED|ADDRESS_UNREACHABLE)\b/;

export function isSiteUnreachableError(errorText: string | undefined): boolean {
  return (
    typeof errorText === "string" && SITE_UNREACHABLE_ERROR.test(errorText)
  );
}

function blockedResult(input: {
  reason: ApplicationFinalActionBlockReason;
  observation: ApplicationFormObservation | null;
  control?: ApplicationFinalControl | null;
  facts: ApplicationExternalActionFacts;
}): ApplicationFinalActionResult {
  return {
    outcome: "not_submitted",
    reason: input.reason,
    observation: input.observation,
    control: input.control ?? null,
    facts: input.facts,
  };
}

const pageExecutionLocks = new WeakMap<object, Promise<void>>();
const pageActionKeys = new WeakMap<object, Set<string>>();

function actionKey(
  observation: SubmissionObservationIdentity,
  control: SubmissionFinalControlIdentity,
): string {
  return `${observation.id}:${observation.revision}:${observation.digest}:${control.ref}:${control.signature}`;
}

function hasIssuedAction(page: Page, key: string): boolean {
  return pageActionKeys.get(page)?.has(key) ?? false;
}

function rememberIssuedAction(page: Page, key: string): void {
  const keys = pageActionKeys.get(page) ?? new Set<string>();
  keys.add(key);
  pageActionKeys.set(page, keys);
}

async function withPageExecutionLock<TValue>(
  page: Page,
  operation: () => Promise<TValue>,
): Promise<TValue> {
  const previous = pageExecutionLocks.get(page) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  pageExecutionLocks.set(page, current);
  await previous.catch(() => undefined);
  try {
    return await operation();
  } finally {
    release();
    if (pageExecutionLocks.get(page) === current) {
      pageExecutionLocks.delete(page);
    }
  }
}

/**
 * Observe all visible, enabled form final controls. The result is transient
 * and contains no DOM handles, selectors, credentials, or raw page markup.
 * The send control is read in the task tab the model works in, such as a
 * mail client's Send for an application by email.
 */
export async function observeApplicationForm(
  formPage: Page,
  options?: ObserveApplicationFormOptions,
): Promise<ApplicationFormObservation> {
  const page = activeTaskPage(formPage);
  if (options?.finalActionTargets !== undefined)
    finalActionTargets.set(page, {
      url: page.url(),
      targets: options.finalActionTargets.map((target) => ({ ...target })),
    });
  const raw = await withBrowserReadLiveness(page, () =>
    readRawApplicationFormSnapshot(page),
  );
  const observation = buildObservation(raw);
  nativeActionBindings.set(
    page,
    new Map(
      raw.controls.map((control, index) => [
        observation.controls[index]!.identity.signature,
        {
          query: new URL(control.actionUrl).search,
          method: control.actionMethod,
        },
      ]),
    ),
  );
  return observation;
}

/**
 * Re-observe the exact target and issue one click per call ID. Return page
 * and request facts; the application model records the observed outcome.
 * The press happens in the task tab the model works in.
 */
export async function executeExactlyOneFinalAction(
  formPage: Page,
  input: ExecuteExactlyOneFinalActionInput,
): Promise<ApplicationFinalActionResult> {
  const page = activeTaskPage(formPage);
  const expectedObservation = SubmissionObservationIdentitySchema.parse(
    input.expectedObservation,
  );
  const expectedControl = SubmissionFinalControlIdentitySchema.parse(
    input.expectedControl,
  );

  return withPageExecutionLock(page, async () => {
    const initialPage = readSafePageUrl(page.url());
    const initialFacts = emptyFacts(initialPage);
    if (input.signal?.aborted) {
      return blockedResult({
        reason: "aborted",
        observation: null,
        facts: initialFacts,
      });
    }
    let observation: ApplicationFormObservation;
    try {
      observation = await observeApplicationForm(page);
    } catch {
      return blockedResult({
        reason: "observation_failed",
        observation: null,
        facts: initialFacts,
      });
    }
    const control = observation.controls.find((entry) =>
      sameControlIdentity(entry.identity, expectedControl),
    );
    if (!control)
      return blockedResult({
        reason: "stale_control",
        observation,
        facts: initialFacts,
      });
    if (input.signal?.aborted)
      return blockedResult({
        reason: "aborted",
        observation,
        control,
        facts: initialFacts,
      });
    const key = input.callId ?? actionKey(expectedObservation, expectedControl);
    if (hasIssuedAction(page, key))
      return blockedResult({
        reason: "stale_control",
        observation,
        control,
        facts: initialFacts,
      });
    const targeted = Boolean(finalActionTargets.get(page)?.targets.length);
    const pressed = targeted
      ? actionLocator(page, control.identity.ref)
      : page.locator(APPLICATION_FINAL_CONTROL_SELECTOR).nth(control.ordinal);
    const finalObservation = observation,
      finalControl = control;
    const pageBefore = initialPage;
    rememberIssuedAction(page, key);
    rememberTaskSendPage(formPage, page);
    const press = watchPagePress(page, { applicationSend: true });
    let closing: Promise<void> | undefined;
    const stopAction = () => {
      closing = page.close().catch(() => undefined);
    };
    input.signal?.addEventListener("abort", stopAction, { once: true });
    let readReceipt: (() => Promise<PressReceipt | null>) | null = null;
    let actionCompleted = false,
      actionError: unknown = null;
    try {
      // Listening starts before the press and changes nothing it does.
      if (pressed && !input.signal?.aborted) {
        readReceipt = await armPressReceipt(pressed);
      }
      if (input.signal?.aborted) {
        throw new Error("Aborted");
      }
      if (targeted) {
        const result = await createPlaywrightApplyPageMechanics(
          page,
          input.signal,
        ).clickElement(control.identity.ref);
        if (!result.ok) throw new Error(result.error);
      } else {
        await withNavigationLiveness(
          page,
          (signal) =>
            clickPresent(
              page
                .locator(APPLICATION_FINAL_CONTROL_SELECTOR)
                .nth(control.ordinal),
              signal,
            ),
          input.signal,
        );
      }
      actionCompleted = true;
    } catch (error) {
      actionError = error;
    }
    const privatePage = pageTraceIsPrivate(page);
    let siteMessage = "";
    const pressFacts = await press
      .finish(input.signal)
      .then(async (facts) => {
        if (!privatePage && !input.signal?.aborted) {
          try {
            siteMessage = await withBrowserReadLiveness(
              page,
              () => readVisibleText(page.locator("body")),
              input.signal,
            );
          } catch {
            /* Navigation/read failure is returned as uncertainty. */
          }
        }
        return facts;
      })
      .finally(() => {
        input.signal?.removeEventListener("abort", stopAction);
        return closing;
      });
    const pageAfter = readSafePageUrl(page.url());
    // Whether the click reached the control, and what an embedded form's own
    // frame shows now: the top page's text alone cannot say.
    const receipt = readReceipt
      ? await withBrowserReadLiveness(page, readReceipt, input.signal).catch(
          () => null,
        )
      : null;
    if (!privatePage)
      siteMessage = [
        actionError
          ? describeBrowserError(
              actionError,
              "The control could not be pressed.",
            )
          : "",
        describePressReceipt(receipt, control.label),
        siteMessage,
      ]
        .filter(Boolean)
        .join("\n");
    return {
      outcome: "outcome_uncertain",
      reason: actionError === null ? "action_issued" : "action_error",
      observation: finalObservation,
      control: finalControl,
      facts: {
        actionAttempted: true,
        actionIssued: true,
        actionCompleted,
        pageBefore,
        pageAfter,
        urlChanged:
          pageBefore.origin !== pageAfter.origin ||
          pageBefore.safePath !== pageAfter.safePath,
        requestsObservedDuringAction: pressFacts.requestsAfterClick.length,
        requestsAfterClick: privatePage ? [] : pressFacts.requestsAfterClick,
      },
      ...(siteMessage ? { siteMessage } : {}),
    };
  });
}
