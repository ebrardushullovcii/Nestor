import type { NeedsYouCounts } from "@nestor/contracts";
import { useNavigate } from "react-router-dom";
import { Button } from "@renderer/components/ui/button";
import { formatDateTime } from "@renderer/features/job-finder/lib/format-date";

export type SiteProfileStep = NonNullable<
  NeedsYouCounts["siteProfileSteps"]
>[number];

/** The Job sites tab with this site's detail card open, whatever its filter or page. */
export function siteProfileStepHref(siteId: number): string {
  return `/job-finder/profile?section=sources&site=${siteId}`;
}

// The same words as the site's card in Job sites, so one step reads the
// same in both places.
const KIND_LABEL: Record<SiteProfileStep["kind"], string> = {
  sign_in: "Sign-in needed",
  details: "Your step needed",
};

/**
 * Steps a finished job site setup left for the person: sign in, or add a
 * detail only they have. Each opens that site's card in Job sites, where
 * "Sign in yourself" opens the bound page and "Mark reviewed" clears it.
 */
export function SiteProfileStepsNotice(props: {
  steps: readonly SiteProfileStep[];
}) {
  const navigate = useNavigate();
  if (!props.steps.length) return null;
  const title =
    props.steps.length === 1
      ? "A job site setup needs you"
      : `${props.steps.length.toLocaleString()} job site setups need you`;
  return (
    <section
      aria-label={title}
      className="grid gap-2 rounded-(--radius-panel) border border-(--surface-panel-border) px-3 py-3"
      data-needs-site-profile-steps
    >
      <h2 className="font-medium">{title}</h2>
      <p className="text-sm text-foreground-soft">
        Setup stopped at a step only you can take. Open the site in Job sites
        to sign in yourself or fix it, then mark its report reviewed there.
      </p>
      <ul className="m-0 grid list-none gap-2 p-0">
        {props.steps.map((step) => (
          <li
            className="flex min-w-0 flex-wrap items-start justify-between gap-2 border-t border-(--surface-panel-border) pt-2"
            data-site-profile-step={step.siteId}
            key={`${step.siteId}:${step.reportedAt}`}
          >
            <div className="grid min-w-0 flex-1 gap-0.5">
              <p className="min-w-0 break-words text-sm">
                <strong className="font-medium">{step.label}</strong>
                <span className="text-foreground-muted">
                  {" · "}
                  {KIND_LABEL[step.kind]}
                </span>
              </p>
              <p className="min-w-0 break-words text-sm text-foreground-soft">
                {step.instruction}
              </p>
              <p className="text-xs text-foreground-muted">
                Reported {formatDateTime(step.reportedAt)}
              </p>
            </div>
            <Button
              aria-label={`Open ${step.label} in Job sites`}
              onClick={() =>
                void navigate(siteProfileStepHref(step.siteId), {
                  state: { forceFullProfile: true },
                })
              }
              size="sm"
              variant="outline"
            >
              Open in Job sites
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
