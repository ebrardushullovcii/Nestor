import type { ProfileRecordCollection } from "@nestor/contracts";
import { Input } from "@renderer/components/ui/input";
import { Button } from "@renderer/components/ui/button";
import type { StoredProfile } from "../../workspace/stored-profile-types";
import type { RecordPages } from "./use-profile-record-pages";

export function getProfilePageControls(
  section: string,
  pagesByCollection: RecordPages,
) {
  const {
    experiences,
    education,
    certifications,
    links,
    projects,
    spokenLanguages: languages,
    proofBank: proof,
  } = pagesByCollection;
  return section === "experience"
    ? [{ name: "Work history", page: experiences }]
    : section === "background"
      ? [
          { name: "Education", page: education },
          { name: "Certifications", page: certifications },
          { name: "Links", page: links },
          { name: "Projects", page: projects },
          { name: "Languages", page: languages },
          { name: "Proof", page: proof },
        ]
      : [];
}

type ProfilePageControls = ReturnType<typeof getProfilePageControls>;

export function ProfileRecordPaging({
  pages,
  overview,
  dirty,
  changePage,
}: {
  pages: ProfilePageControls;
  overview: NonNullable<StoredProfile["overview"]>;
  dirty: boolean;
  changePage: (collection: ProfileRecordCollection, change: () => void) => void;
}) {
  return (
    <>
      {pages
        .filter(
          ({ page }) =>
            (overview.counts[page.collection] ?? 0) > 25 ||
            page.text ||
            page.index > 0 ||
            page.error,
        )
        .map(({ name, page }) => (
          <nav
            key={name}
            aria-label={`${name} pages`}
            className="mb-3 flex flex-wrap items-center gap-3 text-sm"
          >
            <strong>{name}</strong>
            <Input
              aria-label={`Filter ${name.toLowerCase()}`}
              className="max-w-64"
              value={page.text}
              disabled={dirty}
              onChange={(event) =>
                changePage(page.collection, () =>
                  page.setText(event.target.value),
                )
              }
            />
            {page.error ? <span role="alert">{page.error}</span> : null}
            <Button
              size="toolbar"
              variant="ghost"
              disabled={dirty || page.loading || page.index === 0}
              onClick={() => changePage(page.collection, page.previous)}
            >
              Previous
            </Button>
            <span>
              {page.total ? page.index * 25 + 1 : 0}–
              {page.index * 25 + page.rows.length} of {page.total}
            </span>
            <Button
              size="toolbar"
              variant="ghost"
              disabled={dirty || page.loading || page.nextCursor === null}
              onClick={() => changePage(page.collection, page.next)}
            >
              Next
            </Button>
            {dirty ? <span>Saving your changes…</span> : null}
          </nav>
        ))}
    </>
  );
}

export function ProfileRecordPageStatus({
  pages,
}: {
  pages: ProfilePageControls;
}) {
  return pages.some(({ page }) => page.loading || page.error) ? (
    <div role="status">
      {pages
        .filter(({ page }) => page.loading || page.error)
        .map(({ name, page }) => (
          <p key={name}>
            {page.error ?? `Loading ${name.toLowerCase()}…`}
            {page.error ? (
              <Button onClick={() => void page.refresh()}>Try again</Button>
            ) : null}
          </p>
        ))}
    </div>
  ) : null;
}
