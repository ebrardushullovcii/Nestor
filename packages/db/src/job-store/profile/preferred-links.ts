import { normalizePublicLinkUrl } from "@nestor/contracts";

import type { JobStore } from "../shared/store";
import { createProfileItems } from "./profile-values";

const PREFERRED_LINKS = {
  scope: "profile",
  owner: "1",
  field: "applicationIdentity.preferredLinkIds",
};
/** The profile column that holds the one link of a kind. */
const CONTACT_COLUMN: Record<string, ContactColumn | undefined> = {
  portfolio: "portfolio_url",
  website: "personal_website_url",
  linkedin: "linkedin_url",
  github: "github_url",
};
type ContactColumn =
  | "portfolio_url"
  | "personal_website_url"
  | "linkedin_url"
  | "github_url";
interface SavedLink {
  id: string;
  kind: string | null;
  url: string | null;
}

/**
 * Keeps the links the person prefers on applications pointing at saved ones:
 * an ID made up from a link's kind becomes the saved link of that kind, and
 * one that names nothing is dropped.
 */
export function reconcilePreferredLinkIds(
  store: JobStore,
  items = createProfileItems(store),
  options?: { pruneWhenEmpty?: boolean },
): boolean {
  const current = items.values(
    PREFERRED_LINKS.scope,
    PREFERRED_LINKS.owner,
    PREFERRED_LINKS.field,
  );
  if (current.length === 0) return false;
  const saved = store
    .sql("SELECT id, kind, url FROM profile_links ORDER BY seq")
    .all() as unknown as SavedLink[];
  if (saved.length === 0)
    return options?.pruneWhenEmpty ? items.patch(PREFERRED_LINKS, []) : false;
  const savedIds = new Set(saved.map((link) => link.id));
  const linkOfKind = linkOfKindFinder(store, saved);
  const next = new Set<string>();
  for (const id of current) {
    const kind = savedIds.has(id) ? null : kindInMadeUpId(id);
    const resolved = savedIds.has(id) ? id : kind && linkOfKind(kind);
    if (resolved) next.add(resolved);
  }
  const ids = [...next];
  if (
    ids.length === current.length &&
    ids.every((id, index) => id === current[index])
  )
    return false;
  return items.patch(PREFERRED_LINKS, ids);
}

function kindInMadeUpId(id: string): string | null {
  const match =
    /^contact_(portfolio|website)(?:_\d+)?$/iu.exec(id) ??
    /^link_(portfolio|website|linkedin|github)_/iu.exec(id);
  return match ? match[1]!.toLowerCase() : null;
}

/** The saved link with the profile's own address for a kind, or the only one of that kind. */
function linkOfKindFinder(store: JobStore, saved: readonly SavedLink[]) {
  const byUrl = new Map<string, string>();
  const byKind = new Map<string, string[]>();
  for (const link of saved) {
    const url = normalizePublicLinkUrl(link.url ?? "");
    if (url && !byUrl.has(url)) byUrl.set(url, link.id);
    const kind = link.kind?.trim().toLowerCase();
    if (kind) byKind.set(kind, [...(byKind.get(kind) ?? []), link.id]);
  }
  const contact = store
    .sql(
      "SELECT portfolio_url, personal_website_url, linkedin_url, github_url FROM profile WHERE id=1",
    )
    .get() as Record<ContactColumn, string | null> | undefined;
  return (kind: string): string | null => {
    const contactColumn = CONTACT_COLUMN[kind];
    const url = normalizePublicLinkUrl(
      (contactColumn && contact?.[contactColumn]) ?? "",
    );
    const sameUrl = url ? byUrl.get(url) : undefined;
    const sameKind = byKind.get(kind) ?? [];
    return sameUrl ?? (sameKind.length === 1 ? sameKind[0]! : null);
  };
}
