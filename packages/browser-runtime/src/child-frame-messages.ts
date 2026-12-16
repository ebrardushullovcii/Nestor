import type { RawApplyPageMessage } from "@nestor/contracts";
import type { Page } from "playwright";

export async function readChildFramePageMessages(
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
  return combined.length > 1
    ? combined.sort((a, b) => a.at - b.at)
    : combined;
}
