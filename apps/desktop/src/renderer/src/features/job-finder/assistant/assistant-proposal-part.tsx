import type { AssistantMessage, AssistantMessagePart } from "@nestor/contracts";
import { Disclosure } from "@renderer/components/ui/disclosure";
import { Check, X } from "lucide-react";
import { useState } from "react";
import type { AssistantPartActions } from "./assistant-part-actions";

export function ProposalPart(props: {
  message: AssistantMessage;
  part: Extract<AssistantMessagePart, { type: "proposal" }>;
  actions: AssistantPartActions;
}) {
  const { part } = props;
  const [busy, setBusy] = useState(false);
  const resolve = (action: "accept" | "reject") => {
    setBusy(true);
    void props.actions
      .onResolveProposal({
        messageId: props.message.id,
        proposalId: part.proposalId,
        action,
      })
      .finally(() => setBusy(false));
  };
  return (
    <div
      className="grid gap-2 rounded-(--radius-field) border border-dashed border-(--control-border) px-3 py-2"
      data-assistant-proposal={part.proposalId}
      data-assistant-proposal-status={part.status}
    >
      <span className="text-(length:--text-small) font-medium text-foreground">
        Suggested: {part.summary}
      </span>
      <ul className="grid gap-1 text-xs text-muted-foreground">
        {part.items.map((item) => {
          // A field change reads "Current x: …" then "Proposed x: …". Two
          // near-identical paragraphs buried the change, so the current
          // text waits behind a disclosure and the proposal leads.
          const lines = item.detail?.split("\n") ?? [];
          const current = lines.filter((line) => /^Current[ :]/u.test(line));
          const rest = lines.filter((line) => !/^Current[ :]/u.test(line));
          return (
            <li className="grid gap-1 whitespace-pre-wrap" key={item.id}>
              <span>{[item.label, ...rest].join("\n")}</span>
              {current.length > 0 ? (
                <Disclosure
                  contentClassName="pt-1"
                  summary="Current text"
                  summaryClassName="h-auto px-0 text-xs"
                >
                  <span className="block">{current.join("\n")}</span>
                </Disclosure>
              ) : null}
            </li>
          );
        })}
      </ul>
      {part.status === "pending" ? (
        <div className="flex gap-2">
          <button
            className="inline-flex items-center gap-1 rounded-(--radius-button) bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground outline-none hover:opacity-90 focus-ring disabled:opacity-50"
            disabled={busy}
            onClick={() => resolve("accept")}
            type="button"
          >
            <Check aria-hidden="true" className="size-3" />
            Apply
          </button>
          <button
            className="inline-flex items-center gap-1 rounded-(--radius-button) border border-(--control-border) px-2.5 py-1 text-xs font-medium text-muted-foreground outline-none hover:text-foreground focus-ring disabled:opacity-50"
            disabled={busy}
            onClick={() => resolve("reject")}
            type="button"
          >
            <X aria-hidden="true" className="size-3" />
            Dismiss
          </button>
        </div>
      ) : (
        <span className="text-xs text-muted-foreground">
          {part.status === "applied" ? "Applied." : "Dismissed."}
        </span>
      )}
    </div>
  );
}
