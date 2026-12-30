/**
 * A row's accessible name from its data, parts joined by ", ": "Senior
 * Frontend Engineer, 92, Strong fit, Pine Ledger Co, Berlin, Remote, Strong
 * React and TypeScript match, today". The meta's "·" separators become
 * commas; nothing drawn (a cut place, a hidden age) changes it.
 */
export function rowName(parts: {
  title: string;
  badge?: string | null | undefined;
  meta?: string | null | undefined;
  reason?: string | null | undefined;
  status?: string | null | undefined;
  trailing?: string | null | undefined;
}): string {
  return (
    [
      parts.title,
      parts.badge,
      ...(parts.meta ?? "").split(/\s*·\s*/u),
      parts.reason,
      parts.status,
      parts.trailing,
    ]
      // A part's own closing full stop would read ".," before the next one.
      .map((part) => part?.trim().replace(/\.+$/u, ""))
      .filter(Boolean)
      .join(", ")
  );
}
