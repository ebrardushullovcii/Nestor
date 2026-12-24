import type { LiveSessionRecord } from "@nestor/contracts";
import { useEffect, useState } from "react";
import { Textarea } from "@renderer/components/ui/textarea";
import { CopyMessage } from "../conversation/copy-message";
import { AiAction } from "../shell/ai-action";
import { failureText } from "../shell/attempt";
import { SIDE_TITLE } from "./next-round";

/** The follow-up email: written on request, edited here, kept with the call. */
export function FollowUp(props: { record: LiveSessionRecord; ready: boolean }) {
  const { record } = props;
  const { session, followUp = "" } = record;
  const [text, edit] = useState(followUp);
  const [busy, pending] = useState(false);
  const [error, fail] = useState("");
  useEffect(() => edit(followUp), [followUp]);
  const bridge = window.nestor.liveAssistant;
  async function draft() {
    pending(true);
    fail("");
    try {
      edit(await bridge.draftEmail(session.id));
    } catch (reason) {
      fail(failureText(reason, "Couldn’t write the email. Try again."));
    } finally {
      pending(false);
    }
  }
  function save() {
    if (text === followUp) return;
    bridge
      .saveFollowUp({ sessionId: session.id, text })
      .catch(() => fail("Couldn’t save your changes. Copy them first."));
  }
  return (
    <section aria-label="Follow-up email" className="grid gap-1">
      <div className="flex items-center justify-between gap-2">
        <h2 className={SIDE_TITLE}>Follow-up email</h2>
        {text ? <CopyMessage kind="reply" text={text} /> : null}
      </div>
      {text || followUp ? (
        <Textarea
          className="min-h-52"
          aria-label="Follow-up email"
          maxLength={16_000}
          value={text}
          onChange={(event) => edit(event.target.value)}
          onBlur={save}
        />
      ) : null}
      <AiAction
        label="Write a draft"
        again="Write it again"
        note="From what was said. Nestor never sends it."
        ready={props.ready}
        pending={busy}
        done={!!text}
        onClick={() => void draft()}
      />
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </section>
  );
}
