import { withNavigationLiveness } from "../../page/browser-navigation";
import { selectNativeFile } from "../native-file-selection";
import type { ApplyUploadFile } from "@nestor/contracts";
import type {
  ElementHandle,
  FileChooser,
  Frame,
  JSHandle,
  Locator,
  Page,
} from "playwright";
import {
  type AttachFileOutcome,
  resolveFirstElementHandle,
  readPostInputState,
  outcomeOf,
} from "./input-state";

const CHOOSER_EVENT_WAIT_MS = 2_000;

type ChooserOwnership =
  | { kind: "nativeInput"; input: Locator }
  | { kind: "customTrigger"; trigger: Locator }
  | { kind: "closedShadow" };

/** Runs in the page: whether the chooser that opened is the pressed control's own. */
function chooserBelongsToTarget({
  chooser: node,
  mode,
  target,
  preExisting,
}: {
  chooser: Node;
  mode: ChooserOwnership["kind"];
  target: Element | null;
  preExisting: Element[] | null;
}): boolean {
  if (!node.isConnected) return true;
  const existing = preExisting ?? [];
  // Dynamically created input (even if appended temporarily to body)
  // or an input inside a closed shadow root was not in the open-DOM snapshot.
  if (!existing.includes(node as Element)) return true;
  if (mode === "closedShadow") return false;
  if (!target) return false;
  if (mode === "nativeInput") {
    return node === target;
  }
  const parentOf = (el: Element): Element | null =>
    el.parentElement ??
    (el.getRootNode() instanceof ShadowRoot
      ? (el.getRootNode() as ShadowRoot).host
      : null);
  const deepQueryAll = (
    root: Element | Document | ShadowRoot,
    selector: string,
  ): Element[] => {
    const out: Element[] = [];
    const seen = new WeakSet<Node>();
    const walk = (scope: Element | Document | ShadowRoot) => {
      if (seen.has(scope)) return;
      seen.add(scope);
      for (const el of Array.from(scope.querySelectorAll(selector))) {
        out.push(el);
      }
      for (const el of Array.from(scope.querySelectorAll("*"))) {
        if (el.shadowRoot) walk(el.shadowRoot);
      }
    };
    if (root instanceof Element && root.shadowRoot) {
      walk(root.shadowRoot);
    }
    walk(root);
    return out;
  };
  if (target instanceof HTMLLabelElement && target.control === node) {
    return true;
  }
  // A flat form can put a custom trigger and its hidden input
  // directly beside each other, without a field wrapper.
  if (
    target.nextElementSibling === node ||
    target.previousElementSibling === node
  )
    return true;
  const root = target.getRootNode();
  if (
    node instanceof Element &&
    node.id &&
    (root instanceof Document || root instanceof ShadowRoot)
  ) {
    for (const attr of ["aria-controls", "aria-owns"]) {
      const ids = (target.getAttribute(attr) ?? "")
        .split(/\s+/u)
        .filter(Boolean);
      if (ids.includes(node.id)) return true;
    }
  }
  if (
    target instanceof Element &&
    deepQueryAll(target, 'input[type="file"]').includes(node as Element)
  ) {
    return true;
  }
  if (target instanceof Element) {
    for (
      let box = parentOf(target), depth = 0;
      box && depth < 8;
      box = parentOf(box), depth += 1
    ) {
      if (box.matches("form, body, main")) break;
      const fields = deepQueryAll(box, "input, select, textarea").filter(
        (field) =>
          !(field instanceof HTMLInputElement && field.type === "hidden"),
      );
      const fileInputs = fields.filter(
        (field) => field instanceof HTMLInputElement && field.type === "file",
      );
      if (fields.length > fileInputs.length || fileInputs.length > 1) {
        break;
      }
      if (fileInputs.length === 1 && fileInputs[0] === node) {
        return true;
      }
    }
  }
  return false;
}

/** Runs in the page: every file input that is on the page now, open shadow roots included. */
function listFileInputs(): Element[] {
  const out: Element[] = [];
  const seen = new WeakSet<Node>();
  const walk = (scope: Document | Element | ShadowRoot) => {
    if (seen.has(scope)) return;
    seen.add(scope);
    for (const el of Array.from(scope.querySelectorAll('input[type="file"]'))) {
      out.push(el);
    }
    for (const el of Array.from(scope.querySelectorAll("*"))) {
      if (el.shadowRoot) walk(el.shadowRoot);
    }
  };
  walk(document);
  return out;
}

