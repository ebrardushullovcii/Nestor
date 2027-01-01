import {
  APPLY_CONTROL_SELECTOR,
  APPLY_LISTBOX_TRIGGER_SELECTOR,
  type RawApplyClickable,
  type RawApplyPlacement,
  type RawApplyAction,
  type RawApplyLink,
  type RawApplyPage,
} from "@nestor/contracts";
import type { Frame, Page } from "playwright";
import {
  readVisibleFrameMetadata,
  safeFrameOriginOf,
  summarizeEmbeddedFrames,
} from "../../page/apply-embedded-frames";
import { isVisibleFrame } from "../../page/visible-page-text";
import { controlSnapshot } from "../../page/page-control-refs";
import {
  APPLY_ACTION_SELECTOR,
  APPLY_LINK_SELECTOR,
  APPLY_CLICKABLE_SELECTOR,
  APPLY_PAGE_SELECTORS,
} from "./selectors";
import { collectApplyDocumentSnapshot } from "./collect-document-snapshot";
import { readApplySummaryRows } from "./summary-rows";
import { readApplyPlacements } from "../actions/placements";
import { enrichObservedControls } from "./observed-controls";

/**
 * Reads same-origin and cross-origin child frames through Playwright's frame
 * handles. Frame elements get explicit refs (`f0c1`, `f0a2`, …), so a later
 * tool call reaches the same frame instead of accidentally addressing a
 * similarly positioned element in the top document. Also records factual
 * geometry and DOM readability metadata for visible embedded frames so
 * cross-origin / zero-control iframes are never invisible in observations.
 */
export async function includeChildFrameContent(
  page: Page,
  root: RawApplyPage,
): Promise<RawApplyPage> {
  const frames = page.frames().filter((frame) => frame !== page.mainFrame());
  if (frames.length === 0) return root;

  const rootOrigin = safeFrameOriginOf(root.url);
  const results = await Promise.all(
    frames.map(async (frame, index) => {
      const [meta, snapshot] = await Promise.all([
        readVisibleFrameMetadata(frame, rootOrigin),
        readApplyFrame(frame, index),
      ]);
      return { meta, snapshot };
    }),
  );
  const readable = results
    .map((item) => item.snapshot)
    .filter(
      (snapshot): snapshot is NonNullable<typeof snapshot> => snapshot !== null,
    );
  const embeddedFrames = summarizeEmbeddedFrames(results);
  if (readable.length === 0 && embeddedFrames.length === 0) return root;

  return {
    ...root,
    ...(embeddedFrames.length > 0 ? { embeddedFrames } : {}),
    bodyText: [root.bodyText, ...readable.map((item) => item.bodyText)]
      .filter(Boolean)
      .join("\n\n"),
    controls: [...root.controls, ...readable.flatMap((item) => item.controls)],
    actions: [...root.actions, ...readable.flatMap((item) => item.actions)],
    links: [...root.links, ...readable.flatMap((item) => item.links)],
    clickables: [
      ...root.clickables,
      ...readable.flatMap((item) => item.clickables),
    ],
    headings: [...root.headings, ...readable.flatMap((item) => item.headings)],
    validationErrors: [
      ...root.validationErrors,
      ...readable.flatMap((item) => item.validationErrors),
    ],
    ...(root.summaryRows?.length ||
    readable.some((item) => item.summaryRows.length)
      ? {
          summaryRows: [
            ...(root.summaryRows ?? []),
            ...readable.flatMap((item) => item.summaryRows),
          ],
        }
      : {}),
  };
}

