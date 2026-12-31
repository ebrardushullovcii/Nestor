function tabOriginKey(url: string): string | null {
  try {
    return `${new URL(url).origin}/`;
  } catch {
    return null;
  }
}

/**
 * The tab a source-access check reads: the parked tab while it is open,
 * otherwise the only open tab on the expected site (none when two share it).
 */
export function resolveSourceAccessProbeTab(
  tabs: ReadonlyArray<{ id: string; url: string }>,
  input: { expectedOrigin: string; tabId?: string | null | undefined },
): string | null {
  if (input.tabId && tabs.some((tab) => tab.id === input.tabId))
    return input.tabId;
  const sameSite = tabs.filter(
    (tab) => tabOriginKey(tab.url) === input.expectedOrigin,
  );
  return sameSite.length === 1 ? sameSite[0]!.id : null;
}
