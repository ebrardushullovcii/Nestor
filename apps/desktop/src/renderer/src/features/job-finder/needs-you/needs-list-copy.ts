export const plural = (count: number, one: string, many: string) =>
  `${count.toLocaleString()} ${count === 1 ? one : many}`;

/**
 * Needs you opens on the workbench. A link to one kind or employer, an
 * Assistant view, or `?view=list` opens the full list of items.
 */
/** The empty list's note on what still waits above it, in plain words. */
export function describeWaitingAbove(above: {
  aiAccount: boolean;
  siteSetup: boolean;
  uncertain: boolean;
}): string {
  const later =
    "Questions from forms and site sign-ins also wait here when they come up.";
  if (above.uncertain && !above.aiAccount && !above.siteSetup)
    return `Check the uncertain sends above. ${later}`;
  const parts = [
    above.aiAccount ? "your AI account" : null,
    above.siteSetup ? "job site setup" : null,
    above.uncertain ? "uncertain sends" : null,
  ].filter((part): part is string => part !== null);
  if (!parts.length)
    return "When a form asks something your profile cannot answer, or a site needs you to sign in, it waits here. Applications keep running meanwhile.";
  const listed =
    parts.length === 1
      ? parts[0]!
      : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)!}`;
  return `${listed.charAt(0).toUpperCase()}${listed.slice(1)}, above, ${parts.length > 1 ? "are the only things" : "is the only thing"} waiting on you. ${later}`;
}
