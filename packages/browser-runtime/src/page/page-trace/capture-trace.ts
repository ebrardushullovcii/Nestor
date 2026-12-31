import type { Page } from "playwright";
import { readVisibleText } from "../visible-page-text";
import { withBrowserReadLiveness } from "../browser-read-liveness";
import {
  runTraceEnabled,
  traceArtifact,
  traceEvent,
} from "@nestor/core/run-trace";
import {
  activeSecretWrites,
  SECRET_WRITE_ACTIONS,
  pageTraceIsPrivate,
} from "./trace-privacy";
import { bindings } from "./trace-bindings";
import { verificationInputMasks } from "./verification-inputs";
import { secretFieldMasks, captureMaskedPageImage } from "./masked-image";
import {
  type TracePrivacy,
  readTracePrivacy,
  readChildFrameTexts,
  hasSecretInShownInput,
  watchForPassingSecret,
} from "./shown-secrets";

/** Captures the supplied Page, never a last/active tab chosen by URL. */
export function tracePage(
  page: Page,
  action: string,
  bytes?: Uint8Array,
): Promise<void> {
  // Recording must never hold the browser action or its result. In particular,
  // a navigating page or a stalled native capture must not stop the model.
  void capturePageTrace(page, action, bytes).catch(() => undefined);
  return Promise.resolve();
}

interface TracedPage {
  text: string;
  image: Uint8Array | null;
}

/**
 * The page's text and picture. Secrets remain masked in all frames, and the
 * picture is left out when one may show. Null when the page became private.
 * Text collection never reads input values.
 */
async function readTracedPage(
  page: Page,
  privacy: TracePrivacy,
  started: number,
  omitImage: boolean,
  bytes?: Uint8Array,
): Promise<TracedPage | null> {
  const { redact, checkChildFrames } = privacy;
  const hidesSomething = (text: string) => redact(text) !== text;
  const childFrames = () =>
    checkChildFrames
      ? readChildFrameTexts(page)
      : Promise.resolve({ texts: [], unreadable: false });
  if (pageTraceIsPrivate(page) || (await verificationInputMasks(page)).length)
    return null;
  const secretInInputBefore = await hasSecretInShownInput(page, privacy);
  const beforeText = checkChildFrames
    ? await readVisibleText(page.locator("body"))
    : "";
  const beforeChild = await childFrames();
  const secretBefore =
    secretInInputBefore ||
    beforeChild.unreadable ||
    hidesSomething(beforeText) ||
    beforeChild.texts.some(hidesSomething);
  const masks = await secretFieldMasks(page);
  const skipImage = omitImage || secretBefore;
  const stopWatch = skipImage
    ? () => Promise.resolve(false)
    : await watchForPassingSecret(page, privacy, started);
  let image: Uint8Array | null = null;
  let passingSecret = false;
  try {
    image = skipImage
      ? null
      : bytes && !masks.sensitive
        ? bytes
        : await captureMaskedPageImage(page, masks);
  } finally {
    passingSecret = await stopWatch();
  }
  const text = await readVisibleText(page.locator("body"));
  const afterChild = await childFrames();
  if ((await verificationInputMasks(page)).length) return null;
  const secretInInputAfter = await hasSecretInShownInput(page, privacy);
  // Every text is judged again here: a secret may have become known meanwhile.
  const secretShown =
    secretBefore ||
    passingSecret ||
    secretInInputAfter ||
    afterChild.unreadable ||
    [beforeText, text, ...beforeChild.texts, ...afterChild.texts].some(
      hidesSomething,
    );
  // Text can be redacted by value, but an image of an echoed/typed code cannot.
  return { text, image: secretShown ? null : image };
}

async function capturePageTrace(
  page: Page,
  action: string,
  bytes?: Uint8Array,
): Promise<void> {
  if (!runTraceEnabled()) return;
  const applicationKey = bindings.get(page) ?? null;
  const omitSnapshot = () =>
    traceEvent("page_snapshot", {
      applicationKey,
      action,
      shot: null,
      omitted: "verification privacy",
    });
  if (pageTraceIsPrivate(page)) return omitSnapshot();
  try {
    const started = Date.now();
    const privacy = readTracePrivacy(page);
    const omitImage =
      (activeSecretWrites.get(page) ?? 0) > 0 ||
      (privacy.hasActiveSecrets &&
        (SECRET_WRITE_ACTIONS.has(action) || bytes !== undefined));
    const traced = await withBrowserReadLiveness(page, () =>
      readTracedPage(page, privacy, started, omitImage, bytes),
    );
    if (pageTraceIsPrivate(page) || !traced) return omitSnapshot();
    const { text, image } = traced;
    const visibleText = privacy.redact(text);
    traceEvent("page_snapshot", {
      ...(applicationKey ? { applicationKey } : {}),
      action,
      shot:
        image && text === visibleText
          ? traceArtifact("shots", image, "png")
          : null,
      url: privacy.redact(page.url()),
      visibleText,
      captureMs: Date.now() - started,
    });
  } catch (error) {
    if (pageTraceIsPrivate(page)) return omitSnapshot();
    traceEvent("page_snapshot_error", { applicationKey, action, error });
  }
}

/** Final evidence is collected after the outcome and before this exact tab closes. */
export async function traceFinalPage(page: Page): Promise<void> {
  if (runTraceEnabled()) await capturePageTrace(page, "final_outcome");
}
