import {
  isVerificationCodeControl,
  type RawApplyPage,
  type RawApplyPageMessage,
  describeBrowserError,
  isPageReplacedError,
} from "@nestor/contracts";
import {
  rememberVerificationSecret,
  setVerificationPagePrivate,
} from "@nestor/core/run-trace";
import { withBrowserReadLiveness } from "../../page/browser-read-liveness";

import { watchPageSelfLimits } from "../../pacing/self-limit-page";
import type { Page } from "playwright";

import {
  controlRefFrame,
  hasBoundControlRefs,
} from "../../page/page-control-refs";
import { withAttachmentUploadOutcomes } from "../../attachments/attachment-upload-ledger";

import { CLOSED_SHADOW_SELECTOR } from "./selectors";

import { readFileFieldLabels } from "./file-field-labels";
import { readRawApplyPageOnce } from "./read-main-page";
import { includeChildFrameContent } from "./read-frames";
import { watchAttachmentUploads } from "../../attachments/upload-ledger/watch-uploads";
import { setVerificationTracePage } from "../../page/page-trace/trace-privacy";
import { readClosedShadowControls } from "../../controls/closed-shadow/read-controls";

/**
 * Lets a page that is mid-navigation finish before it is read.
 * Network activity keeps the existing idle clock alive.
 */
async function settlePage(page: Page): Promise<void> {
  await page
    .waitForLoadState("domcontentloaded", { timeout: 0 })
    .catch(() => undefined);
}

async function collectRawApplyPage(page: Page): Promise<RawApplyPage> {
  watchPageSelfLimits(page);
  const counter = mutationCounter(page);
  watchAttachmentUploads(page);
  await settlePage(page);

  const readOnce = async (): Promise<{
    raw: RawApplyPage;
    mainPageMessages: RawApplyPageMessage[];
    closed: Awaited<ReturnType<typeof readClosedShadowControls>>;
  }> => {
    const [mainAndChildren, closed] = await Promise.all([
      (async () => {
        const { raw: mainRaw, mainPageMessages } =
          await readRawApplyPageOnce(page);
        const raw = withAttachmentUploadOutcomes(
          page,
          await includeChildFrameContent(page, mainRaw),
        );
        return { raw, mainPageMessages };
      })(),
      readClosedShadowControls(page, CLOSED_SHADOW_SELECTOR),
    ]);
    return { ...mainAndChildren, closed };
  };

  let collected: Awaited<ReturnType<typeof readOnce>>;
  try {
    collected = await readOnce();
  } catch (error) {
    if (!isPageReplacedError(error)) {
      throw new Error(
        describeBrowserError(error, "The page could not be read."),
      );
    }
    // The page moved on while it was being read. Wait for where it went and
    // read that: a second failure is genuinely the page's, and is said plainly.
    await settlePage(page);
    try {
      collected = await readOnce();
    } catch (retryError) {
      throw new Error(
        describeBrowserError(retryError, "The page could not be read."),
      );
    }
  }

  const { raw, mainPageMessages, closed } = collected;
  raw.clickables.push(...closed.clickables);
  raw.validationErrors.push(...closed.validationErrors);
  if (closed.bodyText)
    raw.bodyText = [raw.bodyText, closed.bodyText].filter(Boolean).join("\n\n");
  // Main-frame file field labels were already collected in the single main
  // snapshot evaluation; only child frames need a separate pass when present.
  const frames = page.frames();
  if (frames.length > 1) {
    await Promise.all(
      frames.slice(1).map(async (frame, childIdx) => {
        const fields = raw.controls.filter(
          (control) =>
            control.inputType === "file" &&
            (controlRefFrame(page, control.ref) === frame ||
              (!hasBoundControlRefs(page) &&
                control.ref?.startsWith(`f${childIdx}c`))),
        );
        if (!fields.length) return;
        const labels = await frame
          .locator("input[type='file']")
          .evaluateAll(readFileFieldLabels)
          .catch(() => []);
        fields.forEach((control, ordinal) => {
          if (labels[ordinal]) control.label = labels[ordinal]!;
        });
      }),
    );
  }
  const pageMessages = await readChildFramePageMessages(page, mainPageMessages);
  return {
    ...raw,
    ...(pageMessages.length ? { pageMessages } : {}),
    networkMutationCount: counter.count,
  };
}

/** Reads use the shared browser connection liveness; navigation is a tool error. */
export async function readRawApplyPage(page: Page): Promise<RawApplyPage> {
  const snapshot = await withBrowserReadLiveness(page, () =>
    collectRawApplyPage(page),
  );
  let visibleCodeInput = false;
  const controls = snapshot.controls.map((control) => {
    if (!isVerificationCodeControl(control)) return control;
    visibleCodeInput ||= control.visible;
    if (control.value.length > 1) rememberVerificationSecret(control.value);
    return {
      ...control,
      value: "",
      secretValuePresent:
        control.secretValuePresent === true || control.value.length > 0,
    };
  });
  setVerificationTracePage(page, visibleCodeInput);
  setVerificationPagePrivate(visibleCodeInput);
  return { ...snapshot, controls };
}

const mutationCounts = new WeakMap<Page, { count: number }>();

function mutationCounter(page: Page): { count: number } {
  let counter = mutationCounts.get(page);
  if (!counter) {
    counter = { count: 0 };
    mutationCounts.set(page, counter);
    const current = counter;
    page.on("request", (request) => {
      if (!["GET", "HEAD", "OPTIONS"].includes(request.method()))
        current.count += 1;
    });
  }
  return counter;
}

async function readChildFramePageMessages(
  page: Page,
  mainMessages: readonly RawApplyPageMessage[],
): Promise<RawApplyPageMessage[]> {
  const childFrames = page
    .frames()
    .filter((frame) => frame !== page.mainFrame());
  if (childFrames.length === 0) {
    return mainMessages.length > 1
      ? [...mainMessages].sort((a, b) => a.at - b.at)
      : [...mainMessages];
  }
  const childLists = await Promise.all(
    childFrames.map((frame) =>
      frame
        .evaluate(
          () =>
            ((window as unknown as Record<string, unknown>)[
              "__nestorPageMessages"
            ] ?? []) as RawApplyPageMessage[],
        )
        .catch(() => [] as RawApplyPageMessage[]),
    ),
  );
  const combined = [...mainMessages, ...childLists.flat()];
  return combined.length > 1 ? combined.sort((a, b) => a.at - b.at) : combined;
}
