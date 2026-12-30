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
  const details = [
    { label: "Name", value: displayName },
    { label: "Headline", value: headline },
    { label: "Location", value: location },
    { label: "Experience", value: experienceLabel },
  ];

  return (
    <aside className="grid min-w-0 gap-4 self-start rounded-(--radius-panel) bg-(--surface-well) p-4">
      <div className="grid gap-2">
        <h3 className="text-base font-semibold text-(--text-headline)">
          {hasImportedResume ? "Imported details" : "Profile details"}
        </h3>
        <p className="text-(length:--text-description) leading-5 text-foreground-muted">
          {hasImportedResume
            ? "Use the Profile tabs to review or update these details from your resume."
            : "Use the Profile tabs to add or update these details."}
        </p>
      </div>
      <dl className="grid gap-x-4 gap-y-3 sm:grid-cols-2 xl:grid-cols-1">
        {details.map(({ label, value }) => (
          <div className="min-w-0" key={label}>
            <dt className="text-(length:--text-field-label) text-foreground-muted">
              {label}
            </dt>
            <dd className="mt-1 text-base font-semibold text-(--text-headline) [overflow-wrap:anywhere]">
              {value}
            </dd>
          </div>
        ))}
      </dl>
    </aside>
  );
}