/** Waits a short moment for the browser's file chooser after a press. */
async function nextChooser(
  choosing: Promise<FileChooser>,
): Promise<FileChooser> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const chooser = await Promise.race([
    choosing,
    new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), CHOOSER_EVENT_WAIT_MS);
    }),
  ]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
  if (!chooser) {
    throw new Error("Clicking this control did not open a file chooser.");
  }
  return chooser;
}

interface PressedControl {
  mode: ChooserOwnership["kind"];
  frame: Frame | null;
  target: ElementHandle<Element> | null;
  preExisting: JSHandle<Element[]> | null;
}

/** What was on the page before the press, to tell this control's chooser from another field's. */
async function readPressedControl(
  page: Page,
  ownership: ChooserOwnership,
): Promise<PressedControl> {
  const locator =
    ownership.kind === "nativeInput"
      ? ownership.input
      : ownership.kind === "customTrigger"
        ? ownership.trigger
        : null;
  const target = locator ? await resolveFirstElementHandle(locator) : null;
  const frame = target
    ? await target.ownerFrame().catch(() => null)
    : locator
      ? null
      : page.mainFrame();
  // Snapshot pre-existing connected file inputs in this frame's main world so
  // the later check can safely receive them alongside the chooser's element
  // and the target in the same execution context.
  const preExisting = frame
    ? await frame.evaluateHandle(listFileInputs).catch(() => null)
    : null;
  return { mode: ownership.kind, frame, target, preExisting };
}

async function ownsChooser(
  { mode, frame, target, preExisting }: PressedControl,
  chooser: ElementHandle<Node>,
): Promise<boolean> {
  const disconnected = await chooser
    .evaluate((node) => !node.isConnected)
    .catch(() => false);
  if (disconnected) return true;
  const chooserFrame = await chooser.ownerFrame().catch(() => null);
  if (!frame || chooserFrame !== frame) return false;
  return frame
    .evaluate(chooserBelongsToTarget, { chooser, mode, target, preExisting })
    .catch(() => false);
}

export async function waitForFileChooserOnTrigger(
  page: Page,
  triggerClick: () => Promise<void>,
  file: ApplyUploadFile,
  ownership: ChooserOwnership,
): Promise<AttachFileOutcome> {
  // Snapshot pre-existing connected file inputs before clicking so dynamically
  // created programmatic inputs stay allowed while pre-existing sibling inputs
  // (for example a Cover Letter input opened by a Resume trigger) are rejected.
  const pressed = await readPressedControl(page, ownership);
  // Register before clicking and detach even when the page goes silent.
  let receive!: (chooser: FileChooser) => void;
  const choosing = new Promise<FileChooser>((resolve) => {
    receive = resolve;
  });
  page.on("filechooser", receive);
  try {
    let outcome: AttachFileOutcome = { methodUsed: "chooser" };
    await withNavigationLiveness(page, async () => {
      await triggerClick();
      const chooser = await nextChooser(choosing);
      const chooserElement = chooser.element();
      if (!(await ownsChooser(pressed, chooserElement))) {
        throw new Error(
          ownership.kind === "nativeInput"
            ? "The field did not open its own file chooser."
            : "This control opened a file chooser for a different field.",
        );
      }
      await selectNativeFile(page, chooser, file);
      outcome = outcomeOf(
        "chooser",
        await readPostInputState(chooserElement, file.name),
      );
    });
    return outcome;
  } finally {
    page.off("filechooser", receive);
    await pressed.target?.dispose().catch(() => undefined);
    await pressed.preExisting?.dispose().catch(() => undefined);
  }
}

/** Attach a file through a closed-shadow clickable trigger via its file chooser. */
export async function attachFileViaClosedShadowTrigger(
  page: Page,
  triggerClick: () => Promise<{ ok: boolean; error?: string }>,
  file: ApplyUploadFile,
): Promise<AttachFileOutcome> {
  return waitForFileChooserOnTrigger(
    page,
    async () => {
      const clicked = await triggerClick();
      if (!clicked.ok) {
        throw new Error(clicked.error || "The control could not be clicked.");
      }
    },
    file,
    { kind: "closedShadow" },
  );
}