async function readApplyFrame(frame: Frame, frameIndex: number) {
  try {
    if (!(await isVisibleFrame(frame))) return null;
    const owner = () => {
      try {
        const url = new URL(frame.url());
        return url.origin === "null" || url.username || url.password
          ? { origin: "null", pathname: "" }
          : { origin: url.origin, pathname: url.pathname };
      } catch {
        return { origin: "null", pathname: "" };
      }
    };
    const frameOwner = owner();
    const snapshot = {
      locator: (selector: string, kind: "c" | "a" | "l" | "e") =>
        controlSnapshot(frame, frame.locator(selector), { [kind]: selector }),
    };
    const [
      { controls, headings, validationErrors, bodyText },
      unplacedActions,
      links,
      unplacedClickables,
      actionPlacements,
      clickablePlacements,
      summaryRows,
    ] = await Promise.all([
      controlSnapshot(
        frame,
        frame.locator(
          [
            APPLY_CONTROL_SELECTOR,
            APPLY_PAGE_SELECTORS.headings,
            APPLY_PAGE_SELECTORS.validationErrors,
          ].join(", "),
        ),
        { c: APPLY_CONTROL_SELECTOR },
      ).evaluateAll(collectApplyDocumentSnapshot, {
        ...APPLY_PAGE_SELECTORS,
        controlRefPrefix: `f${frameIndex}`,
      }),
      snapshot.locator(APPLY_ACTION_SELECTOR, "a").evaluateAll(
        (elements, prefix): RawApplyAction[] =>
          elements.map((element, index) => {
            const html = element as HTMLElement;
            const input = element instanceof HTMLInputElement ? element : null;
            const button =
              element instanceof HTMLButtonElement ? element : null;
            const actionElement = input ?? button;
            const form = actionElement?.form ?? null;
            const style = window.getComputedStyle(html);
            return {
              ref: `${prefix}a${index}`,
              index,
              role: element.getAttribute("role")?.toLowerCase() ?? "",
              ...(element.hasAttribute("aria-pressed")
                ? { pressed: element.getAttribute("aria-pressed") === "true" }
                : {}),
              label:
                element.getAttribute("aria-label")?.trim() ||
                input?.value.trim() ||
                (html.innerText ?? html.textContent ?? "").trim(),
              visible:
                style.display !== "none" &&
                style.visibility !== "hidden" &&
                style.opacity !== "0" &&
                html.getClientRects().length > 0,
              disabled:
                Boolean(input?.disabled ?? button?.disabled) ||
                element.getAttribute("aria-disabled") === "true",
              ...(form
                ? {
                    formAction: (() => {
                      const declared = actionElement?.hasAttribute("formaction")
                        ? actionElement.formAction
                        : form.getAttribute("action");
                      const fallback =
                        window.location.protocol === "http:" ||
                        window.location.protocol === "https:"
                          ? `${window.location.origin}${window.location.pathname}${window.location.search}`
                          : window.location.href;
                      try {
                        return new URL(
                          declared || fallback,
                          document.baseURI,
                        ).toString();
                      } catch {
                        return form.action || fallback;
                      }
                    })(),
                    formMethod: (
                      (actionElement?.hasAttribute("formmethod")
                        ? actionElement.formMethod
                        : form.getAttribute("method")) || "GET"
                    ).toUpperCase(),
                    submitsForm:
                      button?.type === "submit" ||
                      input?.type === "submit" ||
                      input?.type === "image",
                  }
                : {}),
            };
          }),
        `f${frameIndex}`,
      ),
      // Links and other pressables are read as the top page reads them: one
      // that cannot be read leaves the frame's fields and buttons in place.
      snapshot
        .locator(APPLY_LINK_SELECTOR, "l")
        .evaluateAll((elements, prefix): RawApplyLink[] => {
          return elements.map((element, index) => {
            const html = element as HTMLElement;
            const anchor =
              element instanceof HTMLAnchorElement ? element : null;
            const style = window.getComputedStyle(html);
            const rect = html.getBoundingClientRect();
            return {
              ref: `${prefix}l${index}`,
              index,
              label:
                element.getAttribute("aria-label")?.trim() ||
                (html.innerText ?? html.textContent ?? "").trim() ||
                element.getAttribute("title")?.trim() ||
                "",
              href: anchor?.href || element.getAttribute("href") || "",
              target: anchor?.target.trim() ?? "",
              visible:
                style.display !== "none" &&
                style.visibility !== "hidden" &&
                style.opacity !== "0" &&
                html.getClientRects().length > 0,
              topOffset: Math.round(rect.top + window.scrollY),
            };
          });
        }, `f${frameIndex}`)
        .catch(() => [] as RawApplyLink[]),
      snapshot
        .locator(APPLY_CLICKABLE_SELECTOR, "e")
        .evaluateAll(
          (elements, [prefix, owned, controlSelector]): RawApplyClickable[] => {
            return elements.flatMap((element, index) => {
              // A button already has its own ref, with its form's action:
              // neither it nor anything inside it (a label span, an icon),
              // across shadow roots, is a second name to press it under.
              for (
                let node: Element | null = element;
                node;
                node =
                  node.parentElement ??
                  (node.getRootNode() instanceof ShadowRoot
                    ? (node.getRootNode() as ShadowRoot).host
                    : null)
              )
                if (node.matches(owned)) return [];
              const html = element as HTMLElement;
              const style = window.getComputedStyle(html);
              // A plain <label for="..."> pointing to an already-visible
              // non-toggle, non-file control only focuses that control, which
              // already has its own cN handle. Keep labels for checkboxes,
              // radios, file inputs, hidden controls, and interactive labels.
              if (
                element instanceof HTMLLabelElement &&
                !element.hasAttribute("onclick") &&
                !element.hasAttribute("role") &&
                !element.hasAttribute("tabindex") &&
                !element.hasAttribute("data-testid") &&
                !element.matches(
                  "[data-dropzone], [data-drop], [aria-dropeffect], [ondrop], [class*='dropzone' i], [class*='card'], [class*='tile']",
                )
              ) {
                const control = element.control;
                if (
                  control instanceof HTMLElement &&
                  !(
                    control instanceof HTMLInputElement &&
                    (control.type === "checkbox" ||
                      control.type === "radio" ||
                      control.type === "file" ||
                      control.type === "hidden")
                  ) &&
                  control.matches(controlSelector)
                ) {
                  const controlStyle = window.getComputedStyle(control);
                  if (
                    controlStyle.display !== "none" &&
                    controlStyle.visibility !== "hidden" &&
                    controlStyle.opacity !== "0" &&
                    control.getClientRects().length > 0
                  ) {
                    return [];
                  }
                }
              }
              const label =
                element.getAttribute("aria-label")?.trim() ||
                (html.innerText ?? html.textContent ?? "").trim() ||
                element.getAttribute("title")?.trim() ||
                "";
              if (!label) return [];
              return [
                {
                  ref: `${prefix}e${index}`,
                  index,
                  label,
                  role: element.getAttribute("role")?.toLowerCase() ?? "",
                  tagName: element.tagName.toLowerCase(),
                  disabled:
                    (element instanceof HTMLButtonElement &&
                      element.disabled) ||
                    element.getAttribute("aria-disabled") === "true",
                  visible:
                    style.display !== "none" &&
                    style.visibility !== "hidden" &&
                    style.opacity !== "0" &&
                    html.getClientRects().length > 0,
                  topOffset: 0,
                },
              ];
            });
          },
          [
            `f${frameIndex}`,
            `${APPLY_ACTION_SELECTOR}, ${APPLY_LISTBOX_TRIGGER_SELECTOR}`,
            APPLY_CONTROL_SELECTOR,
          ] as const,
        )
        .catch(() => [] as RawApplyClickable[]),
      // Where each sits is extra: a frame that will not say still reads.
      frame
        .locator(APPLY_ACTION_SELECTOR)
        .evaluateAll(readApplyPlacements)
        .catch(() => [] as RawApplyPlacement[]),
      frame
        .locator(APPLY_CLICKABLE_SELECTOR)
        .evaluateAll(readApplyPlacements)
        .catch(() => [] as RawApplyPlacement[]),
      frame
        .locator("dl")
        .evaluateAll(readApplySummaryRows)
        .catch(() => [] as { label: string; value: string }[]),
    ]);
    const currentOwner = owner();
    if (
      currentOwner.origin !== frameOwner.origin ||
      currentOwner.pathname !== frameOwner.pathname
    )
      return null;
    const enrichedControls = await enrichObservedControls(frame, controls);
    const actions = unplacedActions.map((action) => ({
      ...action,
      frame: frameOwner,
      ...actionPlacements[action.index],
    }));
    const clickables = unplacedClickables.map((clickable) => ({
      ...clickable,
      frame: frameOwner,
      ...clickablePlacements[clickable.index],
    }));
    return {
      controls: enrichedControls.map((control) => ({
        ...control,
        frame: frameOwner,
      })),
      actions,
      links: links.map((link) => ({ ...link, frame: frameOwner })),
      clickables,
      headings,
      bodyText,
      validationErrors,
      summaryRows: summaryRows.map((row) => ({ ...row, frame: frameOwner })),
    };
  } catch {
    return null;
  }
}
