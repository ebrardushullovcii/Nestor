import { withBrowserReadLiveness } from "../../page/browser-read-liveness";
import type { Page } from "playwright";
import { watchPageSelfLimits } from "../../pacing/self-limit-page";
import { readRawApplyPage } from "../../page-mechanics/observation/read-page";
import { actionLocator } from "../../page-mechanics/actions/locators";
import { evaluatePresent } from "../../controls/present-control/evaluate-present";
import type {
  ApplicationFinalControlKind,
  ApplicationFormObservation,
  ObserveApplicationFormOptions,
} from "../../shared/submission-types";
import {
  type RawApplicationControl,
  type RawApplicationFormSnapshot,
  assertRawApplicationFormSnapshot,
} from "./form-snapshot";
import { buildObservation } from "./observation";
import { finalActionTargets, nativeActionBindings } from "./page-bindings";
import { activeTaskPage } from "../../task-tabs/task-pages";

export const APPLICATION_FINAL_CONTROL_SELECTOR =
  "button, input[type='submit'], input[type='image']";

interface FinalControlQuery {
  selector: string;
  targets: { ordinal: number; label: string }[];
  targetsComplete: boolean;
}

/** Runs in the page: the form's own final controls, with what each one would do. */
function collectFinalControls({
  selector,
  targets,
  targetsComplete,
}: FinalControlQuery) {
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
  const raw: unknown = await page.evaluate(collectFinalControls, {
    selector: APPLICATION_FINAL_CONTROL_SELECTOR,
    targets,
    targetsComplete,
  });
  assertRawApplicationFormSnapshot(raw);
  return raw;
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
