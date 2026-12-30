import { Input } from "@renderer/components/ui/input";
import type { Dispatch, SetStateAction } from "react";
import type { NavigateFunction } from "react-router-dom";
import { applicationStepsRoute, plural } from "../shared/triage-format";
import type { Role } from "./waiting-roles";
import { sharingRoles } from "./waiting-roles";

export function WaitingRoleList({
  roles,
  filter,
  setFilter,
  visible,
  navigate,
}: {
  roles: Role[];
  filter: string;
  setFilter: Dispatch<SetStateAction<string>>;
  visible: Role[];
  navigate: NavigateFunction;
}) {
  return (
    <>
      <div className="grid gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold">
            {plural(roles.length, "application", "applications")}
          </h2>
          <span className="text-sm text-foreground-soft">
            Drafts first, then fewest steps
          </span>
        </div>
        <Input
          type="search"
          aria-label="Find an application"
          placeholder="Search company, role or location"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
      </div>
      <ul
        aria-label="Waiting applications"
        className="grid min-w-0 divide-y divide-(--surface-panel-border)"
      >
        {visible.map((row) => {
          const parked = row.steps.filter((step) => step.task.parkedAt).length;
          const other = row.steps.length - parked;
          const shared = sharingRoles(row).size;
          const description = [
            row.fields.some((f) => f.draft?.answer.trim()) && "Draft",
            row.fields.length > 0 &&
              plural(row.fields.length, "question", "questions"),
            shared > 0 &&
              `shared with ${plural(shared, "other role", "other roles")}`,
            other > 0 && plural(other, "step", "steps"),
            parked > 0 && `${parked} parked`,
          ]
            .filter(Boolean)
            .join(" · ");
          return (
            <li key={row.id} className="min-w-0">
              <button
                type="button"
                data-waiting-application={row.id}
                className="flex w-full items-center justify-between gap-3 rounded-(--radius-field) px-2 py-3 text-left hover:bg-(--surface-panel-shell)"
                onClick={() => void navigate(applicationStepsRoute(row.id))}
              >
                <span className="grid min-w-0 flex-1 gap-1 break-words">
                  <strong className="text-sm">
                    {row.company || row.title}
                  </strong>
                  <span className="text-sm text-foreground-soft">
                    {[row.company && row.title, row.location]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </span>
                <span className="shrink-0 whitespace-nowrap text-sm text-foreground-soft">
                  {description} ›
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {!visible.length ? (
        <p role="status">
          No matching applications.{" "}
          <button
            className="underline"
            type="button"
            onClick={() => setFilter("")}
          >
            Clear search
          </button>
        </p>
      ) : null}
    </>
  );
}
