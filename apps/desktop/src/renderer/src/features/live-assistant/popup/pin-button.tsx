import type { LiveInterviewBrief, LivePin } from "@nestor/contracts";
import { LIVE_INTERVIEWS } from "@nestor/contracts";
import { Pin } from "lucide-react";
import { createContext, useContext, useState } from "react";
import { Button } from "@renderer/components/ui/button";

export const AfterPin = createContext<(() => void) | undefined>(undefined);

export function PinButton(props: { label: string; snapshot: () => LivePin }) {
  const [failed, setFailed] = useState(false);
  const afterPin = useContext(AfterPin);
  return (
    <Button
      type="button"
      size={failed ? "xs" : "icon-xs"}
      variant="ghost"
      aria-label={failed ? "Retry " + props.label : props.label}
      title={
        failed
          ? "Couldn’t pin. Try again."
          : "Keep a resizable copy in pinned notes"
      }
      onClick={() => {
        setFailed(false);
        void window.nestor.liveAssistant
          .pin(props.snapshot())
          .then(afterPin)
          .catch(() => setFailed(true));
      }}
    >
      <Pin />
      {failed ? "Retry" : null}
    </Button>
  );
}

export function briefSnapshot(brief: LiveInterviewBrief): LivePin {
  const { facts, interview, summary } = brief;
  const detail = [
    LIVE_INTERVIEWS[interview],
    [facts.domain, facts.team, facts.location].filter(Boolean).join(" · "),
    facts.pay && "Advertised pay · " + facts.pay,
    facts.submittedAt &&
      "Applied " + new Date(facts.submittedAt).toLocaleDateString(),
    facts.skills.join(" · "),
    facts.source,
    !summary && facts.overview,
  ]
    .filter(Boolean)
    .join("\n");
  return {
    kind: "brief",
    title: facts.job.company + " · " + facts.job.title,
    detail,
    answer: summary,
  };
}

export function rolesSnapshot(brief: LiveInterviewBrief): LivePin {
  const { openings } = brief;
  const roles = openings?.roles.map((role) =>
    [
      role.title,
      role.location,
      role.pay || "Pay not listed",
      role.postedAt && new Date(role.postedAt).toLocaleDateString(),
    ]
      .filter(Boolean)
      .join("\n"),
  );
  const source = [
    openings?.source,
    openings?.region,
    openings?.checkedAt && new Date(openings.checkedAt).toLocaleString(),
    openings?.more && "Partial results",
  ]
    .filter(Boolean)
    .join(" · ");
  return {
    kind: "roles",
    answer: brief.comparison ?? undefined,
    title: brief.facts.job.company + " · Advertised roles",
    detail: [source, ...(roles ?? [])].join("\n\n"),
  };
}
