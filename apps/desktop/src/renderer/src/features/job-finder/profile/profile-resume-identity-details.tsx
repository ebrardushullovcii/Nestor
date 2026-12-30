export function ProfileResumeIdentityDetails({
  hasImportedResume,
  displayName,
  headline,
  location,
  experienceLabel,
}: {
  hasImportedResume: boolean;
  displayName: string;
  headline: string;
  location: string;
  experienceLabel: string;
}) {
  return (
    <aside className="grid gap-3 self-start rounded-(--radius-panel) border border-(--surface-panel-border) bg-(--surface-overlay-strong) p-4">
      <div className="grid gap-1">
        <p className="text-(length:--text-eyebrow) font-medium tracking-(--tracking-mono) text-foreground-muted">
          {hasImportedResume ? "Imported details" : "Profile details"}
        </p>
        <p className="text-(length:--text-description) leading-6 text-foreground-muted">
          {hasImportedResume
            ? "These details came from your resume. Use the tabs to confirm them and fix anything that needs a closer look."
            : "These are the details currently saved in your profile. Use the tabs to add or update them."}
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-1">
        <div className="rounded-(--radius-field) border border-(--surface-well-border) bg-(--surface-well) p-4">
          <span className="text-(length:--text-eyebrow) font-medium tracking-(--tracking-mono) text-foreground-muted">
            Name
          </span>
          <strong className="mt-2 block text-base text-(--text-headline)">
            {displayName}
          </strong>
        </div>
        <div className="rounded-(--radius-field) border border-(--surface-well-border) bg-(--surface-well) p-4">
          <span className="text-(length:--text-eyebrow) font-medium tracking-(--tracking-mono) text-foreground-muted">
            Headline
          </span>
          <strong className="mt-2 block text-base text-(--text-headline)">
            {headline}
          </strong>
        </div>
        <div className="rounded-(--radius-field) border border-(--surface-well-border) bg-(--surface-well) p-4">
          <span className="text-(length:--text-eyebrow) font-medium tracking-(--tracking-mono) text-foreground-muted">
            Location
          </span>
          <strong className="mt-2 block text-base text-(--text-headline)">
            {location}
          </strong>
        </div>
        <div className="rounded-(--radius-field) border border-(--surface-well-border) bg-(--surface-well) p-4">
          <span className="text-(length:--text-eyebrow) font-medium tracking-(--tracking-mono) text-foreground-muted">
            Experience
          </span>
          <strong className="mt-2 block text-base text-(--text-headline)">
            {experienceLabel}
          </strong>
        </div>
      </div>
    </aside>
  );
}
