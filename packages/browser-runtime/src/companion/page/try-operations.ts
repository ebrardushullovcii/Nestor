import type {
  ApplyNavigationResult,
  ApplyWriteResult,
} from "@nestor/contracts";
import type { TabGroup } from "./tab-group";

export const success = (observedValue = ""): ApplyWriteResult => ({
  ok: true,
  observedValue,
});

export function failure(error: unknown) {
  return {
    ok: false as const,
    error:
      error instanceof Error
        ? error.message
        : "This page operation could not finish.",
  };
}

export async function tryWrite(
  group: TabGroup,
  operation: () => Promise<ApplyWriteResult>,
): Promise<ApplyWriteResult> {
  try {
    group.active.check();
    return await operation();
  } catch (error) {
    return failure(error);
  }
}

export async function tryNavigation(
  group: TabGroup,
  operation: () => Promise<void>,
): Promise<ApplyNavigationResult> {
  try {
    group.active.check();
    await operation();
    await group.active.quiet();
    return { ok: true, url: await group.active.currentUrl() };
  } catch (error) {
    return failure(error);
  }
}

export function navigateTo(
  group: TabGroup,
  url: string,
): Promise<ApplyNavigationResult> {
  return tryNavigation(group, async () => {
    const result = await group.active.send<{ errorText?: string }>(
      "Page.navigate",
      { url },
    );
    if (result.errorText) throw new Error(result.errorText);
  });
}
