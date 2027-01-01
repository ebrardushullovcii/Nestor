import type { NeedsYouAnswerGroup } from "@nestor/contracts";
import { useState } from "react";
import { distinctRoleLabels } from "../../../shared/triage-format";

/** Store the exact role IDs shown, so a newly arriving role cannot silently
 * join a company selection between choosing the scope and saving. */
export function useRolePicker({
  roles,
  busy,
  scope,
  restored,
  onPick,
  suggested,
}: {
  roles: NeedsYouAnswerGroup["applications"];
  busy: boolean;
  scope: "role" | "employer" | "selection";
  restored?: number[] | undefined;
  onPick?: (ids: number[]) => void;
  /** Roles to start on when nothing was chosen yet (the asking employer). */
  suggested?: number[] | undefined;
}) {
  const singleRole = scope === "role";
  const [choice, setChoice] = useState(() =>
    restored?.length
      ? restored.join(",")
      : roles.length === 1
        ? String(roles[0]!.id)
        : suggested?.length
          ? suggested.join(",")
          : "",
  );
  const companies = new Map<string, typeof roles>();
  for (const role of roles) {
    const company = role.company;
    const group = companies.get(company) ?? [];
    group.push(role);
    companies.set(company, group);
  }
  const labels = distinctRoleLabels(
    [...companies].flatMap(([company, group]) =>
      group.map((role) => ({
        id: role.id,
        parts: [company || "Unknown company", role.title, role.location],
      })),
    ),
  );
  const options = [...companies].flatMap(([company, group]) => [
    ...(!singleRole && group.length > 1 && company.trim()
      ? [
          {
            label: `${company} · All ${group.length} waiting roles`,
            ids: group.map((role) => role.id),
          },
        ]
      : []),
    ...group.map((role) => ({
      label: labels.get(role.id) ?? "",
      ids: [role.id],
    })),
  ]);
  // An incoming refresh must never redirect an in-progress answer to the
  // last remaining role if the chosen role disappeared.
  const selected =
    !choice && options.length === 1
      ? options[0]
      : options.find((o) => o.ids.join(",") === choice);
  const picker =
    roles.length > 1 || (roles.length === 1 && !selected) ? (
      <label className="grid min-w-0 gap-1 text-(length:--text-small) text-foreground-soft">
        {singleRole ? "Role" : "Company or role"}
        <select
          className="h-8 min-w-0 max-w-full rounded-(--radius-field) border border-(--field-border) bg-(--field) px-2 text-foreground"
          disabled={busy}
          onChange={(event) => {
            const next = event.target.value;
            setChoice(next);
            onPick?.(options.find((o) => o.ids.join(",") === next)?.ids ?? []);
          }}
          value={selected?.ids.join(",") ?? ""}
        >
          <option value="">Choose who gets this answer</option>
          {options.map(({ label, ids }) => (
            <option key={ids.join(",")} value={ids.join(",")}>
              {label}
            </option>
          ))}
        </select>
      </label>
    ) : (
      <p className="text-(length:--text-small) text-foreground-soft">
        {selected
          ? `${scope === "employer" ? "For" : "Only for"} ${selected.label}`
          : "No role waiting for this answer."}
      </p>
    );
  return { picker, ids: selected?.ids ?? [], clear: () => setChoice("") };
}
