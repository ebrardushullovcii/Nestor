import { HintTip } from "@renderer/components/ui/tooltip";
import type { LiveInterviewBrief, LivePin } from "@nestor/contracts";
import { LIVE_INTERVIEWS } from "@nestor/contracts";
import { Pin } from "lucide-react";
import { useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { formatDate, formatDateTime } from "@renderer/lib/format-date";

export function PinButton(props: { label: string; snapshot: () => LivePin }) {
  const [failed, setFailed] = useState(false);
  return (
    <HintTip
      content={
        failed
          ? "Couldn’t pin. Try again."
          : "Keep a resizable copy in pinned notes"
      }
    >
      <Button
        type="button"
        size={failed ? "xs" : "icon-xs"}
        variant="ghost"
        aria-label={failed ? "Retry " + props.label : props.label}
        onClick={() => {
          setFailed(false);
          void window.nestor.liveAssistant
            .pin(props.snapshot())
            .catch(() => setFailed(true));
        }}
      >
        <Pin />
        {failed ? "Retry" : null}
      </Button>
    </HintTip>
  );
}

export function briefSnapshot(brief: LiveInterviewBrief): LivePin {
  const { facts, interview, summary } = brief;
  const detail = [
    LIVE_INTERVIEWS[interview],
    [facts.domain, facts.team, facts.location].filter(Boolean).join(" · "),
    facts.pay && "Advertised pay · " + facts.pay,
    facts.submittedAt && "Applied " + formatDate(facts.submittedAt),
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

export function companySnapshot(brief: LiveInterviewBrief): LivePin {
  const { facts, companySummary } = brief;
  const detail = [
    facts.domain,
    facts.team && "Team · " + facts.team,
    facts.location && "Role location · " + facts.location,
    facts.source,
    !companySummary && facts.overview,
  ];
  return {
    kind: "company",
    title: facts.job.company,
    detail: detail.filter(Boolean).join("\n"),
    answer: companySummary,
  };
}

export function rolesSnapshot(brief: LiveInterviewBrief): LivePin {
  const { openings } = brief;
  const roles = openings?.roles.map((role) =>
    [
      role.title,
      role.location,
      role.pay || "Pay not listed",
      role.postedAt && formatDate(role.postedAt),
    ]
      .filter(Boolean)
      .join("\n"),
  );
  const source = [
    openings?.source,
    openings?.region,
    openings?.checkedAt && formatDateTime(openings.checkedAt),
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
