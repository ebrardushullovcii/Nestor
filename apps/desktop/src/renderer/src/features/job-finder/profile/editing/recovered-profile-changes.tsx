import { Disclosure } from "@renderer/components/ui/disclosure";
import type { ProfileEditsDraft } from "@nestor/contracts";
import type { DraftRecordEdits } from "./recovered-profile-patch";

const labels: Record<string, string> = {
  experiences: "Work history",
  spokenLanguages: "Languages",
  proofBank: "Evidence",
  employmentTypes: "Hours",
};

const label = (key: string) =>
  labels[key] ??
  key
    .split(".")
    .map((part) => {
      const words = part.replace(/([a-z])([A-Z])/gu, "$1 $2").toLowerCase();
      return words.charAt(0).toUpperCase() + words.slice(1);
    })
    .join(" · ");

const value = (item: unknown): string => {
  if (Array.isArray(item))
    return item
      .filter((part: unknown): part is string => typeof part === "string")
      .join(", ");
  if (item === null || item === undefined) return "Cleared";
  return typeof item === "string" ||
    typeof item === "number" ||
    typeof item === "boolean"
    ? String(item)
    : "Updated";
};

export function RecoveredProfileChanges({
  edits,
  recordEdits,
}: {
  edits: ProfileEditsDraft["edits"];
  recordEdits: DraftRecordEdits;
}) {
  const rows = [
    ...Object.entries({
      ...edits.profile?.fields,
      ...edits.profile?.lists,
    }).map(([key, item]) => [`Profile · ${key}`, item] as const),
    ...Object.entries({ ...edits.goals?.fields, ...edits.goals?.lists }).map(
      ([key, item]) => [`Preferences · ${key}`, item] as const,
    ),
  ];

  return (
    <Disclosure summary="Review kept changes">
      <ul>
        {rows.map(([key, item]) => (
          <li key={key}>
            {label(key)}: {value(item)}
          </li>
        ))}
        {recordEdits.map(({ row, fields }) => (
          <li key={`${row.collection}:${row.record.id}`}>
            {label(row.collection)}:{" "}
            {Object.entries(fields)
              .map(([key, item]) => `${label(key)}: ${value(item)}`)
              .join(" · ")}
          </li>
        ))}
        {edits.remove.map((row) => (
          <li key={`${row.collection}:${row.id}`}>
            Remove one {label(row.collection)} record
          </li>
        ))}
        {edits.workPermissions ? (
          <li>
            Work permissions:{" "}
            {edits.workPermissions
              .map((row) => `${row.country}: ${row.conditions}`)
              .join("; ")}
          </li>
        ) : null}
      </ul>
    </Disclosure>
  );
}
